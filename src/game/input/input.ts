import { BUTTON_MASK } from '../simulation/constants';

/**
 * 入力は 32bit に量子化する: [moveX:i8][moveY:i8][aim:u8][buttons:u8]
 * ボタンは「押されているか(held-state)」。押下の瞬間は GameState.prevButtons との差で求める。
 * 中立入力は 0。
 */
export type PackedInput = number;

/** 移動軸は 16 刻みに量子化し、アナログ操作の微小な揺れで予測を外さないようにする。 */
export const AXIS_MAX = 112;

const quantizeAxis = (v: number): number => {
  const clamped = v > 1 ? 1 : v < -1 ? -1 : Number.isFinite(v) ? v : 0;
  return Math.round(clamped * 7) * 16;
};

export function packInput(moveX: number, moveY: number, aim: number, buttons: number): PackedInput {
  return packRaw(quantizeAxis(moveX), quantizeAxis(moveY), aim, buttons);
}

export function packRaw(mx: number, my: number, aim: number, buttons: number): PackedInput {
  return ((mx & 0xff) | ((my & 0xff) << 8) | ((aim & 0xff) << 16) | ((buttons & BUTTON_MASK) << 24)) >>> 0;
}

export const inputMoveX = (i: PackedInput): number => (i << 24) >> 24;
export const inputMoveY = (i: PackedInput): number => (i << 16) >> 24;
export const inputAim = (i: PackedInput): number => (i >>> 16) & 0xff;
export const inputButtons = (i: PackedInput): number => (i >>> 24) & BUTTON_MASK;

/** ネットワークから来た値をシミュレーションへ入れる前に正規化する。 */
export function isValidInput(i: PackedInput): boolean {
  return (
    Number.isInteger(i) &&
    i >= 0 &&
    i <= 0xffffffff &&
    i >>> 24 <= BUTTON_MASK &&
    Math.abs(inputMoveX(i)) <= AXIS_MAX &&
    Math.abs(inputMoveY(i)) <= AXIS_MAX
  );
}

/** 描画側の角度(rad)を 256 方向へ量子化する。ゲーム判定には量子化後の整数だけが渡る。 */
export const angleToDir = (radians: number): number => Math.round((radians / (Math.PI * 2)) * 256) & 0xff;

export function describeInput(i: PackedInput): string {
  const x = inputMoveX(i);
  const y = inputMoveY(i);
  const b = inputButtons(i);
  const arrows = ['↖', '↑', '↗', '←', '·', '→', '↙', '↓', '↘'];
  const move = arrows[(Math.sign(y) + 1) * 3 + Math.sign(x) + 1]!;
  return `${move}${b & 1 ? ' FIRE' : ''}${b & 2 ? ' DASH' : ''}${b & 4 ? ' SHIELD' : ''} @${inputAim(i)}`;
}
