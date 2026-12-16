import { useRef, useState } from 'react';
import type { IceConfig, LinkError } from '../network/webrtc/PeerLink';
import { MAX_REPLAY_BYTES, parseReplay, ReplayError, type ReplayErrorCode } from '../replay/replay';
import { useLab } from './context';
import { Slider } from './controls';

const ERRORS: Record<LinkError, 'online.timeout' | 'online.failed' | 'online.badCode' | 'online.version' | 'online.engineMismatch'> = {
  timeout: 'online.timeout',
  failed: 'online.failed',
  'bad-code': 'online.badCode',
  version: 'online.version',
  engine: 'online.engineMismatch',
};

function CodeOut({ label, code }: { label: string; code: string }) {
  const { t } = useLab();
  const [copied, setCopied] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // クリップボードが使えない環境では、選択状態にして手動コピーへ委ねる
      area.current?.select();
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="code-field">
      <label>
        {label}
        <textarea ref={area} readOnly rows={4} value={code} data-testid="code-out" onFocus={(e) => e.currentTarget.select()} />
      </label>
      <button type="button" className="button primary" onClick={() => void copy()}>
        {t(copied ? 'common.copied' : 'common.copy')}
      </button>
    </div>
  );
}

function CodeIn(props: { label: string; action: string; disabled?: boolean; onSubmit: (code: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <form
      className="code-field"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) props.onSubmit(value);
      }}
    >
      <label>
        {props.label}
        <textarea rows={4} value={value} data-testid="code-in" spellCheck={false} autoComplete="off" disabled={props.disabled} onChange={(e) => setValue(e.target.value)} />
      </label>
      <button type="submit" className="button primary" data-testid="code-submit" disabled={props.disabled || !value.trim()}>
        {props.action}
      </button>
    </form>
  );
}

export function OnlineLobby() {
  const { lab, s, t } = useLab();
  const o = s.online;
  const [ice, setIce] = useState<IceConfig>({ stun: 'stun:stun.l.google.com:19302', turn: '', turnUser: '', turnPass: '' });
  const [inputDelay, setInputDelay] = useState(1);
  const open = (role: 'host' | 'guest'): void =>
    lab.openLink(role, ice, { seed: crypto.getRandomValues(new Int32Array(1))[0]!, inputDelay, predictionWindow: 12 });
  const status = o.phase === 'gathering' ? 'online.gathering' : o.phase === 'handshake' ? 'online.handshake' : o.phase === 'connecting' || o.phase === 'answer-ready' ? 'online.waiting' : null;

  return (
    <div className="lobby" data-testid="online-lobby" data-phase={o.phase}>
      <h2>{t('online.title')}</h2>
      <p className="lead">{t('online.lead')}</p>

      {o.role === null && (
        <>
          <div className="choice">
            <button type="button" className="button primary big" data-testid="host" onClick={() => open('host')}>
              {t('online.host')}
            </button>
            <button type="button" className="button big" data-testid="join" onClick={() => open('guest')}>
              {t('online.join')}
            </button>
          </div>
          <details className="sub">
            <summary>{t('online.advanced')}</summary>
            <Slider label={t('online.inputDelay')} min={0} max={6} value={inputDelay} text={`${inputDelay} tick`} onChange={setInputDelay} />
            <label className="text-field">
              {t('online.stun')}
              <input type="text" data-testid="stun" value={ice.stun} onChange={(e) => setIce({ ...ice, stun: e.target.value })} />
            </label>
            <p className="hint">{t('online.stun.note')}</p>
            <label className="text-field">
              {t('online.turn')}
              <input type="text" placeholder="turn:example.com:3478" value={ice.turn} onChange={(e) => setIce({ ...ice, turn: e.target.value })} />
            </label>
            <label className="text-field">
              {t('online.turnUser')}
              <input type="text" autoComplete="off" value={ice.turnUser} onChange={(e) => setIce({ ...ice, turnUser: e.target.value })} />
            </label>
            <label className="text-field">
              {t('online.turnPass')}
              <input type="password" autoComplete="off" value={ice.turnPass} onChange={(e) => setIce({ ...ice, turnPass: e.target.value })} />
            </label>
            <p className="hint">{t('online.turn.note')}</p>
          </details>
          <p className="hint">{t('online.privacy')}</p>
        </>
      )}

      {o.role === 'host' && o.code && (
        <>
          <CodeOut label={t('online.step.offer')} code={o.code} />
          <CodeIn label={t('online.step.answer')} action={t('online.connect')} disabled={o.phase !== 'offer-ready'} onSubmit={(c) => lab.acceptAnswer(c)} />
        </>
      )}
      {o.role === 'guest' && (
        <>
          {!o.code && <CodeIn label={t('online.step.paste')} action={t('online.makeAnswer')} disabled={o.phase !== 'idle'} onSubmit={(c) => lab.acceptOffer(c)} />}
          {o.code && <CodeOut label={t('online.step.reply')} code={o.code} />}
        </>
      )}

      {status && !o.error && (
        <p className="lobby-status" role="status">
          {t(status)}
        </p>
      )}
      {o.error && (
        <p className="lobby-error" role="alert" data-testid="online-error">
          {t(ERRORS[o.error], { v: o.detail || '?' })}
        </p>
      )}
      {o.role !== null && (
        <button type="button" className="text-button" onClick={() => lab.leaveOnline()}>
          {t('online.back')}
        </button>
      )}
    </div>
  );
}

export const SAMPLES = ['hit-miss', 'loss-recovery', 'cpu-battle'] as const;

export function ReplayPicker() {
  const { lab, t } = useLab();
  const [error, setError] = useState<ReplayErrorCode | 'fetch' | null>(null);
  const [over, setOver] = useState(false);
  const load = (text: string): void => {
    try {
      lab.playReplay(parseReplay(text));
    } catch (e) {
      setError(e instanceof ReplayError ? e.code : 'corrupt');
    }
  };
  const openFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    if (file.size > MAX_REPLAY_BYTES) return setError('too-large');
    load(await file.text());
  };
  const sample = async (name: string): Promise<void> => {
    try {
      const res = await fetch(`./replays/${name}.json`);
      if (!res.ok) throw new Error(String(res.status));
      load(await res.text());
    } catch {
      setError('fetch');
    }
  };
  return (
    <div
      className={`lobby ${over ? 'is-over' : ''}`}
      data-testid="replay-picker"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void openFile(e.dataTransfer.files[0]);
      }}
    >
      <h2>{t('replay.title')}</h2>
      <p className="lead">{t('replay.lead')}</p>
      <label className="button primary big file-button">
        {t('replay.import')}
        <input type="file" accept="application/json,.json" data-testid="replay-file" onChange={(e) => void openFile(e.target.files?.[0])} />
      </label>
      <h3>{t('replay.sample')}</h3>
      <div className="choice">
        {SAMPLES.map((name) => (
          <button key={name} type="button" className="button" data-testid={`sample-${name}`} onClick={() => void sample(name)}>
            {t(`sample.${name}`)}
          </button>
        ))}
      </div>
      {error && (
        <p className="lobby-error" role="alert" data-testid="replay-error">
          {t(`replay.error.${error}`)}
        </p>
      )}
    </div>
  );
}
