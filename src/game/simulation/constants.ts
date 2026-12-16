/** 固定小数点: 1論理単位 = 256 (Q8) */
export const FP = 256;
export const TICK_RATE = 60;
export const TICK_MS = 1000 / TICK_RATE;

/** ルール・状態レイアウトを変えたら必ず上げる。リプレイとオンライン接続の互換判定に使う。 */
export const RULES_VERSION = 1;

export const PLAYERS = 2;

/** 調整可能なゲームパラメータ (単位: 論理単位 / tick) */
export const TUNING = {
  arenaWidth: 960,
  arenaHeight: 640,
  wallThickness: 16,
  playerRadius: 14,
  /** 240単位/秒 = 4単位/tick */
  moveSpeed: 4 * FP,
  /** 目標速度への追従量。約3tickで最高速に達し、入力への反応を鈍らせない。 */
  acceleration: 340,
  /** 640単位/秒 = 10.667単位/tick */
  bulletSpeed: Math.floor((640 * FP) / TICK_RATE),
  bulletRadius: 4,
  bulletLife: 90,
  fireInterval: 12,
  damage: 20,
  knockback: 2 * FP,
  maxHp: 100,
  dashTicks: 8,
  dashSpeed: 12 * FP,
  dashCooldown: 60,
  shieldTicks: 18,
  shieldMinTicks: 6,
  shieldCooldown: 120,
  shieldRadius: 24,
  roundTicks: 60 * TICK_RATE,
  countdownTicks: 90,
  roundEndTicks: 150,
  respawnTicks: 75,
  winsNeeded: 2,
  maxRounds: 3,
} as const;

export const BTN_FIRE = 1;
export const BTN_DASH = 2;
export const BTN_SHIELD = 4;
export const BUTTON_MASK = 7;

export const enum Mode {
  /** 60秒3ラウンド制 */
  Match = 0,
  /** 撃破数を数えながら無制限に復帰する練習・比較用 */
  Practice = 1,
  /** シナリオ用。復帰・時間切れなし */
  Lab = 2,
}

export const enum Phase {
  Countdown = 0,
  Fight = 1,
  RoundEnd = 2,
  MatchEnd = 3,
}
