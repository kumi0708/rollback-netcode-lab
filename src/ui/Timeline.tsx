import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { inputButtons, inputMoveX, inputMoveY, type PackedInput } from '../game/input/input';
import type { SimEventType } from '../game/simulation/events';
import type { NetMethod, TickRecord } from '../netcode/interfaces/types';
import { SEMANTIC, TEAM_CSS } from '../rendering/palette';
import { useLab } from './context';
import { Segmented } from './controls';

const AXIS = 16;
const LABEL = 84;
const HISTORY = 900;
const MARKS: Partial<Record<SimEventType, string>> = { hit: 'H', block: 'B', wall: 'M', expire: 'M', dash: 'D', shield: 'S', ko: 'K', respawn: 'R', fire: '•' };
const RANK: SimEventType[] = ['ko', 'hit', 'block', 'shield', 'dash', 'wall', 'expire', 'respawn', 'fire'];

/** 直近のtickを5行で描く。色だけに頼らず、塗り・斜線・×・枠・文字を併用する。 */
export function Timeline() {
  const { lab, s, t } = useLab();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [method, setMethod] = useState<NetMethod>('rollback');
  /** null = 最新を追う。数値 = 右端に表示するtick */
  const [right, setRight] = useState<number | null>(null);
  const view = useRef({ right, method, cell: 9, from: 0 });
  view.current.right = right;
  const available = (['delay', 'rollback'] as const).filter((m) => lab.viewClient(m));
  const shown = available.includes(method) ? method : (available[0] ?? 'rollback');
  view.current.method = shown;

  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext('2d')!;
    let key = '';
    const draw = (): void => {
      const box = c.getBoundingClientRect();
      if (box.width < 10 || box.bottom < 0 || box.top > window.innerHeight) return;
      const client = lab.viewClient(view.current.method);
      const state = lab.state;
      const clock = lab.match?.clock ?? lab.experiment?.clock ?? 0;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const next = [client?.head, clock, client?.confirmedThrough, client?.stats.rollbackCount, view.current.right, view.current.method, state.selectedTick, state.selectedRollback, state.prefs.lang, box.width, box.height, ratio].join();
      if (next === key) return;
      key = next;
      if (c.width !== Math.round(box.width * ratio) || c.height !== Math.round(box.height * ratio)) {
        c.width = Math.round(box.width * ratio);
        c.height = Math.round(box.height * ratio);
      }
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      g.clearRect(0, 0, box.width, box.height);
      if (!client) return;

      const label = box.width < 560 ? 58 : LABEL;
      const width = box.width - label;
      const count = Math.max(width < 500 ? 48 : 120, Math.floor(width / 11));
      const cell = width / count;
      const tail = view.current.right ?? Math.max(clock, client.head) + 2;
      const from = tail - count;
      view.current.cell = cell;
      view.current.from = from;
      const row = (box.height - AXIS) / 5;
      const y = (r: number): number => AXIS + r * row;
      const x = (tick: number): number => label + (tick - from) * cell;
      const mono = `${Math.max(9, Math.min(11, cell + 1))}px "JetBrains Mono", monospace`;

      g.save();
      g.beginPath();
      g.rect(label, 0, width, box.height);
      g.clip();

      // 目盛り
      g.font = '10px "JetBrains Mono", monospace';
      g.textBaseline = 'middle';
      g.textAlign = 'left';
      for (let k = Math.ceil(from / 10) * 10; k < tail; k += 10) {
        if (k < 0) continue;
        g.fillStyle = k % 30 === 0 ? '#2b3a5c' : '#19233b';
        g.fillRect(x(k), 0, 1, box.height);
        if (k % 30 === 0 || cell > 8) {
          g.fillStyle = '#8796b5';
          g.fillText(String(k), x(k) + 3, AXIS / 2);
        }
      }

      // 巻き戻し区間の選択強調
      const selected = client.rollbackEvents().find((r) => r.index === state.selectedRollback);
      if (selected && view.current.method === 'rollback') {
        g.fillStyle = 'rgba(92,141,255,.16)';
        g.fillRect(x(selected.earliestMismatchTick), AXIS, (selected.previousHeadTick - selected.earliestMismatchTick) * cell, box.height);
      }

      const inset = Math.min(1, cell * 0.12);
      const block = (tick: number, r: number, color: string, alpha = 1): void => {
        g.globalAlpha = alpha;
        g.fillStyle = color;
        g.fillRect(x(tick) + inset, y(r) + 3, cell - inset * 2, row - 6);
        g.globalAlpha = 1;
      };
      const hatch = (tick: number, r: number, color: string): void => {
        block(tick, r, color, 0.28);
        g.strokeStyle = color;
        g.lineWidth = 1.2;
        g.save();
        g.beginPath();
        g.rect(x(tick) + inset, y(r) + 3, cell - inset * 2, row - 6);
        g.clip();
        g.beginPath();
        for (let k = -row; k < cell; k += 5) {
          g.moveTo(x(tick) + k, y(r) + row - 3);
          g.lineTo(x(tick) + k + row - 6, y(r) + 3);
        }
        g.stroke();
        g.restore();
      };
      const cross = (tick: number, r: number, color: string): void => {
        const cx = x(tick) + cell / 2;
        const cy = y(r) + row / 2;
        const h = Math.min(4, cell * 0.4);
        g.strokeStyle = color;
        g.lineWidth = 1.8;
        g.beginPath();
        g.moveTo(cx - h, cy - h);
        g.lineTo(cx + h, cy + h);
        g.moveTo(cx + h, cy - h);
        g.lineTo(cx - h, cy + h);
        g.stroke();
      };

      const me = client.localPlayer as 0 | 1;
      const other = (1 - me) as 0 | 1;
      for (let tick = Math.max(0, Math.floor(from)); tick < Math.min(tail, client.head); tick++) {
        const rec = client.record(tick);
        if (!rec) continue;
        drawInput(g, rec.inputs[me], TEAM_CSS[me], x(tick), y(0), cell, row);

        // 相手入力: 到着が間に合ったか、遅れたか、予測と違ったか
        if (rec.arrival < 0) {
          g.fillStyle = SEMANTIC.missing;
          g.fillRect(x(tick) + cell / 2 - 1, y(1) + row / 2 - 1, 2, 2);
        } else if (rec.mismatched) {
          block(tick, 1, SEMANTIC.corrected, 0.35);
          cross(tick, 1, SEMANTIC.corrected);
        } else drawInput(g, rec.inputs[other], TEAM_CSS[other], x(tick), y(1), cell, row, rec.wasPredicted ? 0.55 : 1);

        // 状態
        if (tick <= client.confirmedThrough) block(tick, 2, SEMANTIC.confirmed, rec.wasPredicted ? 0.6 : 0.9);
        else hatch(tick, 2, SEMANTIC.predicted);
        if (rec.resimulated > 0) {
          g.fillStyle = SEMANTIC.resim;
          g.fillRect(x(tick) + inset, y(2) + row - 5, cell - inset * 2, 3);
        }
        if (rec.stalledBefore > 0) {
          g.fillStyle = '#eef3ff';
          g.fillRect(x(tick) - 1.5, y(2) + 1, 3, row - 2);
          if (rec.stalledBefore > 1) {
            g.font = '9px "JetBrains Mono", monospace';
            g.textAlign = 'center';
            g.fillStyle = '#0a0f1c';
            g.fillRect(x(tick) - 8, y(2) + row / 2 - 5, 16, 10);
            g.fillStyle = '#eef3ff';
            g.fillText(`+${rec.stalledBefore}`, x(tick), y(2) + row / 2 + 0.5);
          }
        }
        drawEvent(g, rec, x(tick), y(4), cell, row, mono);
      }

      // 実験時計に対してまだ見せられていない区間 (= 操作の遅れ)
      if (clock > client.head) {
        g.fillStyle = 'rgba(139,147,168,.22)';
        g.fillRect(x(client.head), y(2) + 3, (clock - client.head) * cell, row - 6);
        g.strokeStyle = SEMANTIC.stall;
        g.setLineDash([3, 3]);
        g.strokeRect(x(client.head) + 0.5, y(2) + 3.5, (clock - client.head) * cell - 1, row - 7);
        g.setLineDash([]);
      }

      // 巻き戻し区間。重なりは2段に分けて読めるようにする
      for (const r of client.rollbackEvents()) {
        if (r.previousHeadTick < from || r.earliestMismatchTick > tail) continue;
        const lane = r.index % 2;
        const top = y(3) + 3 + lane * ((row - 6) / 2);
        const h = (row - 6) / 2 - 1;
        const x0 = x(r.earliestMismatchTick);
        const w = (r.previousHeadTick - r.earliestMismatchTick) * cell;
        const big = r.changedEvents.length > 0;
        g.fillStyle = r === selected ? '#e9f1ff' : big ? SEMANTIC.corrected : SEMANTIC.resim;
        g.globalAlpha = r === selected || big ? 1 : 0.65;
        g.fillRect(x0, top + h / 2 - 1, w, 2);
        g.fillRect(x0 + w - 2, top, 2, h);
        g.beginPath();
        g.moveTo(x0 - 1, top + h / 2);
        g.lineTo(x0 + 5, top);
        g.lineTo(x0 + 5, top + h);
        g.fill();
        g.globalAlpha = 1;
      }

      // 現在位置と選択
      g.fillStyle = '#e9f1ff';
      g.fillRect(x(client.head), AXIS, 1.5, box.height);
      if (state.selectedTick !== null) {
        g.strokeStyle = '#fff';
        g.lineWidth = 1.5;
        g.strokeRect(x(state.selectedTick) - 0.5, AXIS + 0.5, cell + 1, box.height - AXIS - 1);
      }
      g.restore();

      // 行見出し
      const translate = lab.t;
      const names = (['timeline.local', 'timeline.remote', 'timeline.state', 'timeline.rollback', 'timeline.events'] as const).map((k) => translate(k));
      g.font = `${label < 70 ? 10 : 11}px "Hiragino Kaku Gothic ProN", "Noto Sans JP", system-ui, sans-serif`;
      g.textAlign = 'left';
      names.forEach((name, r) => {
        g.fillStyle = '#19233b';
        g.fillRect(0, Math.round(y(r)), box.width, 1);
        g.fillStyle = '#a9b7d3';
        g.fillText(name, 2, y(r) + row / 2 + 1, label - 6);
      });
    };
    return lab.onFrame(draw);
  }, [lab]);

  const bounds = (value: number): number | null => {
    const head = lab.viewClient(view.current.method)?.head ?? 0;
    const clock = Math.max(head, lab.state.clock) + 2;
    if (value >= clock) return null;
    return Math.max(40, clock - HISTORY, value);
  };
  const drag = useRef<{ x: number; right: number; moved: boolean } | null>(null);
  const current = (): number => view.current.right ?? Math.max(lab.viewClient(shown)?.head ?? 0, lab.state.clock) + 2;

  const down = (e: PointerEvent<HTMLCanvasElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, right: current(), moved: false };
  };
  const move = (e: PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 4) d.moved = true;
    if (d.moved) setRight(bounds(Math.round(d.right - dx / view.current.cell)));
  };
  const up = (e: PointerEvent<HTMLCanvasElement>): void => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const box = e.currentTarget.getBoundingClientRect();
    const label = box.width < 560 ? 58 : LABEL;
    const px = e.clientX - box.left - label;
    if (px < 0) return;
    const tick = Math.floor(px / view.current.cell + view.current.from);
    const client = lab.viewClient(view.current.method);
    if (!client || tick < 0 || tick >= client.head) return lab.selectTick(null);
    // 見ている位置が流れて行かないよう、選択したら追従を止める
    if (view.current.right === null && !lab.state.paused) setRight(d.right);
    lab.selectTick(tick);
  };
  const key = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const client = lab.viewClient(view.current.method);
    if (!client) return;
    const step = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1);
    const tick = Math.max(0, Math.min(client.head - 1, (lab.state.selectedTick ?? client.head) + step));
    if (view.current.right === null) setRight(current());
    lab.selectTick(tick);
  };

  return (
    <section className="timeline" data-testid="timeline" aria-label={t('panel.timeline')}>
      <header>
        <h2>{t('timeline.title')}</h2>
        {available.length > 1 && (
          <Segmented label={t('timeline.view')} testId="timeline-method" value={shown} options={available.map((m) => ({ value: m, label: t(`method.${m}.short`) }))} onChange={setMethod} />
        )}
        <ul className="legend" aria-hidden="true">
          <li data-k="confirmed">{t('timeline.confirmed')}</li>
          <li data-k="predicted">{t('timeline.predicted')}</li>
          <li data-k="corrected">{t('timeline.corrected')}</li>
          <li data-k="resim">{t('timeline.resim')}</li>
          <li data-k="missing">{t('timeline.missing')}</li>
          <li data-k="stall">{t('timeline.stall')}</li>
        </ul>
        <button type="button" className="text-button" disabled={right === null} onClick={() => setRight(null)}>
          {t('timeline.follow')}
        </button>
      </header>
      <canvas
        ref={canvas}
        tabIndex={0}
        role="slider"
        aria-label={t('timeline.hint')}
        aria-valuemin={0}
        aria-valuemax={s.clock}
        aria-valuenow={s.selectedTick ?? s.clock}
        title={t('timeline.hint')}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => (drag.current = null)}
        onKeyDown={key}
        onWheel={(e) => {
          const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
          if (d !== 0) setRight(bounds(Math.round(current() + d / view.current.cell)));
        }}
      />
    </section>
  );
}

/** 移動方向を短い線、ボタンを下段の塗りで表す */
function drawInput(g: CanvasRenderingContext2D, input: PackedInput, color: string, x: number, y: number, w: number, h: number, alpha = 1): void {
  const mx = Math.sign(inputMoveX(input));
  const my = Math.sign(inputMoveY(input));
  const b = inputButtons(input);
  const cx = x + w / 2;
  const cy = y + h * 0.4;
  const k = Math.min(w * 0.42, h * 0.26);
  g.globalAlpha = alpha;
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = 1.4;
  if (mx !== 0 || my !== 0) {
    g.beginPath();
    g.moveTo(cx - mx * k, cy - my * k);
    g.lineTo(cx + mx * k, cy + my * k);
    g.stroke();
    g.fillRect(cx + mx * k - 1.4, cy + my * k - 1.4, 2.8, 2.8);
  } else g.fillRect(cx - 0.8, cy - 0.8, 1.6, 1.6);
  for (const [i, bit] of [1, 2, 4].entries()) if (b & bit) g.fillRect(x + (w / 3) * i + 0.3, y + h * 0.76, w / 3 - 0.6, 3);
  g.globalAlpha = 1;
}

function drawEvent(g: CanvasRenderingContext2D, rec: TickRecord, x: number, y: number, w: number, h: number, font: string): void {
  if (rec.events.length === 0) return;
  const top = [...rec.events].sort((a, b) => RANK.indexOf(a.type) - RANK.indexOf(b.type)).find((e) => MARKS[e.type]);
  if (!top) return;
  const strong = top.type === 'hit' || top.type === 'ko' || top.type === 'block';
  const color = top.player === 0 || top.player === 1 ? TEAM_CSS[top.player] : '#e9f1ff';
  if (strong) {
    g.fillStyle = color;
    g.fillRect(x, y + 2, Math.max(w, 9), h - 4);
  }
  g.font = font;
  g.textAlign = 'center';
  g.fillStyle = strong ? '#0a0f1c' : color;
  g.fillText(MARKS[top.type]!, x + Math.max(w, strong ? 9 : w) / 2, y + h / 2 + 1);
}
