import { describe, expect, it } from 'vitest';
import { exportCanonicalReplay, exportNetworkReplay, experimentFromReplay, parseReplay, ReplayError, rollbackDigest, verifyReplay } from '../../src/replay/replay';
import { hashState } from '../../src/game/state/layout';
import { conditions, gekkoModule, makeExperiment, run } from '../helpers';

const recorded = () => {
  const e = run(makeExperiment({ conditions: conditions(200, 30, 5) }), 300);
  e.changeSettings({ ...e.settings, predictionWindow: 8, conditions: conditions(300, 60, 10) });
  return run(e, 400);
};

describe('リプレイ', () => {
  it('T14: ネットワークリプレイが最終ハッシュと訂正イベント列まで再現する', () => {
    const e = recorded();
    const file = parseReplay(JSON.stringify(exportNetworkReplay(e, 'test')));
    const replay = experimentFromReplay(file, gekkoModule);
    while (replay.stepClock());
    expect(replay.clock).toBe(e.clock);
    expect(rollbackDigest(replay)).toEqual(rollbackDigest(e));
    expect(rollbackDigest(replay).length).toBeGreaterThan(20);
    expect(verifyReplay(file, replay)).toEqual({ hashOk: true, rollbacksOk: true });
    for (const [i, s] of e.sessions.entries()) {
      expect(hashState(replay.sessions[i]!.clients[0].state)).toBe(hashState(s.clients[0].state));
    }
  });

  it('正規リプレイは通信なしで同じ試合を再現する', () => {
    const e = recorded();
    const file = parseReplay(JSON.stringify(exportCanonicalReplay(e.trace, e.config, 'gekkonet-wasm', 'test')));
    const replay = experimentFromReplay(file, gekkoModule);
    while (replay.stepClock());
    expect(verifyReplay(file, replay).hashOk).toBe(true);
    expect(replay.session('rollback')!.clients[0].stats.rollbackCount).toBe(0);
  });

  it('過去のクロックへの移動は、そこまで普通に進めた結果と一致する', () => {
    const e = recorded();
    for (const clock of [0, 1, 299, 300, 301, 555]) {
      const x = e.rebuildAt(clock, null);
      const y = makeExperiment({ conditions: conditions(200, 30, 5) });
      while (y.clock < clock) {
        if (y.clock === 300) y.changeSettings({ ...y.settings, predictionWindow: 8, conditions: conditions(300, 60, 10) });
        y.stepClock();
      }
      expect(x.clock).toBe(clock);
      for (const [i, s] of y.sessions.entries()) {
        expect(hashState(x.sessions[i]!.clients[0].state)).toBe(hashState(s.clients[0].state));
      }
    }
  });

  it('不正なファイルを安全に拒否する', () => {
    const good = exportNetworkReplay(recorded(), 'test');
    const code = (v: unknown): string => {
      try {
        parseReplay(typeof v === 'string' ? v : JSON.stringify(v));
        return 'ok';
      } catch (error) {
        return error instanceof ReplayError ? error.code : `unexpected: ${error}`;
      }
    };
    expect(code(good)).toBe('ok');
    expect(code('{')).toBe('not-json');
    expect(code([])).toBe('not-replay');
    expect(code({ ...good, version: 2 })).toBe('version');
    expect(code({ ...good, rules: 99 })).toBe('rules');
    expect(code('x'.repeat(5 * 1024 * 1024))).toBe('too-large');
    expect(code({ ...good, ticks: 1e9 })).toBe('corrupt');
    expect(code({ ...good, inputs: ['!!!', 'AA'] })).toBe('corrupt');
    expect(code({ ...good, finalHash: 'deadbeef' })).toBe('corrupt');
    expect(code({ ...good, network: null })).toBe('corrupt');
    expect(code({ ...good, network: { ...good.network!, methods: ['x'] } })).toBe('corrupt');
    expect(code({ ...good, network: { ...good.network!, changes: [{ clock: 1, settings: {} }] } })).toBe('corrupt');
    expect(code({ ...good, initial: { positions: [[0, 0], [1e9, 1]] } })).toBe('corrupt');
  });
});
