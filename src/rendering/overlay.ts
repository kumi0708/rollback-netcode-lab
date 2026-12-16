import { OBSTACLES } from '../game/collision/arena';
import { FP, TUNING } from '../game/simulation/constants';
import { B, bulletAt, MAX_BULLETS, P, playerAt, type GameState } from '../game/state/layout';
import type { Translate } from '../i18n';
import { classify } from '../netcode/rollback/diff';
import { ArenaRenderer } from './ArenaRenderer';
import { SEMANTIC, TEAM_CSS } from './palette';
import type { FrameView } from './types';

const FONT = '"DotGothic16", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
const TOAST_LIFE = 70;

/** ラベル・矢印・当たり判定など、文字と細線の層。数値はすべて記録された実データから取る。 */
export function drawOverlay(g: CanvasRenderingContext2D, width: number, height: number, ratio: number, r: ArenaRenderer, f: FrameView, t: Translate): void {
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  g.clearRect(0, 0, width, height);
  g.lineJoin = 'round';
  const s = r.scale();
  const state = f.client.state;
  const small = Math.max(10, Math.min(13, 11 * s));

  if (f.overlay.hitboxes) drawHitboxes(g, r, state, s);

  const tag = (text: string, x: number, y: number, color: string, size = small): void => {
    g.font = `${size}px ${FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 3.5;
    g.strokeStyle = 'rgba(4,7,14,.92)';
    g.strokeText(text, x, y);
    g.fillStyle = color;
    g.fillText(text, x, y);
  };

  // 確定位置: 最後に全入力が揃ったtickでの相手の位置
  const remote = (1 - f.client.localPlayer) as 0 | 1;
  const through = f.client.confirmedThrough;
  if (f.overlay.ghosts && f.overlay.confirmed && through >= 0 && through < f.client.head - 1) {
    const confirmed = f.client.stateBefore(through + 1);
    if (confirmed) outline(g, r, confirmed, state, remote, s, SEMANTIC.confirmed, f.overlay.labels ? t('overlay.confirmed', { n: through }) : '', tag, [5, 4]);
  }
  if (f.overlay.reference && f.reference) {
    for (const i of [0, 1] as const) outline(g, r, f.reference, state, i, s, '#e9f1ff', f.overlay.labels ? t('overlay.reference') : '', tag, [2, 3]);
  }

  if (f.overlay.ghosts) {
    // 重なって読めなくなるので、説明の文字は最も大きな訂正1件だけに付ける
    let largest = 0;
    for (const { event, strength } of ArenaRenderer.visibleGhosts(f)) if (strength > 0.35) largest = Math.max(largest, event.correctionDistance);
    for (const { event, strength } of ArenaRenderer.visibleGhosts(f)) {
      for (const i of [0, 1] as const) {
        const b = event.before.players[i];
        const a = event.after.players[i];
        if (!b.alive || Math.hypot(a.x - b.x, a.y - b.y) < 2) continue;
        const [bx, by] = r.project(b.x, b.y);
        const [ax, ay] = r.project(a.x, a.y);
        g.globalAlpha = Math.min(1, strength * 1.5);
        g.strokeStyle = SEMANTIC.predicted;
        g.lineWidth = 1.5;
        g.setLineDash([4, 3]);
        g.beginPath();
        g.arc(bx, by, (TUNING.playerRadius + 5) * s, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        arrow(g, bx, by, ax, ay, SEMANTIC.corrected);
        if (f.overlay.labels && strength > 0.35 && event.correctionDistance === largest) tag(t('overlay.before'), bx, by + (TUNING.playerRadius + 15) * s, SEMANTIC.predicted);
        g.globalAlpha = 1;
      }
    }
  }

  if (f.overlay.labels) {
    for (const i of [0, 1] as const) {
      if (state[playerAt(i) + P.alive] === 0) continue;
      const d = r.display[i];
      const [x, y] = r.project(d.x, d.y);
      const local = i === f.client.localPlayer;
      tag(`${i === 0 ? '▲ A' : '⬢ B'} ${local ? t('pane.you') : t('pane.remote')}`, x, y - (TUNING.playerRadius + 17) * s, TEAM_CSS[i]);
    }
  }

  drawToasts(g, r, f, t, s, tag);
}

type Tag = (text: string, x: number, y: number, color: string, size?: number) => void;

function drawToasts(g: CanvasRenderingContext2D, r: ArenaRenderer, f: FrameView, t: Translate, s: number, tag: Tag): void {
  const events = f.client.rollbackEvents();
  let stacked = 0;
  for (let k = events.length - 1; k >= 0 && stacked < 3; k--) {
    const e = events[k]!;
    const age = f.clock - e.atClockTick;
    if (age > TOAST_LIFE) break;
    if (age < 0) continue;
    const kinds = classify(e.changedEvents, e.correctionDistance).filter((x) => x !== 'move' && x !== 'projectile');
    if (kinds.length === 0) continue;
    const changed = e.changedEvents.find((d) => (d.before ?? d.after)!.type === 'hit') ?? e.changedEvents[0]!;
    const at = (changed.before ?? changed.after)!;
    const [x, y] = r.project(at.x, at.y);
    const life = age / TOAST_LIFE;
    const top = y - (44 + Math.min(1, age / 8) * 16) * Math.max(0.8, s) - stacked * 40;
    g.globalAlpha = Math.min(1, (1 - life) * 3);
    tag(kinds.map((kind) => t(`fix.${kind}`)).join(' / '), x, top, '#ff8fbe', Math.max(17, 24 * s));
    const lines = ([0, 1] as const)
      .filter((i) => e.before.players[i].hp !== e.after.players[i].hp)
      .map((i) => `${i === 0 ? 'A' : 'B'} HP ${e.before.players[i].hp} → ${e.after.players[i].hp}`);
    tag([t('events.ticks', { n: e.resimulatedTicks }), ...lines].join('   '), x, top + Math.max(17, 22 * s), '#fff', Math.max(11, 13 * s));
    g.globalAlpha = 1;
    stacked++;
  }
}

function outline(g: CanvasRenderingContext2D, r: ArenaRenderer, ghost: GameState, live: GameState, i: 0 | 1, s: number, color: string, label: string, tag: Tag, dash: number[]): void {
  const p = playerAt(i);
  if (ghost[p + P.alive] === 0) return;
  const x = ghost[p + P.x]! / FP;
  const y = ghost[p + P.y]! / FP;
  if (Math.hypot(x - live[p + P.x]! / FP, y - live[p + P.y]! / FP) < 3) return;
  const [px, py] = r.project(x, y);
  g.globalAlpha = 0.85;
  g.strokeStyle = color;
  g.lineWidth = 1.2;
  g.setLineDash(dash);
  const h = (TUNING.playerRadius + 4) * s;
  g.strokeRect(px - h, py - h, h * 2, h * 2);
  g.setLineDash([]);
  if (label) {
    // 下側は「訂正前の予測」が使うため、枠の外側 (本体と反対側) に置く
    const side = x < live[p + P.x]! / FP ? -1 : 1;
    tag(label, px + side * (h + 8 + g.measureText(label).width / 2), py, color);
  }
  g.globalAlpha = 1;
}

function arrow(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, color: string): void {
  const length = Math.hypot(x1 - x0, y1 - y0);
  if (length < 3) return;
  const a = Math.atan2(y1 - y0, x1 - x0);
  const head = Math.min(9, length * 0.6);
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = 2.5;
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1 - Math.cos(a) * head * 0.8, y1 - Math.sin(a) * head * 0.8);
  g.stroke();
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x1 - Math.cos(a - 0.45) * head, y1 - Math.sin(a - 0.45) * head);
  g.lineTo(x1 - Math.cos(a + 0.45) * head, y1 - Math.sin(a + 0.45) * head);
  g.fill();
}

function drawHitboxes(g: CanvasRenderingContext2D, r: ArenaRenderer, state: GameState, s: number): void {
  g.lineWidth = 1.25;
  g.strokeStyle = 'rgba(210,225,255,.55)';
  for (const o of OBSTACLES) {
    const [x, y] = r.project(o.x, o.y);
    g.strokeRect(x, y, o.w * s, o.h * s);
  }
  for (const i of [0, 1] as const) {
    const p = playerAt(i);
    if (state[p + P.alive] === 0) continue;
    const [x, y] = r.project(state[p + P.x]! / FP, state[p + P.y]! / FP);
    g.strokeStyle = TEAM_CSS[i];
    for (const radius of state[p + P.shieldTicks]! > 0 ? [TUNING.playerRadius, TUNING.shieldRadius] : [TUNING.playerRadius]) {
      g.beginPath();
      g.arc(x, y, radius * s, 0, Math.PI * 2);
      g.stroke();
    }
  }
  for (let k = 0; k < MAX_BULLETS; k++) {
    const b = bulletAt(k);
    if (state[b + B.active] === 0) continue;
    const x = state[b + B.x]! / FP;
    const y = state[b + B.y]! / FP;
    const [px, py] = r.project(x, y);
    const [nx, ny] = r.project(x + (state[b + B.dx]! / FP) * 8, y + (state[b + B.dy]! / FP) * 8);
    g.strokeStyle = TEAM_CSS[state[b + B.owner]! as 0 | 1];
    g.beginPath();
    g.arc(px, py, Math.max(2, TUNING.bulletRadius * s), 0, Math.PI * 2);
    g.moveTo(px, py);
    g.lineTo(nx, ny);
    g.stroke();
  }
}
