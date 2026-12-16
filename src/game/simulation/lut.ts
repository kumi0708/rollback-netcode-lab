// 256方向の固定LUT (Q14)。実行時の三角関数は環境差があり得るため、生成済み整数を埋め込む。
// 生成式: round(sin(i * PI / 128) * 16384), i = 0..64。残りの象限は対称性で展開する。
const QUARTER = [
  0, 402, 804, 1205, 1606, 2006, 2404, 2801, 3196, 3590, 3981, 4370, 4756, 5139, 5520, 5897, 6270,
  6639, 7005, 7366, 7723, 8076, 8423, 8765, 9102, 9434, 9760, 10080, 10394, 10702, 11003, 11297,
  11585, 11866, 12140, 12406, 12665, 12916, 13160, 13395, 13623, 13842, 14053, 14256, 14449,
  14635, 14811, 14978, 15137, 15286, 15426, 15557, 15679, 15791, 15893, 15986, 16069, 16143,
  16207, 16261, 16305, 16340, 16364, 16379, 16384,
] as const;

export const DIRECTIONS = 256;
export const DIR_SHIFT = 16384;

export const SIN = new Int32Array(DIRECTIONS);
export const COS = new Int32Array(DIRECTIONS);

for (let i = 0; i < DIRECTIONS; i++) {
  const quadrant = i >> 6;
  const offset = i & 63;
  const rising = QUARTER[offset]!;
  const falling = QUARTER[64 - offset]!;
  SIN[i] = quadrant === 0 ? rising : quadrant === 1 ? falling : quadrant === 2 ? -rising : -falling;
  COS[i] = quadrant === 0 ? falling : quadrant === 1 ? -rising : quadrant === 2 ? -falling : rising;
}
