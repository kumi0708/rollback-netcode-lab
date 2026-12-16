import { useLab } from './context';
import { Dialog, Segmented, Slider } from './controls';
import { defaultPreferences } from '../app/settings';
import { ENGINE_LABEL } from '../netcode/interfaces/types';

export function StartScreen({ onStart }: { onStart: (choice: 'tour' | 'compare' | 'battle') => void }) {
  const { s, t } = useLab();
  return (
    <div className="start" data-testid="start">
      <div className="start-inner">
        <p className="logo-big" aria-label="ROLLBACK ARENA">
          <span>ROLLBACK</span>
          <span>ARENA</span>
        </p>
        <h1>{t('start.title')}</h1>
        <p>{t('start.lead')}</p>
        <div className="start-actions">
          <button type="button" className="button primary big" data-testid="start-tour" disabled={!s.ready} onClick={() => onStart('tour')}>
            {s.ready ? t('start.tour') : t('common.loading')}
          </button>
          <button type="button" className="button big" data-testid="start-compare" disabled={!s.ready} onClick={() => onStart('compare')}>
            {t('start.compare')}
          </button>
          <button type="button" className="button big" data-testid="start-battle" disabled={!s.ready} onClick={() => onStart('battle')}>
            {t('start.battle')}
          </button>
        </div>
        <p className="start-note">{t('start.note')}</p>
      </div>
    </div>
  );
}

export function Tour() {
  const { lab, s, t } = useLab();
  if (s.tour === 0) return null;
  const last = s.tour === 5;
  const key = last ? 'tour.done' : (`tour.${s.tour}` as 'tour.1');
  return (
    <div className="tour" role="region" aria-live="polite" data-testid="tour">
      <span className="tour-count">{s.tour}/5</span>
      <p>{t(key)}</p>
      {!last && (
        <button type="button" className="text-button" onClick={() => lab.setTour(0)}>
          {t('tour.skip')}
        </button>
      )}
      <button type="button" className="button primary" data-testid="tour-next" onClick={() => lab.setTour(last ? 0 : s.tour + 1)}>
        {t(last ? 'tour.finish' : 'tour.next')}
      </button>
    </div>
  );
}

export function MatchResult() {
  const { lab, s, t } = useLab();
  if (s.battleResult === null) return null;
  const me = lab.match?.localPlayer ?? 0;
  const kind = s.battleResult === 2 ? 'draw' : s.battleResult === me ? 'win' : 'lose';
  const stats = lab.viewClient('rollback')?.stats;
  const online = lab.match !== null;
  return (
    <div className="result" data-kind={kind} data-testid="result">
      <h2>{t(`battle.result.${kind}`)}</h2>
      {stats && <p>{t('battle.result.note', { n: stats.rollbackCount, m: stats.maxRollback })}</p>}
      {online ? (
        s.online.phase === 'connected' ? (
          <button type="button" className="button primary big" data-testid="rematch" disabled={s.online.waitingRematch} onClick={() => lab.requestRematch()}>
            {t(s.online.waitingRematch ? 'online.rematchWait' : 'online.rematch')}
          </button>
        ) : null
      ) : (
        <button type="button" className="button primary big" data-testid="rematch" onClick={() => lab.restart({ newSeed: true })}>
          {t('battle.rematch')}
        </button>
      )}
    </div>
  );
}

export function ConnectionLost() {
  const { lab, s, t } = useLab();
  if (!lab.match || s.online.phase !== 'closed') return null;
  return (
    <div className="lost" role="alert" data-testid="connection-lost">
      <p>{t('online.closed')}</p>
      <button type="button" className="button primary" onClick={() => lab.leaveOnline()}>
        {t('online.again')}
      </button>
    </div>
  );
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { lab, s, t } = useLab();
  const p = s.prefs;
  const percent = (v: number): string => `${Math.round(v * 100)} %`;
  return (
    <Dialog title={t('common.settings')} onClose={onClose} testId="settings">
      <h3>{t('settings.audio')}</h3>
      <Slider label={t('settings.volume')} min={0} max={1} step={0.05} value={p.volume} text={percent(p.volume)} onChange={(volume) => lab.updatePrefs({ volume })} />
      <Slider label={t('settings.music')} min={0} max={1} step={0.05} value={p.music} text={percent(p.music)} onChange={(music) => lab.updatePrefs({ music })} />
      <h3>{t('settings.visual')}</h3>
      {(['glow', 'shake', 'flash'] as const).map((k) => (
        <Slider key={k} label={t(`settings.${k}`)} min={0} max={1} step={0.05} value={p.visual[k]} text={percent(p.visual[k])} onChange={(v) => lab.updatePrefs({ visual: { ...p.visual, [k]: v } })} />
      ))}
      <h3>{t('settings.engine')}</h3>
      <Segmented
        label={t('settings.engine')}
        testId="engine-choice"
        value={lab.engineKind === 'gekkonet-wasm' ? 'wasm' : 'ts'}
        disabled={s.wasmFailed || s.mode === 'online'}
        options={[
          { value: 'wasm', label: ENGINE_LABEL['gekkonet-wasm'] },
          { value: 'ts', label: ENGINE_LABEL['ts-fallback'] },
        ]}
        onChange={(v) => lab.updatePrefs({ forceFallback: v === 'ts' })}
      />
      <p className="hint">{t(s.wasmFailed ? 'settings.engine.unavailable' : 'settings.engine.note')}</p>
      <button type="button" className="button" onClick={() => lab.updatePrefs({ ...defaultPreferences(), lang: p.lang })}>
        {t('settings.reset')}
      </button>
    </Dialog>
  );
}

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLab();
  const keys: [string, string][] = [
    ['WASD / ↑←↓→', t('help.move')],
    [t('help.mouse'), t('help.aim')],
    [t('help.left'), t('help.fire')],
    ['Space', t('help.dash')],
    [t('help.right'), t('help.shield')],
    ['Esc', t('help.pause')],
    [', / .', t('help.step')],
  ];
  return (
    <Dialog title={t('help.title')} onClose={onClose} testId="help">
      <h3>{t('help.controls')}</h3>
      <dl className="keys">
        {keys.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="hint">{t('help.pad')}</p>
      <h3>{t('help.how')}</h3>
      <ol className="how">
        <li>{t('help.how.1')}</li>
        <li>{t('help.how.2')}</li>
        <li>{t('help.how.3')}</li>
      </ol>
      <p>{t('help.how.delay')}</p>
      <h3>{t('help.legend')}</h3>
      <ul className="legend">
        {(['confirmed', 'predicted', 'corrected', 'resim', 'missing', 'stall'] as const).map((k) => (
          <li key={k} data-k={k}>
            {t(`timeline.${k}`)}
          </li>
        ))}
      </ul>
      <p className="hint">{t('help.marks')}</p>
      <p className="hint">
        <a href="./THIRD_PARTY_NOTICES.txt">{t('help.licenses')}</a>
      </p>
    </Dialog>
  );
}
