import { FP, TUNING } from '../simulation/constants';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 障害物 (論理単位)。点対称なので両者の条件は等しい。 */
export const OBSTACLES: readonly Rect[] = [
  { x: 440, y: 292, w: 80, h: 56 },
  { x: 232, y: 168, w: 28, h: 120 },
  { x: 700, y: 352, w: 28, h: 120 },
  { x: 232, y: 424, w: 96, h: 28 },
  { x: 632, y: 188, w: 96, h: 28 },
  { x: 430, y: 108, w: 100, h: 24 },
  { x: 430, y: 508, w: 100, h: 24 },
];

/** シミュレーション用の固定小数点版 [minX, minY, maxX, maxY] */
export const OBSTACLES_FP: readonly (readonly [number, number, number, number])[] = OBSTACLES.map((r) => [
  r.x * FP,
  r.y * FP,
  (r.x + r.w) * FP,
  (r.y + r.h) * FP,
]);

export const BOUNDS_FP = {
  minX: TUNING.wallThickness * FP,
  minY: TUNING.wallThickness * FP,
  maxX: (TUNING.arenaWidth - TUNING.wallThickness) * FP,
  maxY: (TUNING.arenaHeight - TUNING.wallThickness) * FP,
} as const;
