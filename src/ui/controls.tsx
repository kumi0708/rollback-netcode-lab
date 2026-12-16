import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useLab } from './context';
import { Icon } from './icons';

export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  text: string;
  disabled?: boolean;
  testId?: string;
  onChange: (v: number) => void;
}) {
  const id = useId();
  const ratio = ((props.value - props.min) / (props.max - props.min)) * 100;
  return (
    <div className="slider">
      <label htmlFor={id}>{props.label}</label>
      <output htmlFor={id}>{props.text}</output>
      <input
        id={id}
        data-testid={props.testId}
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={props.value}
        disabled={props.disabled}
        aria-valuetext={props.text}
        style={{ '--fill': `${ratio}%` } as React.CSSProperties}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </div>
  );
}

export function Toggle(props: { label: string; checked: boolean; disabled?: boolean; testId?: string; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" data-testid={props.testId} checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="toggle-box" aria-hidden="true" />
      <span>{props.label}</span>
    </label>
  );
}

export function Segmented<T extends string | number>(props: {
  label: string;
  value: T | null;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
  testId?: string;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={props.label} data-testid={props.testId}>
      {props.options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === props.value} disabled={props.disabled} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** デスクトップでは常に開き、狭い画面では折りたたむ */
export function Panel(props: { title: string; id: string; open?: boolean; aside?: ReactNode; children: ReactNode }) {
  return (
    <details className="panel" id={props.id} open={props.open ?? true}>
      <summary>
        <h2>{props.title}</h2>
        {props.aside}
        <Icon name="chevron" />
      </summary>
      <div className="panel-body">{props.children}</div>
    </details>
  );
}

export function Dialog(props: { title: string; onClose: () => void; children: ReactNode; testId?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t, lab } = useLab();
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    lab.human.release();
    lab.human.enabled = false;
    return () => {
      lab.human.enabled = true;
    };
  }, [lab]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      data-testid={props.testId}
      aria-label={props.title}
      onClose={props.onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2>{props.title}</h2>
          <button type="button" className="icon-button" aria-label={t('common.close')} onClick={() => ref.current?.close()}>
            <Icon name="close" />
          </button>
        </header>
        {props.children}
      </div>
    </dialog>
  );
}
