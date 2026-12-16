import { OBSTACLES } from '../game/collision/arena';
import { packRaw, type PackedInput } from '../game/input/input';
import { BTN_DASH, BTN_FIRE, BTN_SHIELD, FP, TUNING } from '../game/simulation/constants';
import { hash32, hashUnit } from '../game/simulation/rng';
import { B, bulletAt, H, MAX_BULLETS, P, playerAt, type GameState } from '../game/state/layout';
import type { InputSource } from './sources';

export type Difficulty = 'easy' | 'normal' | 'hard';

interface Profile {
  /** 相手や弾の情報が判断に届くまでの遅れ (tick) */
  reaction: number;
  /** 1tickに回せる照準量 (256方向中) */
  turn: number;
  /** 照準のゆらぎ (256方向中) */
  wobble: number;
  /** 射撃を続ける割合 */
  aggression: number;
  /** 弾を避けようとする確率 */
  dodge: number;
  lead: number;
  /** 照準を入力へ反映する間隔 (tick)。人の手のように、小刻みにまとめて動かす */
  cadence: number;
}

const PROFILES: Record<Difficulty, Profile> = {
  easy: { reaction: 24, turn: 2, wobble: 11, aggression: 0.35, dodge: 0.25, lead: 0.2, cadence: 10 },
  normal: { reaction: 15, turn: 4, wobble: 6, aggression: 0.55, dodge: 0.55, lead: 0.65, cadence: 8 },
  hard: { reaction: 9, turn: 7, wobble: 2.5, aggression: 0.75, dodge: 0.85, lead: 1, cadence: 5 },
};

const CELL = 20;
const COLS = TUNING.arenaWidth / CELL;
const ROWS = TUNING.arenaHeight / CELL;
const CLEARANCE = TUNING.playerRadius + 3;

const blockedAt = (x: number, y: number, margin: number): boolean =>
  x < TUNING.wallThickness + margin ||
  y < TUNING.wallThickness + margin ||
  x > TUNING.arenaWidth - TUNING.wallThickness - margin ||
  y > TUNING.arenaHeight - TUNING.wallThickness - margin ||
  OBSTACLES.some((o) => x > o.x - margin && x < o.x + o.w + margin && y > o.y - margin && y < o.y + o.h + margin);

const WALKABLE = new Uint8Array(COLS * ROWS);
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    WALKABLE[r * COLS + c] = blockedAt((c + 0.5) * CELL, (r + 0.5) * CELL, CLEARANCE) ? 0 : 1;
  }
}

export function lineOfSight(ax: number, ay: number, bx: number, by: number): boolean {
  const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / 8);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (blockedAt(ax + (bx - ax) * t, ay + (by - ay) * t, TUNING.bulletRadius + 1)) return false;
  }
  return true;
}

const MOVES: readonly (readonly [number, number])[] = [
  [0, 0],
  [112, 0],
  [80, 80],
  [0, 112],
  [-80, 80],
  [-112, 0],
  [-80, -80],
  [0, -112],
  [80, -80],
];

interface Seen {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alive: boolean;
}

/**
 * CPU。人間と同じ形式の入力だけを出力し、ゲーム状態を書き換えない。
 * 相手の情報は reaction tick 前のものを使い、照準の旋回速度にも上限を設ける。
 * 判断材料は共有の基準シミュレーションなので、比較モードの両方式へ必ず同じ入力が渡る。
 */
export class BotSource implements InputSource {
  private readonly profile: Profile;
  private readonly history: Seen[] = [];
  private aim: number;
  private heldAim: number;
  private move: readonly [number, number] = MOVES[0]!;
  private nextDecision = 0;
  private shieldUntil = -1;
  private dashAt = -1;
  private dashMove: readonly [number, number] = MOVES[0]!;
  private readonly field = new Int16Array(COLS * ROWS);
  private readonly dodged = new Set<number>();

  constructor(
    private readonly player: 0 | 1,
    difficulty: Difficulty,
    private readonly seed: number,
  ) {
    this.profile = PROFILES[difficulty];
    this.aim = this.heldAim = player === 0 ? 0 : 128;
  }

  sample(tick: number, s: GameState): PackedInput {
    const me = playerAt(this.player);
    const foe = playerAt(1 - this.player);
    this.history.push({
      x: s[foe + P.x]! / FP,
      y: s[foe + P.y]! / FP,
      vx: s[foe + P.vx]! / FP,
      vy: s[foe + P.vy]! / FP,
      alive: s[foe + P.alive] === 1,
    });
    if (this.history.length > this.profile.reaction + 1) this.history.shift();
    const seen = this.history[0]!;
    const x = s[me + P.x]! / FP;
    const y = s[me + P.y]! / FP;
    const distance = Math.hypot(seen.x - x, seen.y - y);
    const visible = lineOfSight(x, y, seen.x, seen.y);

    this.turnTowards(tick, x, y, seen, distance);
    this.considerDodge(tick, s, x, y);
    if (tick >= this.nextDecision) this.decide(tick, x, y, seen, distance, visible);

    let buttons = 0;
    const desired = Math.atan2(seen.y - y, seen.x - x) / (Math.PI * 2) * 256;
    const error = Math.abs(((this.aim - desired + 384) % 256) - 128);
    const burst = hashUnit(this.seed, Math.floor(tick / 26), 5, this.player) < this.profile.aggression;
    if (seen.alive && visible && burst && error < 14 + 600 / Math.max(60, distance)) buttons |= BTN_FIRE;
    let move = this.move;
    if (tick >= this.dashAt && tick < this.dashAt + 3) {
      buttons |= BTN_DASH;
      move = this.dashMove;
    }
    if (tick < this.shieldUntil) buttons |= BTN_SHIELD;
    if (tick % this.profile.cadence === 0) this.heldAim = Math.round(this.aim) & 255;
    return packRaw(move[0], move[1], this.heldAim, buttons);
  }

  private turnTowards(tick: number, x: number, y: number, seen: Seen, distance: number): void {
    const flight = (distance / (TUNING.bulletSpeed / FP)) * this.profile.lead;
    const catchUp = this.profile.reaction * this.profile.lead * 0.5;
    const tx = seen.x + seen.vx * (flight + catchUp);
    const ty = seen.y + seen.vy * (flight + catchUp);
    const wobble = Math.sin(tick * 0.041 + this.seed) * this.profile.wobble + Math.sin(tick * 0.113) * this.profile.wobble * 0.4;
    const target = (Math.atan2(ty - y, tx - x) / (Math.PI * 2)) * 256 + wobble;
    const diff = ((((target - this.aim) % 256) + 384) % 256) - 128;
    this.aim += Math.max(-this.profile.turn, Math.min(this.profile.turn, diff * 0.35));
    this.aim = ((this.aim % 256) + 256) % 256;
  }

  private considerDodge(tick: number, s: GameState, x: number, y: number): void {
    const me = playerAt(this.player);
    for (let k = 0; k < MAX_BULLETS; k++) {
      const b = bulletAt(k);
      if (s[b + B.active] === 0 || s[b + B.owner] === this.player) continue;
      const id = s[b + B.id]!;
      // 発射から反応時間が経つまでは「見えていない」
      if (this.dodged.has(id) || TUNING.bulletLife - s[b + B.life]! < this.profile.reaction * 0.7) continue;
      const dx = s[b + B.dx]! / FP;
      const dy = s[b + B.dy]! / FP;
      const fx = x - s[b + B.x]! / FP;
      const fy = y - s[b + B.y]! / FP;
      const t = (fx * dx + fy * dy) / (dx * dx + dy * dy);
      if (t < 1 || t > 16) continue;
      const side = fx * dy - fy * dx;
      const miss = Math.abs(side) / Math.hypot(dx, dy);
      if (miss > 24) continue;
      this.dodged.add(id);
      if (this.dodged.size > 64) this.dodged.clear();
      if (hashUnit(this.seed, id, 9, this.player) > this.profile.dodge) continue;
      const direction = side >= 0 ? 1 : -1;
      const away = nearestMove(dy * direction, -dx * direction);
      const back = nearestMove(-dy * direction, dx * direction);
      const pick = this.clear(x, y, away, 60) ? away : back;
      if (s[me + P.dashCd] === 0 && this.clear(x, y, pick, 60)) {
        this.dashAt = tick;
        this.dashMove = pick;
        this.move = pick;
        this.nextDecision = tick + 10;
      } else if (s[me + P.shieldCd] === 0) {
        this.shieldUntil = tick + 16;
      } else {
        this.move = pick;
        this.nextDecision = tick + 8;
      }
      return;
    }
  }

  private clear(x: number, y: number, move: readonly [number, number], reach: number): boolean {
    const l = Math.hypot(move[0], move[1]) || 1;
    return !blockedAt(x + (move[0] / l) * reach, y + (move[1] / l) * reach, CLEARANCE);
  }

  /** 8方向を採点して選ぶ。射線・適正距離・障害物・同じ動きの継続を考慮する。 */
  private decide(tick: number, x: number, y: number, seen: Seen, distance: number, visible: boolean): void {
    this.nextDecision = tick + 12 + (hash32(this.seed, tick, 3, this.player) % 14);
    if (!visible || distance > 420) this.computeField(seen.x, seen.y);
    const strafe = hash32(this.seed, Math.floor(tick / 70), 4, this.player) & 1 ? 1 : -1;
    let best = -Infinity;
    for (const [index, move] of MOVES.entries()) {
      const l = Math.hypot(move[0], move[1]) || 1;
      const nx = x + (move[0] / l) * 44 * (index === 0 ? 0 : 1);
      const ny = y + (move[1] / l) * 44 * (index === 0 ? 0 : 1);
      if (blockedAt(nx, ny, CLEARANCE) || blockedAt((x + nx) / 2, (y + ny) / 2, CLEARANCE - 2)) continue;
      let score = hashUnit(this.seed, tick, index, 6) * 22;
      if (!visible || distance > 420) {
        const cell = this.field[Math.floor(ny / CELL) * COLS + Math.floor(nx / CELL)]!;
        score -= (cell < 0 ? 200 : cell) * 14;
      } else {
        const d = Math.hypot(seen.x - nx, seen.y - ny);
        score -= Math.abs(d - 250) * 0.35;
        const tx = -(seen.y - y) / distance;
        const ty = (seen.x - x) / distance;
        score += ((move[0] / l) * tx + (move[1] / l) * ty) * strafe * 26;
        if (index === 0) score -= 24;
        if (!lineOfSight(nx, ny, seen.x, seen.y)) score -= 12;
      }
      if (move === this.move) score += 8;
      if (score > best) {
        best = score;
        this.move = move;
      }
    }
  }

  /** 相手までの距離場 (幅優先探索) */
  private computeField(tx: number, ty: number): void {
    this.field.fill(-1);
    const start = Math.floor(ty / CELL) * COLS + Math.floor(tx / CELL);
    const queue = [start];
    this.field[start] = 0;
    for (let i = 0; i < queue.length; i++) {
      const at = queue[i]!;
      const c = at % COLS;
      for (const next of [at - COLS, at + COLS, c > 0 ? at - 1 : -1, c < COLS - 1 ? at + 1 : -1]) {
        if (next < 0 || next >= WALKABLE.length || !WALKABLE[next] || this.field[next] !== -1) continue;
        this.field[next] = this.field[at]! + 1;
        queue.push(next);
      }
    }
  }
}

function nearestMove(dx: number, dy: number): readonly [number, number] {
  let best = MOVES[1]!;
  let score = -Infinity;
  for (const move of MOVES.slice(1)) {
    const dot = (move[0] * dx + move[1] * dy) / Math.hypot(move[0], move[1]);
    if (dot > score) {
      score = dot;
      best = move;
    }
  }
  return best;
}

/** 試合が終わっていれば入力を止める用途などに使う */
export const isMatchOver = (s: GameState): boolean => s[H.phase] === 3;
