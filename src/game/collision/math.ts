/**
 * 整数演算ヘルパー。
 * 除算の丸めは「0方向への切り捨て」に統一する。-0 は Int32Array 格納時に 0 になる。
 * 中間値は必ず 2^53 未満に収める (tests/unit/math.test.ts で境界を検査)。
 */
export const idiv = (a: number, b: number): number => Math.trunc(a / b);

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** floor(sqrt(n))。浮動小数点 sqrt の誤差を整数比較で必ず補正する。 */
export function isqrt(n: number): number {
  if (n <= 0) return 0;
  let r = Math.floor(Math.sqrt(n));
  while (r * r > n) r--;
  while ((r + 1) * (r + 1) <= n) r++;
  return r;
}

/** 衝突時刻の分解能 (Q16)。NO_HIT は「このtick中は当たらない」。 */
export const T_ONE = 65536;
export const NO_HIT = T_ONE + 1;

/**
 * 点 (px,py) が (dx,dy) だけ動く間に、半径 r だけ広げた矩形へ入る時刻。
 * 角は正方形として扱う (弾半径 4 に対して視覚差は無視できる)。
 */
export function sweepRect(
  px: number,
  py: number,
  dx: number,
  dy: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): number {
  let enter = 0;
  let exit = T_ONE;
  for (let axis = 0; axis < 2; axis++) {
    const p = axis === 0 ? px : py;
    const d = axis === 0 ? dx : dy;
    const lo = axis === 0 ? minX : minY;
    const hi = axis === 0 ? maxX : maxY;
    if (d === 0) {
      if (p <= lo || p >= hi) return NO_HIT;
      continue;
    }
    const a = idiv((lo - p) * T_ONE, d);
    const b = idiv((hi - p) * T_ONE, d);
    const near = a < b ? a : b;
    const far = a < b ? b : a;
    if (near > enter) enter = near;
    if (far < exit) exit = far;
    if (enter >= exit) return NO_HIT;
  }
  return enter;
}

/** 点が動く間に円 (cx,cy,r) へ最初に触れる時刻。トンネリングしない。 */
export function sweepCircle(
  px: number,
  py: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  r: number,
): number {
  const fx = px - cx;
  const fy = py - cy;
  // 遠い相手は事前に除外する。これにより以降の積は 2^53 未満に収まる。
  const reach = r + Math.abs(dx) + Math.abs(dy);
  if (fx > reach || fx < -reach || fy > reach || fy < -reach) return NO_HIT;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  const b = fx * dx + fy * dy;
  if (a === 0 || b >= 0) return NO_HIT;
  const disc = b * b - a * c;
  if (disc < 0) return NO_HIT;
  const numerator = -b - isqrt(disc);
  if (numerator > a) return NO_HIT;
  return idiv(numerator * T_ONE, a);
}
