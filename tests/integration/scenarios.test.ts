import { describe, expect, it } from 'vitest';
import { Experiment } from '../../src/experiment/Experiment';
import { SCENARIOS, scenarioById, scenarioConfig, type Scenario } from '../../src/experiment/scenarios/scenarios';
import { ScriptSource } from '../../src/experiment/sources';
import { classify } from '../../src/netcode/rollback/diff';
import { gekkoModule } from '../helpers';

const play = (s: Scenario, module: WebAssembly.Module | null): Experiment => {
  const e = new Experiment(scenarioConfig(s), { a: new ScriptSource(s.a), b: new ScriptSource(s.b) }, module);
  while (e.stepClock());
  return e;
};

describe.each([
  ['GekkoNet WASM', gekkoModule],
  ['TS fallback', null],
] as const)('自動実演シナリオ (%s)', (_n, module) => {
  it.each(SCENARIOS.map((s) => [s.id, s] as const))('%s が狙いどおりに発生する', (_id, s) => {
    const e = play(s, module);
    const c = e.session('rollback')!.clients[0];
    if (process.env.DUMP)
      console.log(s.id, c.stats.stallTicks, c.stats.desyncTick, c.confirmedThrough, c.rollbackEvents().map((r) => `@${r.atClockTick} ${r.earliestMismatchTick}..${r.previousHeadTick - 1} (${r.resimulatedTicks}) d=${r.correctionDistance.toFixed(1)} hp ${r.before.players[0].hp}/${r.before.players[1].hp}->${r.after.players[0].hp}/${r.after.players[1].hp} ${classify(r.changedEvents, r.correctionDistance)} ${r.changedEvents.map((d) => `${d.kind}:${(d.before ?? d.after)!.id}@${(d.before ?? d.after)!.tick}`)}`).join('\n   '));
    expect(s.verify(e)).toBe(true);
  });

  it('T04/T05: 遅延した回避入力 → 最古の不一致tickへ戻り HP が 80→100 に訂正される', () => {
    const e = play(scenarioById('hit-miss'), module);
    const events = e.session('rollback')!.clients[0].rollbackEvents();
    const r = events.find((x) => classify(x.changedEvents, 0).includes('hit-to-miss'))!;
    expect(r.earliestMismatchTick).toBe(62);
    expect(r.atClockTick).toBe(73);
    expect(r.previousHeadTick).toBe(73);
    expect(r.resimulatedTicks).toBe(11);
    expect(r.before.players[1].hp).toBe(80);
    expect(r.after.players[1].hp).toBe(100);
    expect(r.after.hash).toBe(e.trace.referenceHash(72));
  });

  it('T06: 外れの予測が命中へ訂正され、HP・弾が基準と一致する', () => {
    const e = play(scenarioById('miss-hit'), module);
    const r = e.session('rollback')!.clients[0].rollbackEvents().find((x) => classify(x.changedEvents, 0).includes('miss-to-hit'))!;
    expect(r.before.players[1].hp).toBe(100);
    expect(r.after.players[1].hp).toBe(80);
    expect(r.after.hash).toBe(e.trace.referenceHash(r.previousHeadTick - 1));
  });

  it('T09: 上限で停止し、確定範囲 + 予測幅を超えて進まない', () => {
    const s = scenarioById('limit');
    const e = new Experiment(scenarioConfig(s), { a: new ScriptSource(s.a), b: new ScriptSource(s.b) }, module);
    const c = e.session('rollback')!.clients[0];
    let stalledAt = -1;
    while (e.stepClock()) {
      expect(c.head - 1 - c.confirmedThrough).toBeLessThanOrEqual(12);
      if (c.stalled && stalledAt < 0) stalledAt = e.clock;
    }
    expect(stalledAt).toBeGreaterThan(80);
    expect(c.stalled).toBe(false);
  });
});
