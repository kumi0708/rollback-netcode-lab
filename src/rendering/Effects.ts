import type { SimEvent } from '../game/simulation/events';
import type { ClientOutput } from '../netcode/interfaces/types';

export type EffectKind = 'muzzle' | 'spark' | 'ring' | 'flash' | 'afterimage' | 'debris' | 'cancel';

export interface Effect {
  kind: EffectKind;
  /** 発生した実験時計 (小数)。時計が止まれば演出も止まる */
  born: number;
  life: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  /** 0/1 = チーム色, 2 = 白, 3 = 訂正色 */
  tone: number;
  direction: number;
  eventId: string;
}

export type SoundCue = 'fire' | 'hit' | 'wall' | 'block' | 'dash' | 'shield' | 'ko' | 'respawn' | 'round' | 'match' | 'rollback';

const MAX_EFFECTS = 420;
const REMEMBERED = 600;

/**
 * シミュレーションイベントを演出へ変換する。
 *
 * 再シミュレーションで同じイベントが何度生成されても、決定論IDで1回だけ発火する。
 * 予測で出した演出が訂正で消えた場合は、残っている粒子を消して「取消」演出に置き換える。
 * KO・ラウンド終了のような取り消せない演出は、入力が確定してから発火する。
 */
export class Effects {
  readonly active: Effect[] = [];
  private played = new Set<string>();
  private order: string[] = [];
  shake = 0;

  reset(): void {
    this.active.length = 0;
    this.played.clear();
    this.order = [];
    this.shake = 0;
  }

  /** 未発火なら記録して true。T12 の中核 */
  claim(id: string): boolean {
    if (this.played.has(id)) return false;
    this.played.add(id);
    this.order.push(id);
    if (this.order.length > REMEMBERED) this.played.delete(this.order.shift()!);
    return true;
  }

  consume(output: ClientOutput, clock: number, play: (cue: SoundCue, x: number) => void): void {
    for (const e of output.removed) this.cancel(e, clock);
    for (const e of output.fresh) this.trigger(e, clock, play);
    for (const e of output.added) this.trigger(e, clock, play);
    for (const e of output.confirmed) {
      if (e.type !== 'ko' && e.type !== 'roundEnd' && e.type !== 'matchEnd') continue;
      if (!this.claim(`confirmed:${e.id}`)) continue;
      if (e.type === 'ko') {
        this.explode(e, clock);
        play('ko', e.x);
      } else play(e.type === 'roundEnd' ? 'round' : 'match', 480);
    }
    if (output.rollbacks.some((r) => r.correctionDistance > 6 || r.changedEvents.some((d) => d.kind !== 'moved'))) {
      play('rollback', 480);
    }
  }

  private trigger(e: SimEvent, clock: number, play: (cue: SoundCue, x: number) => void): void {
    if (e.type === 'ko' || e.type === 'roundEnd' || e.type === 'matchEnd' || e.type === 'expire') return;
    if (!this.claim(e.id)) return;
    const owner = e.bullet >= 0 ? e.bullet % 2 : e.player;
    switch (e.type) {
      case 'fire': {
        const a = (e.value / 256) * Math.PI * 2;
        this.add({ kind: 'muzzle', born: clock, life: 5, x: e.x, y: e.y, size: 46, rotation: a, tone: owner, eventId: e.id });
        for (let i = 0; i < 4; i++) this.spark(e, clock, a + (Math.random() - 0.5) * 0.9, 2 + Math.random() * 3, owner, 9);
        play('fire', e.x);
        break;
      }
      case 'hit':
        this.add({ kind: 'flash', born: clock, life: 8, x: e.x, y: e.y, size: 110, tone: 2, eventId: e.id });
        this.add({ kind: 'ring', born: clock, life: 16, x: e.x, y: e.y, size: 78, tone: owner, eventId: e.id });
        for (let i = 0; i < 18; i++) this.spark(e, clock, Math.random() * Math.PI * 2, 2 + Math.random() * 6, i % 3 ? owner : 2, 20);
        for (let i = 0; i < 6; i++) this.debris(e, clock, e.player);
        this.shake = Math.max(this.shake, 1);
        play('hit', e.x);
        break;
      case 'block':
        this.add({ kind: 'ring', born: clock, life: 14, x: e.x, y: e.y, size: 64, tone: e.player, eventId: e.id });
        this.add({ kind: 'flash', born: clock, life: 6, x: e.x, y: e.y, size: 70, tone: e.player, eventId: e.id });
        for (let i = 0; i < 10; i++) this.spark(e, clock, Math.random() * Math.PI * 2, 2 + Math.random() * 4, e.player, 14);
        this.shake = Math.max(this.shake, 0.35);
        play('block', e.x);
        break;
      case 'wall':
        this.add({ kind: 'flash', born: clock, life: 5, x: e.x, y: e.y, size: 34, tone: owner, eventId: e.id });
        for (let i = 0; i < 6; i++) this.spark(e, clock, Math.random() * Math.PI * 2, 1 + Math.random() * 3, owner, 12);
        play('wall', e.x);
        break;
      case 'dash':
        this.add({ kind: 'ring', born: clock, life: 12, x: e.x, y: e.y, size: 60, tone: e.player, eventId: e.id });
        play('dash', e.x);
        break;
      case 'shield':
        play('shield', e.x);
        break;
      case 'respawn':
        this.add({ kind: 'ring', born: clock, life: 26, x: e.x, y: e.y, size: 120, tone: e.player, eventId: e.id });
        this.add({ kind: 'flash', born: clock, life: 18, x: e.x, y: e.y, size: 120, tone: e.player, eventId: e.id });
        play('respawn', e.x);
        break;
      case 'roundStart':
        play('round', 480);
        break;
    }
  }

  private explode(e: SimEvent, clock: number): void {
    this.add({ kind: 'flash', born: clock, life: 20, x: e.x, y: e.y, size: 260, tone: 2, eventId: e.id });
    this.add({ kind: 'ring', born: clock, life: 30, x: e.x, y: e.y, size: 190, tone: e.player, eventId: e.id });
    this.add({ kind: 'ring', born: clock + 5, life: 30, x: e.x, y: e.y, size: 120, tone: 2, eventId: e.id });
    for (let i = 0; i < 46; i++) this.spark(e, clock, Math.random() * Math.PI * 2, 1 + Math.random() * 9, i % 4 ? e.player : 2, 42);
    for (let i = 0; i < 22; i++) this.debris(e, clock, e.player);
    this.shake = 2;
  }

  private cancel(e: SimEvent, clock: number): void {
    // 取り消された出来事は、後で本当に起きたときに再び演出できるよう記録からも外す
    this.played.delete(e.id);
    for (let i = this.active.length - 1; i >= 0; i--) if (this.active[i]!.eventId === e.id) this.active.splice(i, 1);
    if (e.type === 'hit' || e.type === 'block' || e.type === 'fire' || e.type === 'dash') {
      this.add({ kind: 'cancel', born: clock, life: 26, x: e.x, y: e.y, size: e.type === 'hit' ? 74 : 44, tone: 3, eventId: `cancel:${e.id}` });
    }
  }

  afterimage(x: number, y: number, player: number, direction: number, clock: number): void {
    this.add({ kind: 'afterimage', born: clock, life: 15, x, y, size: 1, tone: player, direction, eventId: '' });
  }

  private spark(e: SimEvent, clock: number, angle: number, speed: number, tone: number, life: number): void {
    this.add({
      kind: 'spark',
      born: clock,
      life: life * (0.5 + Math.random() * 0.7),
      x: e.x,
      y: e.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 7 + Math.random() * 9,
      rotation: angle,
      tone,
      eventId: e.id,
    });
  }

  private debris(e: SimEvent, clock: number, tone: number): void {
    const angle = Math.random() * Math.PI * 2;
    const speed = 1 + Math.random() * 3.4;
    this.add({
      kind: 'debris',
      born: clock,
      life: 24 + Math.random() * 22,
      x: e.x,
      y: e.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      size: 2.5 + Math.random() * 3,
      rotation: Math.random() * 6,
      tone,
      eventId: e.id,
    });
  }

  private add(e: Partial<Effect> & Pick<Effect, 'kind' | 'born' | 'life' | 'x' | 'y' | 'size' | 'tone' | 'eventId'>): void {
    if (this.active.length >= MAX_EFFECTS) this.active.shift();
    this.active.push({ vx: 0, vy: 0, rotation: 0, direction: 0, ...e });
  }

  prune(clock: number): void {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const age = clock - this.active[i]!.born;
      if (age > this.active[i]!.life || age < -10) this.active.splice(i, 1);
    }
  }
}
