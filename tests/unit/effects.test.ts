import { describe, expect, it } from 'vitest';
import type { SimEvent } from '../../src/game/simulation/events';
import type { ClientOutput } from '../../src/netcode/interfaces/types';
import { Effects, type SoundCue } from '../../src/rendering/Effects';
import { conditions, makeExperiment } from '../helpers';

const empty = (): ClientOutput => ({ fresh: [], added: [], removed: [], rollbacks: [], confirmed: [] });
const hit: SimEvent = { id: 'hit:2:1', tick: 60, type: 'hit', player: 1, bullet: 2, x: 100, y: 100, value: 80 };

describe('T12: 演出の重複防止', () => {
  it('同じ出来事が再計算で再び現れても1回しか鳴らない', () => {
    const fx = new Effects();
    const cues: SoundCue[] = [];
    fx.consume({ ...empty(), fresh: [hit] }, 60, (c) => cues.push(c));
    fx.consume({ ...empty(), added: [{ ...hit, tick: 61 }] }, 61, (c) => cues.push(c));
    expect(cues).toEqual(['hit']);
  });

  it('取り消された命中は粒子を消して取消演出に変わり、後で本当に起きれば再び鳴る', () => {
    const fx = new Effects();
    const cues: SoundCue[] = [];
    const play = (c: SoundCue): number => cues.push(c);
    fx.consume({ ...empty(), fresh: [hit] }, 60, play);
    fx.consume({ ...empty(), removed: [hit] }, 66, play);
    expect(fx.active.map((e) => e.kind)).toEqual(['cancel']);
    fx.consume({ ...empty(), added: [hit] }, 70, play);
    expect(cues).toEqual(['hit', 'hit']);
  });

  it('KOは確定するまで演出しない', () => {
    const fx = new Effects();
    const cues: SoundCue[] = [];
    const ko: SimEvent = { ...hit, id: 'ko:1', type: 'ko' };
    fx.consume({ ...empty(), fresh: [ko] }, 60, (c) => cues.push(c));
    expect(cues).toEqual([]);
    fx.consume({ ...empty(), confirmed: [ko] }, 68, (c) => cues.push(c));
    fx.consume({ ...empty(), confirmed: [ko] }, 69, (c) => cues.push(c));
    expect(cues).toEqual(['ko']);
  });

  it('実際の巻き戻しを流し込んでも、音の数は発生と取消の差引きに一致する', () => {
    const e = makeExperiment({ conditions: conditions(200, 30, 5) });
    const client = e.session('rollback')!.clients[0];
    const fx = new Effects();
    let fired = 0;
    let removed = 0;
    for (let i = 0; i < 900; i++) {
      e.stepClock();
      const out = client.takeOutput();
      removed += out.removed.filter((x) => x.type === 'fire').length;
      fx.consume(out, i, (c) => void (c === 'fire' && fired++));
    }
    expect(client.stats.rollbackCount).toBeGreaterThan(50);
    const shots = new Set<string>();
    for (let t = 0; t < client.head; t++) for (const x of client.record(t)!.events) if (x.type === 'fire') shots.add(x.id);
    expect(fired - removed).toBe(shots.size);
  });
});
