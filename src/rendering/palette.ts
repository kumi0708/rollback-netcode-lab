export type RGB = readonly [number, number, number];

export const hex = (h: string): RGB => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

/** 暗→明の5段階ランプ。スプライトの陰影は必ずこの色だけで描く。 */
export const RAMPS = {
  cyan: ['#0a2c3d', '#0f5a70', '#1798ad', '#49dcea', '#d4ffff'],
  orange: ['#42180c', '#82330f', '#cf611a', '#ff9a40', '#ffe7bd'],
  steel: ['#0d1220', '#1c2740', '#344563', '#5d7496', '#a4bcd6'],
  dark: ['#070a14', '#10172a', '#1c2741', '#2c3b5c', '#4a5f88'],
} as const;

export const TEAM: readonly [RGB, RGB] = [hex('#35e6ff'), hex('#ff953a')];
export const TEAM_CSS = ['#35e6ff', '#ff9a40'] as const;

/** UI・タイムライン・オーバーレイ共通の意味色 */
export const SEMANTIC = {
  confirmed: '#4fe08a',
  predicted: '#ffd447',
  corrected: '#ff4f9a',
  resim: '#5c8dff',
  missing: '#56617d',
  stall: '#8b93a8',
} as const;
