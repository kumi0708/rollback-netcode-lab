import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, LinearSRGBColorSpace, NearestFilter, OrthographicCamera, Scene, WebGLRenderer } from 'three';
import { FP, TUNING } from '../game/simulation/constants';
import { B, bulletAt, H, MAX_BULLETS, P, playerAt, type GameState } from '../game/state/layout';
import type { RollbackEvent } from '../netcode/interfaces/types';
import { Effects, type SoundCue } from './Effects';
import { Floor, type Light } from './floor';
import { hex, SEMANTIC, TEAM, type RGB } from './palette';
import { SpriteBatch } from './SpriteBatch';
import { buildFloor, buildGlowAtlas, buildPixelAtlas, DIRS, SPRITE, UNITS_PER_TEXEL, type FloorTextures, type GlowAtlas, type PixelAtlas } from './sprites';
import type { Camera, FrameView } from './types';

const WHITE: RGB = [1, 1, 1];
const CORRECTED = hex(SEMANTIC.corrected);
const PREDICTED = hex(SEMANTIC.predicted);
const CONFIRMED = hex(SEMANTIC.confirmed);
const SPRITE_UNITS = SPRITE * UNITS_PER_TEXEL;
const DEBRIS = 1;

/** ゴーストを画面に残す時間 (実験時計のtick) */
export const GHOST_LIFE = 40;

interface SharedAssets {
  pixel: PixelAtlas;
  glow: GlowAtlas;
  floor: FloorTextures;
}
let shared: SharedAssets | null = null;
const assets = (): SharedAssets => (shared ??= { pixel: buildPixelAtlas(), glow: buildGlowAtlas(), floor: buildFloor() });

export interface DisplayPlayer {
  x: number;
  y: number;
  baseDir: number;
  aimDir: number;
}

/** 1画面ぶんの WebGL 描画。状態は読むだけで、判定には一切関与しない。 */
export class ArenaRenderer {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(0, 1, 0, 1, -10, 10);
  private readonly floor: Floor;
  private readonly under: SpriteBatch;
  private readonly glowUnder: SpriteBatch;
  private readonly body: SpriteBatch;
  private readonly glowOver: SpriteBatch;
  private readonly textures: CanvasTexture[];
  readonly effects = new Effects();
  readonly display: [DisplayPlayer, DisplayPlayer] = [
    { x: 0, y: 0, baseDir: 0, aimDir: 0 },
    { x: 0, y: 0, baseDir: DIRS / 2, aimDir: DIRS / 2 },
  ];
  /** 訂正の見た目を滑らかにするための残差。描画専用で、状態へは戻さない。 */
  private readonly offset = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  private lastClock = 0;
  private lastTime = 0;
  private readonly lastAfterimage = [0, 0];
  private readonly deadSince = [-1, -1];
  view: Camera = { x: 480, y: 320, zoom: 1 };
  private width = 1;
  private height = 1;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private readonly playSound: (cue: SoundCue, x: number) => void,
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.setClearColor(0x05070d);
    const a = assets();
    const pixel = new CanvasTexture(a.pixel.canvas);
    pixel.magFilter = NearestFilter;
    pixel.minFilter = LinearMipmapLinearFilter;
    const glow = new CanvasTexture(a.glow.canvas);
    glow.magFilter = LinearFilter;
    glow.minFilter = LinearMipmapLinearFilter;
    for (const t of [pixel, glow]) {
      t.flipY = false;
      t.premultiplyAlpha = false;
      t.needsUpdate = true;
    }
    this.textures = [pixel, glow];
    this.floor = new Floor(a.floor);
    this.under = new SpriteBatch(glow, 64, false, 1);
    this.glowUnder = new SpriteBatch(glow, 256, true, 2);
    this.body = new SpriteBatch(pixel, 512, false, 3);
    this.glowOver = new SpriteBatch(glow, 900, true, 4);
    this.scene.add(this.floor.mesh, this.under.mesh, this.glowUnder.mesh, this.body.mesh, this.glowOver.mesh);
  }

  resize(width: number, height: number, pixelRatio: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
  }

  /** 世界座標 → CSSピクセル */
  project(x: number, y: number): [number, number] {
    const s = this.scale();
    return [(x - this.view.x) * s + this.width / 2, (y - this.view.y) * s + this.height / 2];
  }
  /** CSSピクセル → 世界座標 */
  unproject(px: number, py: number): [number, number] {
    const s = this.scale();
    return [(px - this.width / 2) / s + this.view.x, (py - this.height / 2) / s + this.view.y];
  }
  scale(): number {
    return Math.min(this.width / TUNING.arenaWidth, this.height / TUNING.arenaHeight) * this.view.zoom;
  }

  reset(): void {
    this.effects.reset();
    for (const o of this.offset) o.x = o.y = 0;
    this.lastAfterimage.fill(0);
  }

  render(f: FrameView): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;
    if (f.clock < this.lastClock - 2) this.reset();
    const clockDelta = Math.max(0, f.clock - this.lastClock);
    this.lastClock = f.clock;

    this.effects.consume(f.output, f.clock, this.playSound);
    this.effects.prune(f.clock);
    this.updateDisplay(f, dt, clockDelta);

    const shake = f.reducedMotion ? 0 : this.effects.shake * f.visual.shake;
    this.effects.shake *= Math.exp(-dt * 9);
    this.view = {
      x: f.camera.x + (Math.random() - 0.5) * shake * 9,
      y: f.camera.y + (Math.random() - 0.5) * shake * 9,
      zoom: f.camera.zoom,
    };
    const s = this.scale();
    this.camera.left = this.view.x - this.width / 2 / s;
    this.camera.right = this.view.x + this.width / 2 / s;
    this.camera.top = this.view.y - this.height / 2 / s;
    this.camera.bottom = this.view.y + this.height / 2 / s;
    this.camera.updateProjectionMatrix();

    for (const b of [this.under, this.glowUnder, this.body, this.glowOver]) b.begin();
    const lights: Light[] = [];
    this.drawPlayers(f, lights);
    this.drawBullets(f, lights);
    this.drawEffects(f, lights);
    if (f.overlay.ghosts) this.drawGhosts(f);
    for (const b of [this.under, this.glowUnder, this.body, this.glowOver]) b.end();
    this.floor.update(f.reducedMotion ? 0 : now / 1000, f.visual.glow, lights);
    this.renderer.render(this.scene, this.camera);
  }

  private updateDisplay(f: FrameView, dt: number, clockDelta: number): void {
    const cur = f.client.state;
    const prev = f.client.previousState;
    for (const r of f.output.rollbacks) {
      for (const i of [0, 1] as const) {
        const before = r.before.players[i];
        const after = r.after.players[i];
        if (!before.alive || !after.alive) continue;
        this.offset[i]!.x += before.x - after.x;
        this.offset[i]!.y += before.y - after.y;
      }
    }
    for (const i of [0, 1] as const) {
      const p = playerAt(i);
      const d = this.display[i];
      const o = this.offset[i]!;
      const cx = cur[p + P.x]! / FP;
      const cy = cur[p + P.y]! / FP;
      const px = prev[p + P.x]! / FP;
      const py = prev[p + P.y]! / FP;
      const teleported = Math.hypot(cx - px, cy - py) > 40;
      // 補間は実験時計で減衰させ、スローやコマ送りでも訂正の様子を追えるようにする
      const decay = !f.overlay.smoothing || teleported ? 0 : Math.exp(-Math.min(clockDelta, 6) / 4.5);
      o.x *= decay;
      o.y *= decay;
      const alpha = teleported ? 1 : f.alpha;
      d.x = px + (cx - px) * alpha + o.x;
      d.y = py + (cy - py) * alpha + o.y;
      d.aimDir = Math.round((cur[p + P.aim]! / 256) * DIRS) % DIRS;
      const vx = cur[p + P.vx]!;
      const vy = cur[p + P.vy]!;
      if (vx * vx + vy * vy > 90000) {
        const target = (Math.atan2(vy, vx) / (Math.PI * 2)) * DIRS;
        const diff = ((((target - d.baseDir) % DIRS) + DIRS * 1.5) % DIRS) - DIRS / 2;
        d.baseDir = (d.baseDir + diff * Math.min(1, dt * 16) + DIRS) % DIRS;
      }
    }
  }

  private mech(player: number, x: number, y: number, baseDir: number, aimDir: number, tint: RGB, alpha: number, amount: number, recoil = 0): void {
    const atlas = assets().pixel;
    this.body.add(atlas.mech(player, 0, Math.round(baseDir)), x, y, SPRITE_UNITS, SPRITE_UNITS, 0, tint, alpha, amount);
    const a = (aimDir / DIRS) * Math.PI * 2;
    this.body.add(atlas.mech(player, 1, aimDir), x - Math.cos(a) * recoil, y - Math.sin(a) * recoil, SPRITE_UNITS, SPRITE_UNITS, 0, tint, alpha, amount);
  }

  private drawPlayers(f: FrameView, lights: Light[]): void {
    const g = assets().glow;
    const s = f.client.state;
    const tick = s[H.tick]!;
    for (const i of [0, 1] as const) {
      const p = playerAt(i);
      const d = this.display[i];
      const team = TEAM[i];
      if (s[p + P.alive] === 0) {
        // 未確定のKOでは爆発させず、明滅する輪郭で「まだ覆り得る」ことを示す
        if (this.deadSince[i]! < 0) this.deadSince[i] = tick;
        if (f.client.confirmedThrough < this.deadSince[i]! - 1) {
          this.mech(i, d.x, d.y, d.baseDir, d.aimDir, PREDICTED, 0.35 + 0.25 * Math.sin(f.clock * 0.9), 0.8);
        }
        continue;
      }
      this.deadSince[i] = -1;
      const vx = s[p + P.vx]! / FP;
      const vy = s[p + P.vy]! / FP;
      const speed = Math.hypot(vx, vy);
      const dashing = s[p + P.dashTicks]! > 0;
      const hover = f.reducedMotion ? 0 : Math.sin(f.clock * 0.09 + i * 2) * 0.8;

      this.under.add(g.soft, d.x + 4, d.y + 8, 62, 48, 0, [0, 0, 0], 0.85);
      this.glowUnder.add(g.soft, d.x, d.y, 96, 96, 0, team, 0.3 * f.visual.glow);
      lights.push({ x: d.x, y: d.y, radius: 150, r: team[0] * 0.75, g: team[1] * 0.75, b: team[2] * 0.75 });

      // 推進炎: 進行方向の後ろへ、速度に比例して伸びる
      if (speed > 0.6) {
        const a = Math.atan2(vy, vx);
        const flicker = f.reducedMotion ? 1 : 0.8 + Math.random() * 0.4;
        const length = (dashing ? 92 : 14 + speed * 9) * flicker;
        for (const side of i === 0 ? [-11, 11] : [-9, 0, 9]) {
          const bx = d.x - Math.cos(a) * (14 + length / 2) - Math.sin(a) * side;
          const by = d.y - Math.sin(a) * (14 + length / 2) + Math.cos(a) * side;
          this.glowUnder.add(g.streak, bx, by, length, dashing ? 26 : 15, a, team, dashing ? 0.95 : 0.6);
        }
      }
      if (dashing && f.clock - this.lastAfterimage[i]! >= 1.6) {
        this.lastAfterimage[i] = f.clock;
        this.effects.afterimage(d.x, d.y, i, Math.round(d.aimDir), f.clock);
      }

      const sinceHit = tick - s[p + P.lastHitTick]!;
      const hitFlash = sinceHit >= 0 && sinceHit < 8 ? (1 - sinceHit / 8) * f.visual.flash : 0;
      const sinceFire = tick - s[p + P.lastFireTick]!;
      const recoil = sinceFire >= 0 && sinceFire < 7 ? (1 - sinceFire / 7) * 5 : 0;
      this.mech(i, d.x, d.y + hover, d.baseDir, d.aimDir, WHITE, 1, hitFlash * 0.85, recoil);

      const hp = s[p + P.hp]!;
      if (hp <= 40 && !f.reducedMotion && Math.random() < 0.18) {
        this.glowOver.add(g.star, d.x + (Math.random() - 0.5) * 26, d.y + (Math.random() - 0.5) * 26, 22, 22, Math.random() * 3, WHITE, 0.8);
      }

      const shield = s[p + P.shieldTicks]!;
      if (shield > 0) {
        const opening = Math.min(1, (TUNING.shieldTicks - shield + 1) / 3);
        const size = TUNING.shieldRadius * 2.28 * (0.7 + opening * 0.3);
        this.glowOver.add(g.shield, d.x, d.y, size, size, f.clock * 0.02, team, 0.95);
        this.glowOver.add(g.soft, d.x, d.y, size * 1.7, size * 1.7, 0, team, 0.32 * f.visual.glow);
        lights.push({ x: d.x, y: d.y, radius: 220, r: team[0] * 1.3, g: team[1] * 1.3, b: team[2] * 1.3 });
      }
    }
  }

  private drawBullets(f: FrameView, lights: Light[]): void {
    const g = assets().glow;
    const s = f.client.state;
    for (let k = 0; k < MAX_BULLETS; k++) {
      const b = bulletAt(k);
      if (s[b + B.active] === 0) continue;
      const team = TEAM[s[b + B.owner]! as 0 | 1];
      const dx = s[b + B.dx]! / FP;
      const dy = s[b + B.dy]! / FP;
      const x = s[b + B.x]! / FP - dx * (1 - f.alpha);
      const y = s[b + B.y]! / FP - dy * (1 - f.alpha);
      const a = Math.atan2(dy, dx);
      const travelled = (TUNING.bulletLife - s[b + B.life]!) * Math.hypot(dx, dy);
      const tail = Math.min(84, 16 + travelled);
      this.glowOver.add(g.streak, x - (Math.cos(a) * tail) / 2 + Math.cos(a) * 6, y - (Math.sin(a) * tail) / 2 + Math.sin(a) * 6, tail, 20, a, team, 0.95);
      this.glowOver.add(g.streak, x - Math.cos(a) * 5, y - Math.sin(a) * 5, 26, 10, a, WHITE, 1);
      this.glowOver.add(g.soft, x, y, 52, 52, 0, team, 0.55 * f.visual.glow);
      lights.push({ x, y, radius: 105, r: team[0] * 0.9, g: team[1] * 0.9, b: team[2] * 0.9 });
    }
  }

  private tone(t: number): RGB {
    return t === 3 ? CORRECTED : t === 2 ? WHITE : TEAM[t as 0 | 1];
  }

  private drawEffects(f: FrameView, lights: Light[]): void {
    const a = assets();
    const g = a.glow;
    for (const e of this.effects.active) {
      const age = f.clock - e.born;
      if (age < 0) continue;
      const t = age / e.life;
      const k = 1 - t;
      const color = this.tone(e.tone);
      switch (e.kind) {
        case 'muzzle':
          this.glowOver.add(g.star, e.x, e.y, e.size * (0.6 + t), e.size * (0.6 + t), e.rotation, color, k * f.visual.flash);
          this.glowOver.add(g.soft, e.x, e.y, e.size * 1.5, e.size * 1.5, 0, color, k * 0.8 * f.visual.flash);
          lights.push({ x: e.x, y: e.y, radius: 190, r: color[0] * k * 1.6, g: color[1] * k * 1.6, b: color[2] * k * 1.6 });
          break;
        case 'flash':
          this.glowOver.add(g.soft, e.x, e.y, e.size * (0.5 + t * 0.7), e.size * (0.5 + t * 0.7), 0, color, k * k * f.visual.flash);
          lights.push({ x: e.x, y: e.y, radius: e.size * 2.2, r: color[0] * k * 1.8, g: color[1] * k * 1.8, b: color[2] * k * 1.8 });
          break;
        case 'ring': {
          const size = e.size * (0.25 + 0.75 * (1 - k * k * k));
          this.glowOver.add(g.ring, e.x, e.y, size, size, 0, color, k * 0.95);
          break;
        }
        case 'spark': {
          const drag = (1 - Math.exp(-age * 0.11)) / 0.11;
          this.glowOver.add(g.streak, e.x + e.vx * drag, e.y + e.vy * drag, e.size * (0.4 + k), 4 + k * 3, e.rotation, color, k);
          break;
        }
        case 'debris': {
          const drag = (1 - Math.exp(-age * 0.08)) / 0.08;
          const shade = 0.35 + k * 0.5;
          this.body.add(a.pixel.white, e.x + e.vx * drag, e.y + e.vy * drag, e.size, e.size, e.rotation + age * 0.08, [color[0] * shade, color[1] * shade, color[2] * shade], Math.min(1, k * 3), DEBRIS);
          break;
        }
        case 'afterimage':
          // ダッシュ残像: 塗りつぶしのチーム色。予測ゴースト(輪郭+縞)とは見た目を分ける
          this.mech(e.tone, e.x, e.y, e.direction, e.direction, color, k * 0.4, 1);
          break;
        case 'cancel': {
          this.glowOver.add(g.ring, e.x, e.y, e.size * (1.25 - t * 0.5), e.size * (1.25 - t * 0.5), 0, color, k);
          for (const r of [Math.PI / 4, -Math.PI / 4]) {
            this.glowOver.add(g.streak, e.x, e.y, e.size * 0.62, 9, r, color, k);
            this.glowOver.add(g.streak, e.x, e.y, e.size * 0.62, 9, r + Math.PI, color, k);
          }
          break;
        }
      }
    }
  }

  /** 実際に記録された訂正だけをゴーストとして返す */
  static visibleGhosts(f: FrameView): { event: RollbackEvent; strength: number }[] {
    const out: { event: RollbackEvent; strength: number }[] = [];
    const events = f.client.rollbackEvents();
    for (let i = events.length - 1; i >= 0 && out.length < 3; i--) {
      const event = events[i]!;
      const selected = event.index === f.selectedRollback;
      const age = f.clock - event.atClockTick;
      if (!selected && (age > GHOST_LIFE || age < 0)) {
        if (f.selectedRollback === null && age > GHOST_LIFE) break;
        continue;
      }
      if (event.correctionDistance < 2) continue;
      out.push({ event, strength: selected ? 1 : 1 - age / GHOST_LIFE });
    }
    return out;
  }

  private drawGhosts(f: FrameView): void {
    for (const { event, strength } of ArenaRenderer.visibleGhosts(f)) {
      for (const i of [0, 1] as const) {
        const b = event.before.players[i];
        const a = event.after.players[i];
        if (Math.hypot(a.x - b.x, a.y - b.y) < 2 || !b.alive) continue;
        const d = this.display[i];
        this.mech(i, b.x, b.y, d.baseDir, d.aimDir, PREDICTED, strength * 0.5, 0.75);
      }
    }
    if (f.overlay.confirmed) {
      const through = f.client.confirmedThrough;
      const state = through >= 0 && through < f.client.head - 1 ? f.client.stateBefore(through + 1) : null;
      const remote = (1 - f.client.localPlayer) as 0 | 1;
      if (state) this.stateGhost(state, remote, CONFIRMED, 0.34, f);
    }
    if (f.overlay.reference && f.reference) {
      for (const i of [0, 1] as const) this.stateGhost(f.reference, i, WHITE, 0.3, f);
    }
  }

  private stateGhost(state: GameState, i: 0 | 1, color: RGB, alpha: number, f: FrameView): void {
    const p = playerAt(i);
    if (state[p + P.alive] === 0) return;
    const x = state[p + P.x]! / FP;
    const y = state[p + P.y]! / FP;
    const live = f.client.state;
    if (Math.hypot(x - live[p + P.x]! / FP, y - live[p + P.y]! / FP) < 3) return;
    this.mech(i, x, y, this.display[i].baseDir, Math.round((state[p + P.aim]! / 256) * DIRS) % DIRS, color, alpha, 0.85);
  }

  dispose(): void {
    for (const b of [this.under, this.glowUnder, this.body, this.glowOver]) b.dispose();
    this.floor.dispose();
    for (const t of this.textures) t.dispose();
    this.renderer.dispose();
  }
}
