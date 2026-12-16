import { BULLET_STRIDE, BULLETS_AT, MAX_BULLETS } from '../../src/game/state/layout';
import { describe, expect, it } from 'vitest';
import { conditions, gekkoModule, makeExperiment, run } from '../helpers';

const MATRIX = [
  [0, 0, 0],
  [100, 0, 0],
  [200, 30, 5],
  [300, 60, 10],
  [500, 100, 20],
] as const;

const ENGINES = [
  ['GekkoNet WASM', gekkoModule],
  ['TS fallback', null],
] as const;

describe.each(ENGINES)('%s', (_name, module) => {
  it('T03: 遅延0では rollback も stall も発生しない', () => {
    const e = run(makeExperiment({ conditions: conditions(0, 0, 0) }, {}, { module }), 900);
    for (const s of e.sessions) {
      for (const c of s.clients) {
        expect(c.stats.rollbackCount).toBe(0);
        expect(c.stats.stallCount).toBe(0);
        expect(c.head).toBe(900);
        expect(c.stats.inputLatencySum).toBe(0);
      }
    }
  });

  it('T07: 再計算をまたいでも、弾の生成・消滅・IDが基準と一致する', () => {
    const e = makeExperiment({ conditions: conditions(200, 30, 5) }, {}, { module });
    const client = e.session('rollback')!.clients[0];
    const bullets = (s: Int32Array): number[] => Array.from(s.subarray(BULLETS_AT, BULLETS_AT + MAX_BULLETS * BULLET_STRIDE));
    let compared = 0;
    let seen = 0;
    for (let i = 0; i < 900; i++) {
      e.stepClock();
      const tick = client.confirmedThrough + 1;
      const mine = client.stateBefore(tick);
      const truth = e.trace.referenceBefore(tick);
      if (!mine || !truth) continue;
      expect(bullets(mine)).toEqual(bullets(truth));
      compared++;
      seen = Math.max(seen, bullets(mine).filter((v, k) => k % BULLET_STRIDE === 0 && v === 1).length);
    }
    expect(compared).toBeGreaterThan(800);
    expect(seen).toBeGreaterThan(1);
    expect(client.stats.rollbackCount).toBeGreaterThan(50);
  });

  it.each(MATRIX)('T08/T10: RTT %i / jitter %i / loss %i で全クライアントの確定状態が基準と一致', (rtt, jitter, loss) => {
    for (const seed of [1, 2, 3, 4]) {
      const e = run(makeExperiment({ conditions: conditions(rtt, jitter, loss, { duplicate: loss }) }, {}, { seed, module }), 900);
      // 通信を正常へ戻し、全入力を配送しきる
      e.changeSettings({ ...e.settings, conditions: conditions(0, 0, 0) });
      run(e, 900);
      for (const s of e.sessions) {
        for (const c of s.clients) {
          expect(c.confirmedThrough).toBeGreaterThan(600);
          expect(c.stats.desyncTick).toBe(-1);
          for (let t = Math.max(0, c.confirmedThrough - 900); t <= c.confirmedThrough; t++) {
            expect(c.record(t)!.hash).toBe(e.trace.referenceHash(t));
          }
        }
      }
      e.dispose();
    }
  });

  it('T13: 意図的な破損を両方式が検出する', () => {
    const e = makeExperiment(
      { conditions: conditions(100, 0, 0) },
      { fault: { tick: 120, client: 1, player: 0, hpDelta: -7 } },
      { module },
    );
    run(e, 400);
    for (const s of e.sessions) {
      expect(s.clients.some((c) => c.stats.desyncTick >= 120 && c.stats.desyncTick < 160)).toBe(true);
    }
  });
});
