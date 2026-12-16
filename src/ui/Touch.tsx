import { useRef, useState, type PointerEvent } from 'react';
import { BTN_DASH, BTN_SHIELD } from '../game/simulation/constants';
import { useLab } from './context';

/** 触れた場所を中心にするスティック。値は -1..1 */
function Stick({ label, onChange }: { label: string; onChange: (v: { x: number; y: number } | null) => void }) {
  const knob = useRef<HTMLElement>(null);
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const set = (x: number, y: number): void => {
    knob.current!.style.transform = `translate(${x * 34}px, ${y * 34}px)`;
  };
  const move = (e: PointerEvent): void => {
    const o = origin.current;
    if (!o || o.id !== e.pointerId) return;
    let x = (e.clientX - o.x) / 44;
    let y = (e.clientY - o.y) / 44;
    const n = Math.hypot(x, y);
    if (n > 1) {
      x /= n;
      y /= n;
    }
    set(x, y);
    onChange({ x, y });
  };
  const end = (e: PointerEvent): void => {
    if (origin.current?.id !== e.pointerId) return;
    origin.current = null;
    set(0, 0);
    onChange(null);
  };
  return (
    <div
      className="stick"
      role="application"
      aria-label={label}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const box = e.currentTarget.getBoundingClientRect();
        origin.current = { id: e.pointerId, x: box.left + box.width / 2, y: box.top + box.height / 2 };
        move(e);
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <i ref={knob} />
      <span>{label}</span>
    </div>
  );
}

export function TouchControls() {
  const { lab, s, t } = useLab();
  const [, force] = useState(0);
  const playable = s.mode === 'compare' || s.mode === 'battle' || (s.mode === 'online' && lab.match !== null);
  if (!playable) return null;
  const take = (): void => {
    if (s.autopilot && s.mode !== 'online') lab.setAutopilot(false);
    lab.audio.unlock();
    force((n) => n + 1);
  };
  const button = (bit: number, label: string, className: string) => (
    <button
      type="button"
      className={`touch-button ${className}`}
      data-testid={`touch-${className}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        take();
        lab.human.setTouchButton(bit, true);
      }}
      onPointerUp={() => lab.human.setTouchButton(bit, false)}
      onPointerCancel={() => lab.human.setTouchButton(bit, false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {label}
    </button>
  );
  return (
    <div className="touch" data-testid="touch" onPointerDownCapture={take}>
      <Stick label={t('help.move')} onChange={(v) => lab.human.setTouchMove(v?.x ?? 0, v?.y ?? 0)} />
      <div className="touch-buttons">
        {button(BTN_DASH, t('touch.dash'), 'dash')}
        {button(BTN_SHIELD, t('touch.shield'), 'shield')}
      </div>
      <Stick label={`${t('help.aim')}・${t('touch.fire')}`} onChange={(v) => lab.human.setTouchAim(v)} />
    </div>
  );
}

