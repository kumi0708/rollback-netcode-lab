import type { SimEvent } from '../../game/simulation/events';
import type { EventDiff } from '../interfaces/types';

/** 再計算前後のイベント列を決定論IDで突き合わせる。tickだけが違うものは moved とする。 */
export function diffEvents(before: readonly SimEvent[], after: readonly SimEvent[]): EventDiff[] {
  const remaining = new Map<string, SimEvent>();
  for (const e of after) remaining.set(e.id, e);
  const diffs: EventDiff[] = [];
  for (const e of before) {
    const match = remaining.get(e.id);
    if (!match) diffs.push({ kind: 'removed', before: e, after: null });
    else {
      remaining.delete(e.id);
      if (match.tick !== e.tick) diffs.push({ kind: 'moved', before: e, after: match });
    }
  }
  for (const e of remaining.values()) diffs.push({ kind: 'added', before: null, after: e });
  return diffs;
}

export type CorrectionKind = 'hit-to-miss' | 'miss-to-hit' | 'hit-to-block' | 'block-to-hit' | 'projectile' | 'ko' | 'move';

/** イベント差分を、人が読める「何が訂正されたか」に分類する。実データにないものは返さない。 */
export function classify(diffs: readonly EventDiff[], distance: number): CorrectionKind[] {
  const out = new Set<CorrectionKind>();
  const bulletOf = (type: string, kind: 'removed' | 'added'): Set<number> =>
    new Set(
      diffs.filter((d) => d.kind === kind && (d.before ?? d.after)!.type === type).map((d) => (d.before ?? d.after)!.bullet),
    );
  const hitGone = bulletOf('hit', 'removed');
  const hitNew = bulletOf('hit', 'added');
  const blockNew = bulletOf('block', 'added');
  const blockGone = bulletOf('block', 'removed');
  for (const b of hitGone) out.add(blockNew.has(b) ? 'hit-to-block' : 'hit-to-miss');
  for (const b of hitNew) out.add(blockGone.has(b) ? 'block-to-hit' : 'miss-to-hit');
  for (const d of diffs) {
    const type = (d.before ?? d.after)!.type;
    if (type === 'fire' && d.kind !== 'moved') out.add('projectile');
    if (type === 'ko' && d.kind !== 'moved') out.add('ko');
  }
  if (out.size === 0 && distance >= 1) out.add('move');
  return [...out];
}
