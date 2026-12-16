import { OBSTACLES } from '../game/collision/arena';
import { TUNING } from '../game/simulation/constants';
import { hash32 } from '../game/simulation/rng';
import { RAMPS } from './palette';

/**
 * 機体スプライトの生成器。
 * 部品(多角形・円)を高さ付きで定義し、向きごとに高さ場を作って法線から陰影を付け、
 * 5色のランプへ量子化する。光源が画面に固定されるので、どの向きでも光の当たり方が揃う。
 */
export const SPRITE = 48;
export const DIRS = 32;
/** 1テクセルが何論理単位か */
export const UNITS_PER_TEXEL = 1.25;

type Ramp = keyof typeof RAMPS;
interface Shape {
  points?: readonly (readonly [number, number])[];
  circle?: readonly [number, number, number];
  z: number;
  bevel: number;
  ramp: Ramp;
  /** 自発光 (陰影なしで最明色) */
  glow?: boolean;
}

const rect = (x0: number, x1: number, y0: number, y1: number): (readonly [number, number])[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];
const both = (make: (side: 1 | -1) => Shape): Shape[] => [make(1), make(-1)];
const band = (x0: number, x1: number, inner: number, outer: number, side: number): (readonly [number, number])[] =>
  side > 0 ? rect(x0, x1, inner, outer) : rect(x0, x1, -outer, -inner);

/** A: 鋭い矢じり形の高速機 LANCER */
const LANCER_BASE: Shape[] = [
  ...both((s) => ({ points: band(-12, 9, 8, 14, s), z: 2, bevel: 2, ramp: 'steel' })),
  ...both((s) => ({ points: band(6, 13, 9, 13, s), z: 2.4, bevel: 1.5, ramp: 'cyan' })),
  ...both((s) => ({ points: band(-15, -11, 9, 13, s), z: 1.5, bevel: 1, ramp: 'dark' })),
  { points: rect(-9, 6, -9, 9), z: 2.6, bevel: 3, ramp: 'dark' },
];
const LANCER_TURRET: Shape[] = [
  { points: rect(6, 20, -1.7, 1.7), z: 4, bevel: 1, ramp: 'steel' },
  { points: rect(17, 21, -2.4, 2.4), z: 4.2, bevel: 1, ramp: 'cyan' },
  {
    points: [
      [12, 0],
      [3, 7.5],
      [-10, 8.5],
      [-6, 0],
      [-10, -8.5],
      [3, -7.5],
    ],
    z: 5,
    bevel: 3.2,
    ramp: 'cyan',
  },
  { points: rect(-8, -2, -2, 2), z: 8.4, bevel: 1, ramp: 'dark' },
  { circle: [3, 0, 2.6], z: 9, bevel: 1, ramp: 'cyan', glow: true },
];

/** B: 四脚の重装機 BULWARK */
const BULWARK_BASE: Shape[] = [
  ...([
    [9, 9],
    [9, -9],
    [-9, 9],
    [-9, -9],
  ] as const).flatMap(([x, y]): Shape[] => [
    { circle: [x, y, 6], z: 1.8, bevel: 2.6, ramp: 'steel' },
    { circle: [x * 1.12, y * 1.12, 2.4], z: 4.5, bevel: 1, ramp: 'orange' },
  ]),
  { points: rect(-8, 8, -11, 11), z: 2.2, bevel: 2, ramp: 'dark' },
  { points: rect(-11, 11, -8, 8), z: 2.2, bevel: 2, ramp: 'dark' },
];
const hexagon = (r: number): (readonly [number, number])[] =>
  Array.from({ length: 6 }, (_, i) => [Math.cos((i * Math.PI) / 3) * r, Math.sin((i * Math.PI) / 3) * r] as const);
const BULWARK_TURRET: Shape[] = [
  { points: rect(6, 18, -3, 3), z: 4, bevel: 1.5, ramp: 'steel' },
  { points: rect(15, 20, -4.2, 4.2), z: 4.6, bevel: 1.2, ramp: 'orange' },
  { points: hexagon(11), z: 5, bevel: 3.2, ramp: 'orange' },
  ...both((s) => ({ points: band(-6, 5, 8.5, 12.5, s), z: 6, bevel: 1.5, ramp: 'steel' })),
  { circle: [0, 0, 5], z: 8.6, bevel: 1, ramp: 'dark' },
  { circle: [0, 0, 2.9], z: 10, bevel: 1, ramp: 'orange', glow: true },
];

/** 図形内なら境界までの距離、外なら負 */
function inside(shape: Shape, x: number, y: number): number {
  if (shape.circle) {
    const [cx, cy, r] = shape.circle;
    return r - Math.hypot(x - cx, y - cy);
  }
  const pts = shape.points!;
  let distance = Infinity;
  let within = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[j]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within;
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    distance = Math.min(distance, Math.hypot(x - ax - dx * t, y - ay - dy * t));
  }
  return within ? distance : -distance;
}

const toRgb = (h: string): [number, number, number] => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];

function paint(shapes: readonly Shape[], direction: number, out: ImageData): void {
  const angle = (direction / DIRS) * Math.PI * 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const n = SPRITE;
  const height = new Float32Array(n * n).fill(-1);
  const top = new Int16Array(n * n).fill(-1);
  for (let py = 0; py < n; py++) {
    for (let px = 0; px < n; px++) {
      const wx = px + 0.5 - n / 2;
      const wy = py + 0.5 - n / 2;
      const x = wx * cos + wy * sin;
      const y = -wx * sin + wy * cos;
      for (const [i, shape] of shapes.entries()) {
        const d = inside(shape, x, y);
        if (d < 0) continue;
        const h = shape.z + Math.min(d, shape.bevel);
        if (h > height[py * n + px]!) {
          height[py * n + px] = h;
          top[py * n + px] = i;
        }
      }
    }
  }
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= n || y >= n ? -1 : height[y * n + x]!);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4;
      const index = top[y * n + x]!;
      if (index < 0) {
        // 1テクセルの暗い輪郭。床の模様に埋もれないようにする
        const edge = at(x - 1, y) >= 0 || at(x + 1, y) >= 0 || at(x, y - 1) >= 0 || at(x, y + 1) >= 0;
        if (edge) out.data.set([4, 6, 13, 255], o);
        continue;
      }
      const shape = shapes[index]!;
      const ramp = RAMPS[shape.ramp];
      let level = 4;
      if (!shape.glow) {
        const clamp = (v: number): number => Math.max(-2.5, Math.min(2.5, v));
        const gx = clamp(Math.max(0, at(x + 1, y)) - Math.max(0, at(x - 1, y)));
        const gy = clamp(Math.max(0, at(x, y + 1)) - Math.max(0, at(x, y - 1)));
        const light = 0.52 + gx * 0.13 + gy * 0.2 + height[y * n + x]! * 0.012;
        const dither = ((x + y) & 1) * 0.06;
        level = Math.max(0, Math.min(4, Math.floor((light + dither) * 4.6)));
      }
      out.data.set([...toRgb(ramp[level]!), 255], o);
    }
  }
}

export interface Region {
  u: number;
  v: number;
  w: number;
  h: number;
}

const makeCanvas = (w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return [canvas, canvas.getContext('2d', { willReadFrequently: true })!];
};

export interface PixelAtlas {
  canvas: HTMLCanvasElement;
  /** [player][0=base,1=turret][direction] */
  mech(player: number, part: 0 | 1, direction: number): Region;
  /** 単色の影・ホログラム用シルエット */
  white: Region;
}

/** 1024x512: 16列 x 8行。player ごとに base 32 + turret 32 */
export function buildPixelAtlas(): PixelAtlas {
  const cols = 16;
  const width = cols * 64;
  const heightPx = 8 * 64 + 64;
  const [canvas, g] = makeCanvas(width, heightPx);
  const sets = [
    [LANCER_BASE, LANCER_TURRET],
    [BULWARK_BASE, BULWARK_TURRET],
  ];
  const cell = (player: number, part: number, direction: number): [number, number] => {
    const index = player * 64 + part * 32 + direction;
    return [(index % cols) * 64 + 8, Math.floor(index / cols) * 64 + 8];
  };
  for (let player = 0; player < 2; player++) {
    for (let part = 0; part < 2; part++) {
      for (let d = 0; d < DIRS; d++) {
        const image = g.createImageData(SPRITE, SPRITE);
        paint(sets[player]![part]!, d, image);
        const [x, y] = cell(player, part, d);
        g.putImageData(image, x, y);
      }
    }
  }
  g.fillStyle = '#fff';
  g.fillRect(0, 8 * 64, 64, 64);
  return {
    canvas,
    mech(player, part, direction) {
      const [x, y] = cell(player, part, ((direction % DIRS) + DIRS) % DIRS);
      return { u: x / width, v: y / heightPx, w: SPRITE / width, h: SPRITE / heightPx };
    },
    white: { u: 16 / width, v: (8 * 64 + 16) / heightPx, w: 32 / width, h: 32 / heightPx },
  };
}

export interface GlowAtlas {
  canvas: HTMLCanvasElement;
  soft: Region;
  core: Region;
  streak: Region;
  ring: Region;
  shield: Region;
  star: Region;
}

/** 加算合成用の発光素材 (Linear フィルタ)。ピクセル素材とは別テクスチャにする。 */
export function buildGlowAtlas(): GlowAtlas {
  const S = 128;
  const [canvas, g] = makeCanvas(S * 3, S * 2);
  const region = (c: number, r: number): Region => ({ u: c / 3 + 0.5 / (S * 3), v: r / 2 + 0.5 / (S * 2), w: 1 / 3 - 1 / (S * 3), h: 1 / 2 - 1 / (S * 2) });
  const perPixel = (c: number, r: number, f: (x: number, y: number) => number): void => {
    const image = g.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const v = Math.max(0, Math.min(1, f(((x + 0.5) / S) * 2 - 1, ((y + 0.5) / S) * 2 - 1)));
        image.data.set([255, 255, 255, Math.round(v * 255)], (y * S + x) * 4);
      }
    }
    g.putImageData(image, c * S, r * S);
  };
  const falloff = (d: number, p: number): number => (d >= 1 ? 0 : (1 - d) ** p);
  perPixel(0, 0, (x, y) => falloff(Math.hypot(x, y), 2.4));
  perPixel(1, 0, (x, y) => falloff(Math.hypot(x, y), 0.8) * (Math.hypot(x, y) < 0.55 ? 1 : 0.35));
  // 弾道: 右端(先頭)が明るく、左へ細く消える
  perPixel(2, 0, (x, y) => {
    const t = (x + 1) / 2;
    const width = 0.12 + t * 0.6;
    return t ** 1.6 * falloff(Math.abs(y) / width, 1.4) * (x > 0.92 ? (1 - x) / 0.08 : 1);
  });
  perPixel(0, 1, (x, y) => {
    const d = Math.hypot(x, y);
    return Math.max(0, 1 - Math.abs(d - 0.86) / 0.09) + Math.max(0, 1 - Math.abs(d - 0.86) / 0.14) * 0.25 * (d < 0.86 ? 1 : 0);
  });
  // シールド: 六角格子 + 縁の発光
  perPixel(1, 1, (x, y) => {
    const d = Math.hypot(x, y);
    if (d > 0.97) return 0;
    const scale = 5.2;
    const qx = x * scale;
    const qy = y * scale;
    const hexDistance = (px: number, py: number): number => Math.max(Math.abs(px) * 0.866 + Math.abs(py) * 0.5, Math.abs(py));
    let best = Infinity;
    for (let i = -4; i <= 4; i++) {
      for (let j = -5; j <= 5; j++) {
        const cx = i * 1.732 + (j & 1) * 0.866;
        const cy = j * 1.5;
        best = Math.min(best, hexDistance(qx - cx, qy - cy));
      }
    }
    const line = Math.max(0, 1 - Math.abs(best - 0.86) / 0.1);
    return line * (0.12 + d * d * 0.55) + Math.max(0, 1 - Math.abs(d - 0.9) / 0.07) + d ** 4 * 0.3;
  });
  perPixel(2, 1, (x, y) => {
    const arm = falloff(Math.abs(x), 1.5) * falloff(Math.abs(y) * 9, 1) + falloff(Math.abs(y), 1.5) * falloff(Math.abs(x) * 9, 1);
    return arm + falloff(Math.hypot(x, y), 4) * 0.8;
  });
  return { canvas, soft: region(0, 0), core: region(1, 0), streak: region(2, 0), ring: region(0, 1), shield: region(1, 1), star: region(2, 1) };
}

export interface FloorTextures {
  /** RGB = 地の色, A = 高さ (法線の計算用) */
  albedo: Uint8Array;
  /** RGB = 自発光, A = 点滅の位相 */
  emissive: Uint8Array;
  width: number;
  height: number;
}

/** 床と壁。1テクセル = 2単位。壁の天面は当たり判定の矩形と完全に一致させる。 */
export function buildFloor(): FloorTextures {
  const width = TUNING.arenaWidth / 2;
  const height = TUNING.arenaHeight / 2;
  const albedo = new Uint8Array(width * height * 4);
  const emissive = new Uint8Array(width * height * 4);
  const noise = (x: number, y: number, k: number): number => hash32(k, x, y, 0) / 4294967296;
  const set = (x: number, y: number, c: readonly number[], h: number): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 4;
    albedo[o] = c[0]!;
    albedo[o + 1] = c[1]!;
    albedo[o + 2] = c[2]!;
    albedo[o + 3] = h;
  };
  const glow = (x: number, y: number, c: readonly number[], phase = 0): void => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const o = (y * width + x) * 4;
    emissive[o] = c[0]!;
    emissive[o + 1] = c[1]!;
    emissive[o + 2] = c[2]!;
    emissive[o + 3] = phase;
  };
  const CYAN = [30, 150, 178];
  const ORANGE = [190, 92, 30];
  const VIOLET = [86, 72, 190];

  // 床パネル: 32テクセル角。継ぎ目・リベット・摩耗・ときどき格子状の通気パネル
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cx = Math.floor(x / 32);
      const cy = Math.floor(y / 32);
      const lx = x % 32;
      const ly = y % 32;
      const tone = noise(cx, cy, 1);
      const split = noise(cx, cy, 2) > 0.55;
      let v = 27 + tone * 9 + (noise(x, y, 3) - 0.5) * 4;
      let h = 120;
      if (noise(x >> 2, y >> 1, 4) > 0.94) v += 5;
      if (lx === 0 || ly === 0 || (split && (cx + cy) % 2 === 0 ? lx === 16 : split && ly === 16)) {
        v = 12;
        h = 60;
      } else if (lx === 1 || ly === 1) v += 7;
      if ((lx === 4 || lx === 28) && (ly === 4 || ly === 28)) {
        v += 16;
        h = 170;
      }
      if (tone > 0.86 && lx > 6 && lx < 26 && ly > 6 && ly < 26 && ly % 3 === 0) {
        v = 11;
        h = 40;
      }
      set(x, y, [v * 0.72, v * 0.86, v * 1.34], h);
    }
  }
  // 64単位グリッドの交点にだけ淡い十字灯を置き、距離感の手掛かりにする
  for (let gy = 1; gy < 10; gy++) {
    for (let gx = 1; gx < 15; gx++) {
      const c = gx < 7.5 ? CYAN : ORANGE;
      for (let k = -2; k <= 2; k++) {
        const dim = k === 0 ? 0.75 : 0.28;
        glow(gx * 32 + k, gy * 32, c.map((v) => v * dim), (gx * 17 + gy * 31) & 255);
        glow(gx * 32, gy * 32 + k, c.map((v) => v * dim), (gx * 17 + gy * 31) & 255);
      }
    }
  }
  // 中央の円形マーキングと、両陣地の出撃パッド
  const circle = (cx: number, cy: number, r: number, c: readonly number[], gap: number, strength: number): void => {
    const steps = Math.ceil(r * 8);
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      if (gap > 0 && Math.floor((a / (Math.PI * 2)) * gap) % 2) continue;
      glow(Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), c.map((v) => v * strength), i & 255);
    }
  };
  circle(240, 160, 62, VIOLET, 0, 0.55);
  circle(240, 160, 66, VIOLET, 24, 0.5);
  circle(240, 160, 96, VIOLET, 48, 0.28);
  for (const [px, c] of [[55, CYAN], [425, ORANGE]] as const) {
    circle(px, 160, 17, c, 0, 0.8);
    circle(px, 160, 21, c, 12, 0.7);
    for (let k = -5; k <= 5; k++) {
      const x = px + (px < 240 ? 1 : -1) * (6 - Math.abs(k));
      glow(x, 160 + k, c);
      glow(x - (px < 240 ? 5 : -5), 160 + k, c.map((v) => v * 0.5));
    }
  }
  // 陣地から中央へ走る配線
  for (const [py, dir] of [[92, 1], [228, -1]] as const) {
    for (let x = 44; x < 200; x++) glow(x, py + (x > 120 ? dir * Math.min(20, x - 120) : 0), CYAN.map((v) => v * 0.3), x & 255);
    for (let x = 280; x < 436; x++) glow(x, py + (x < 360 ? dir * Math.min(20, 360 - x) : 0), ORANGE.map((v) => v * 0.3), (x * 3) & 255);
  }

  const block = (x0: number, y0: number, w: number, h: number, color: readonly number[], face: number): void => {
    // 落ち影
    for (let y = y0; y < y0 + h + face + 5; y++) {
      for (let x = x0 - 2; x < x0 + w + 5; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const o = (y * width + x) * 4;
        for (let k = 0; k < 3; k++) {
          albedo[o + k] = albedo[o + k]! * 0.45;
          emissive[o + k] = emissive[o + k]! * 0.3;
        }
      }
    }
    for (let y = y0; y < y0 + h + face; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const lx = x - x0;
        const ly = y - y0;
        glow(x, y, [0, 0, 0]);
        if (ly >= h) {
          // 手前の側面
          const v = 22 - (ly - h) * 3 + (lx % 8 === 0 ? -8 : 0);
          set(x, y, [v * 0.7, v * 0.85, v * 1.3], 90);
          if (ly === h + 1 && lx % 8 > 1) glow(x, y, color, (lx * 5) & 255);
          continue;
        }
        const edge = Math.min(lx, ly, w - 1 - lx, h - 1 - ly);
        let v = 52 + (noise(x, y, 8) - 0.5) * 5;
        let height8 = 230;
        if (edge === 0) v = ly === 0 || lx === 0 ? 112 : 74;
        else if (edge === 1) v = 34;
        else if (edge === 3) v = 62;
        else if (edge > 4 && (lx + ly) % 10 < 3) v = 42;
        if (edge === 2) height8 = 200;
        set(x, y, [v * 0.72, v * 0.88, v * 1.22], height8);
        if (edge === 2) glow(x, y, color.map((k) => k * 0.85), ((lx + ly) * 3) & 255);
      }
    }
  };
  for (const o of OBSTACLES) {
    const center = o.x + o.w / 2;
    block(o.x / 2, o.y / 2, o.w / 2, o.h / 2, center < 470 ? CYAN : center > 490 ? ORANGE : VIOLET, 5);
  }
  // 外壁
  const t = TUNING.wallThickness / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const d = Math.min(x, y, width - 1 - x, height - 1 - y);
      if (d >= t) continue;
      const along = y < t || y >= height - t ? x : y;
      const v = d === t - 1 ? 96 : d === t - 2 ? 30 : along % 24 === 0 ? 20 : 44 + (noise(x, y, 9) - 0.5) * 5;
      set(x, y, [v * 0.7, v * 0.85, v * 1.25], 225);
      glow(x, y, [0, 0, 0]);
      if (d === t - 4 && along % 24 > 5 && along % 24 < 19) glow(x, y, x < width / 2 ? CYAN : ORANGE, (along * 2) & 255);
    }
  }
  return { albedo, emissive, width, height };
}
