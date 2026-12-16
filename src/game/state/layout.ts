import { Mode, Phase, PLAYERS, TUNING, FP } from '../simulation/constants';

/**
 * GameState は固定長 Int32Array そのもの。
 * 保存 = コピー、復元 = コピー、ハッシュ = 全ワード走査、と正規化が自明になり、
 * GekkoNet (WASM) の状態バッファともバイト単位で受け渡しできる。
 */
export type GameState = Int32Array;

export const H = {
  tick: 0,
  rng: 1,
  round: 2,
  phase: 3,
  phaseTicks: 4,
  roundTicks: 5,
  mode: 6,
  /** 直近ラウンドの勝者: -1=未定, 0/1=プレイヤー, 2=引き分け */
  roundWinner: 7,
  matchWinner: 8,
  score0: 9,
  score1: 10,
} as const;
export const HEADER_SIZE = 12;

export const P = {
  x: 0,
  y: 1,
  vx: 2,
  vy: 3,
  aim: 4,
  hp: 5,
  prevButtons: 6,
  fireCd: 7,
  dashTicks: 8,
  dashCd: 9,
  dashVx: 10,
  dashVy: 11,
  shieldTicks: 12,
  shieldCd: 13,
  alive: 14,
  respawn: 15,
  /** このプレイヤーが発行する次の弾ID用カウンタ */
  shotSeq: 16,
  lastHitTick: 17,
  lastFireTick: 18,
} as const;
export const PLAYER_STRIDE = 20;
export const PLAYERS_AT = HEADER_SIZE;

export const B = { active: 0, id: 1, owner: 2, x: 3, y: 4, dx: 5, dy: 6, life: 7 } as const;
export const BULLET_STRIDE = 8;
export const MAX_BULLETS = 20;
export const BULLETS_AT = PLAYERS_AT + PLAYERS * PLAYER_STRIDE;

export const STATE_WORDS = BULLETS_AT + MAX_BULLETS * BULLET_STRIDE;
export const STATE_BYTES = STATE_WORDS * 4;

export const playerAt = (index: number): number => PLAYERS_AT + index * PLAYER_STRIDE;
export const bulletAt = (slot: number): number => BULLETS_AT + slot * BULLET_STRIDE;

export interface InitialOptions {
  seed: number;
  mode: Mode;
  /** 論理単位での初期位置の上書き (シナリオ用) */
  positions?: readonly (readonly [number, number])[];
  aims?: readonly number[];
  hp?: readonly number[];
}

export const SPAWNS: readonly (readonly [number, number])[] = [
  [110, 320],
  [850, 320],
];

export function createState(options: InitialOptions): GameState {
  const s = new Int32Array(STATE_WORDS);
  s[H.rng] = options.seed | 0 || 0x1a2b3c4d;
  s[H.round] = 1;
  s[H.mode] = options.mode;
  s[H.phase] = options.mode === Mode.Match ? Phase.Countdown : Phase.Fight;
  s[H.phaseTicks] = options.mode === Mode.Match ? TUNING.countdownTicks : 0;
  s[H.roundTicks] = TUNING.roundTicks;
  s[H.roundWinner] = -1;
  s[H.matchWinner] = -1;
  for (let i = 0; i < PLAYERS; i++) {
    const [x, y] = options.positions?.[i] ?? SPAWNS[i]!;
    const p = playerAt(i);
    s[p + P.x] = x * FP;
    s[p + P.y] = y * FP;
    s[p + P.aim] = options.aims?.[i] ?? (i === 0 ? 0 : 128);
    s[p + P.hp] = options.hp?.[i] ?? TUNING.maxHp;
    s[p + P.alive] = 1;
    s[p + P.lastHitTick] = -1000;
    s[p + P.lastFireTick] = -1000;
  }
  return s;
}

/** FNV-1a (32bit, ワード単位)。0 は「未計算」と区別するため 1 に寄せる。 */
export function hashState(s: GameState): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < STATE_WORDS; i++) {
    const v = s[i]!;
    h = Math.imul(h ^ (v & 0xffff), 0x01000193);
    h = Math.imul(h ^ (v >>> 16), 0x01000193);
  }
  return h >>> 0 || 1;
}

export const formatHash = (h: number): string => (h >>> 0).toString(16).padStart(8, '0');

export interface PlayerSummary {
  x: number;
  y: number;
  hp: number;
  alive: boolean;
}

export interface StateSummary {
  tick: number;
  hash: number;
  players: [PlayerSummary, PlayerSummary];
}

const summarizePlayer = (s: GameState, i: number): PlayerSummary => {
  const p = playerAt(i);
  return { x: s[p + P.x]! / FP, y: s[p + P.y]! / FP, hp: s[p + P.hp]!, alive: s[p + P.alive] === 1 };
};

export const summarize = (s: GameState, hash = hashState(s)): StateSummary => ({
  tick: s[H.tick]!,
  hash,
  players: [summarizePlayer(s, 0), summarizePlayer(s, 1)],
});
