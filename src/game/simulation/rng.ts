/** xorshift32。状態は GameState 内に保存し、ロールバックの対象とする。 */
export function nextRandom(state: number): number {
  let x = state | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x | 0;
}

/**
 * 状態を持たないハッシュ乱数。通信シミュレータ用。
 * (seed, キー) だけで値が決まるので、呼び出し順やフレームレートに影響されない。
 */
export function hash32(seed: number, a: number, b: number, c: number): number {
  let h = seed | 0;
  for (const k of [a, b, c]) {
    h = Math.imul(h ^ (k | 0), 0x9e3779b1);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
  }
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** [0, 1) */
export const hashUnit = (seed: number, a: number, b: number, c: number): number => hash32(seed, a, b, c) / 4294967296;
