import { describe, expect, it } from 'vitest';
import { hash32 } from '../../src/game/simulation/rng';
import { createState } from '../../src/game/state/layout';
import { Mode } from '../../src/game/simulation/constants';
import { InputTrace } from '../../src/experiment/InputTrace';
import { DelayClient } from '../../src/netcode/delay/DelayClient';
import { decodeBundle, encodeBundle } from '../../src/netcode/interfaces/datagram';
import { createRollbackCore } from '../../src/netcode/rollback/createCore';
import { RollbackClient } from '../../src/netcode/rollback/RollbackClient';
import { recommendedDelay, SimNetwork } from '../../src/network/simulator/SimNetwork';
import { conditions, gekkoModule, makeExperiment, run } from '../helpers';

const packet = new Uint8Array([1]);

describe('疑似ネットワーク', () => {
  it('遅延0は同一クロックで届き、切り上げで配送される', () => {
    const net = new SimNetwork(1);
    net.send(0, 10, packet, 10, conditions(0, 0, 0));
    expect(net.deliver(0, 10)).toHaveLength(1);
    net.send(0, 11, packet, 11, conditions(200, 0, 0));
    expect(net.deliver(0, 16)).toHaveLength(0);
    expect(net.deliver(0, 17)).toHaveLength(1);
  });

  it('同じ seed・方向・送信クロックなら、呼び出し順が違っても同じ判断になる', () => {
    const c = conditions(200, 60, 15);
    const x = new SimNetwork(77);
    const y = new SimNetwork(77);
    for (let t = 0; t < 500; t++) {
      x.send(0, t, packet, t, c);
      x.send(1, t, packet, t, c);
    }
    for (let t = 499; t >= 0; t--) y.send(1, t, packet, t, c);
    const pick = (n: SimNetwork) =>
      n.log.filter((p) => p.direction === 1 && p.sentClock > 250).map((p) => `${p.sentClock}:${p.scheduledClock}:${p.fate}`).sort();
    expect(pick(x).length).toBeGreaterThan(200);
    expect(pick(x)).toEqual(pick(y).filter((k) => pick(x).includes(k)));
  });

  it('遅延・ロスの分布が設定どおりで、順序逆転が起きる', () => {
    const net = new SimNetwork(5);
    const c = conditions(200, 60, 10);
    for (let t = 0; t < 6000; t++) {
      net.send(0, t, packet, t, c);
      net.deliver(0, t);
    }
    expect(net.totals.lost / net.totals.sent).toBeGreaterThan(0.085);
    expect(net.totals.lost / net.totals.sent).toBeLessThan(0.115);
    expect(net.totals.delayMinMs).toBeGreaterThanOrEqual(40);
    expect(net.totals.delayMaxMs).toBeLessThanOrEqual(160 + 17);
    expect(net.totals.reordered).toBeGreaterThan(500);
  });

  it('強制遅延は指定区間だけに効く', () => {
    const net = new SimNetwork(5, [{ direction: 1, fromClock: 10, toClock: 12, deliverAt: 50 }]);
    for (let t = 9; t <= 13; t++) net.send(1, t, packet, t, conditions(0, 0, 0));
    expect(net.deliver(1, 49)).toHaveLength(2);
    expect(net.deliver(1, 50)).toHaveLength(3);
  });

  it('推奨入力バッファ', () => {
    expect(recommendedDelay(conditions(0, 0, 0))).toBe(0);
    expect(recommendedDelay(conditions(200, 30, 5))).toBe(9);
    expect(recommendedDelay(conditions(500, 100, 20))).toBe(12);
  });
});

describe('不正データ', () => {
  it('データグラムの往復と破損検出', () => {
    const messages = [new Uint8Array([1, 2, 3]), new Uint8Array(0), new Uint8Array(300).fill(7)];
    const data = encodeBundle(messages);
    expect(decodeBundle(data)).toEqual(messages);
    for (let n = 0; n < data.length; n++) expect(decodeBundle(data.slice(0, n))).toBeNull();
  });

  it.each([
    ['delay', null],
    ['GekkoNet', gekkoModule],
    ['TS', null],
  ] as const)('ランダムなバイト列を受けても落ちず、状態も変わらない (%s)', (kind, module) => {
    const initial = createState({ seed: 1, mode: Mode.Practice });
    const feed = new InputTrace(initial);
    const client =
      kind === 'delay'
        ? new DelayClient(0, initial, feed, 0)
        : new RollbackClient(
            createRollbackCore(module, { localPlayer: 0, predictionWindow: 8, maxPredictionWindow: 30, inputDelay: 0, now: () => 1000, entropy: 3, desyncDetection: true }),
            0,
            initial,
            feed,
            0,
          );
    for (let i = 0; i < 4000; i++) {
      const length = hash32(i, 1, 0, 0) % 64;
      const bytes = Uint8Array.from({ length }, (_, k) => hash32(i, 2, k, 0) & 255);
      if (i % 3 === 0 && length > 0) bytes[0] = kind === 'TS' ? 0x52 : kind === 'delay' ? 0x44 : 1 + (i % 11);
      client.receive(encodeBundle([bytes]));
      client.receive(bytes);
      client.prepare(i);
      client.takeDatagram();
      client.advanceClock(i);
    }
    expect(client.head).toBe(0);
  });
});

describe('比較の公平性と計測', () => {
  it('T10: 両方式のパケット配送判断が一致する', () => {
    const e = run(makeExperiment({ conditions: conditions(200, 30, 5) }), 400);
    const [x, y] = e.sessions.map((s) =>
      s.network.log.filter((p) => !p.duplicate && p.sentClock > 150).map((p) => `${p.direction}:${p.sentClock}:${p.scheduledClock}:${p.fate === 'lost'}`),
    );
    expect(x!.length).toBeGreaterThan(400);
    expect(x).toEqual(y);
  });

  it('T11: RTT 200ms でローカル操作の反映は Rollback が Delay より早い', () => {
    const e = run(makeExperiment({ conditions: conditions(200, 0, 0) }), 600);
    const average = (m: 'delay' | 'rollback') => {
      const s = e.session(m)!.clients[0].stats;
      return s.inputLatencySum / s.inputLatencyCount;
    };
    expect(average('rollback')).toBe(0);
    expect(average('delay')).toBe(6);
  });

  it('実行中に条件・予測幅・Delayバッファを変えても一致を保つ', () => {
    for (const module of [gekkoModule, null]) {
      const e = makeExperiment({ conditions: conditions(0, 0, 0) }, {}, { module });
      for (const [rtt, jitter, loss, window] of [[300, 60, 10, 4], [0, 0, 0, 30], [500, 0, 0, 2], [100, 100, 20, 12], [0, 0, 0, 12]] as const) {
        run(e, 200);
        e.changeSettings({ ...e.settings, predictionWindow: window, conditions: conditions(rtt, jitter, loss) });
      }
      run(e, 500);
      for (const s of e.sessions) {
        for (const c of s.clients) {
          expect(c.confirmedThrough).toBeGreaterThan(900);
          expect(c.record(c.confirmedThrough)!.hash).toBe(e.trace.referenceHash(c.confirmedThrough));
        }
      }
    }
  });

  it.each([0, 3, 12])('Rollback側の入力遅延 %i tick でも同じtickの入力は同一', (delay) => {
    for (const module of [gekkoModule, null]) {
      const e = run(makeExperiment({ conditions: conditions(150, 20, 3), rollbackInputDelay: delay }, {}, { module }), 600);
      const c = e.session('rollback')!.clients[0];
      expect(c.stats.inputLatencySum / c.stats.inputLatencyCount).toBeCloseTo(delay, 1);
      expect(c.record(c.confirmedThrough)!.hash).toBe(e.trace.referenceHash(c.confirmedThrough));
    }
  });
});
