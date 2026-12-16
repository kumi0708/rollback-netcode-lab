import { SPEEDS } from '../app/LabController';
import { scenarioById } from '../experiment/scenarios/scenarios';
import { isMessageKey } from '../i18n';
import { useLab } from './context';
import { Segmented, Toggle } from './controls';
import { Icon, type IconName } from './icons';

export function Transport() {
  const { lab, s, t } = useLab();
  if (s.mode === 'online') return null;
  const idle = !lab.experiment;
  const button = (icon: IconName, label: string, onClick: () => void, testId: string, disabled = false) => (
    <button type="button" className="icon-button" data-testid={testId} aria-label={label} title={label} disabled={idle || disabled} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
  return (
    <div className="transport" data-testid="transport">
      <div className="transport-buttons">
        {button('prev', t('transport.prevEvent'), () => lab.jumpToCorrection(-1), 'prev-event')}
        {button('stepBack', t('transport.stepBack'), () => lab.stepOnce(-1), 'step-back', s.clock === 0)}
        <button type="button" className="icon-button play" data-testid="play" disabled={idle} aria-label={t(s.paused ? 'transport.play' : 'transport.pause')} title={t(s.paused ? 'transport.play' : 'transport.pause')} onClick={() => lab.togglePause()}>
          <Icon name={s.paused ? 'play' : 'pause'} />
        </button>
        {button('step', t('transport.step'), () => lab.stepOnce(1), 'step', s.finished)}
        {button('next', t('transport.nextEvent'), () => lab.jumpToCorrection(1), 'next-event', !s.review)}
        {button('reset', t('transport.reset'), () => lab.restart(), 'reset')}
      </div>
      <Segmented label={t('transport.speed')} testId="speed" value={s.mode === 'scenario' && s.autoSlow ? null : s.speed} options={SPEEDS.map((v) => ({ value: v, label: `${v}×` }))} onChange={(v) => lab.setSpeed(v)} />
      {s.mode === 'scenario' && <Toggle label={t('transport.autoslow')} checked={s.autoSlow} onChange={(v) => lab.setAutoSlow(v)} />}
      <span className="clock">
        {t('transport.clock')} <b data-testid="clock">{s.clock}</b>
      </span>
      {s.review && (
        <span className="review">
          {t('transport.review')}
          <button type="button" className="text-button" data-testid="to-live" onClick={() => lab.seekLatest()}>
            {t('transport.live')}
          </button>
          {(s.mode === 'compare' || s.mode === 'battle') && (
            <button type="button" className="text-button" data-testid="take-over" onClick={() => lab.takeOver()}>
              {t('transport.takeover')}
            </button>
          )}
        </span>
      )}
      {s.mode === 'compare' && <Toggle label={t('battle.autopilot')} testId="autopilot" checked={s.autopilot} onChange={(v) => lab.setAutopilot(v)} />}
    </div>
  );
}

/** 自動実演の解説。段階は実行中のクロックから決まり、結果は検証した値だけを出す */
export function Caption() {
  const { lab, s, t } = useLab();
  if (s.mode === 'replay' && s.replay.file) {
    const { file, check } = s.replay;
    const sample = file.title.replace('sample:', 'sample.');
    const title = isMessageKey(sample) ? t(sample) : file.title;
    const ok = check ? check.hashOk && check.rollbacksOk : null;
    const text =
      ok === null
        ? t('replay.check.pending')
        : !ok
          ? t('replay.check.bad')
          : file.kind === 'network'
            ? t('replay.check.ok', { n: file.network!.rollbacks.length })
            : t('replay.check.canonicalOk');
    return (
      <div className="caption" data-testid="replay-caption">
        <p>
          <b>{title}</b>　{t(`replay.kind.${file.kind}`)}
        </p>
        <span className={`verdict ${ok === null ? '' : ok ? 'good' : 'bad'}`} data-testid="replay-verdict">
          {text}
        </span>
        <button type="button" className="button small" onClick={() => lab.setMode('replay')}>
          {t('replay.import')}
        </button>
      </div>
    );
  }
  if (s.mode !== 'scenario') return null;
  const scenario = scenarioById(s.scenario);
  const steps = new Set(scenario.highlights.map((h) => h.step)).size;
  const key = `scenario.${s.scenario}.step${Math.max(1, s.scenarioStep)}`;
  return (
    <div className="caption" data-testid="caption">
      <ol aria-hidden="true">
        {Array.from({ length: steps }, (_, i) => (
          <li key={i} className={i + 1 === Math.max(1, s.scenarioStep) ? 'on' : i + 1 < s.scenarioStep ? 'done' : ''} />
        ))}
      </ol>
      <p aria-live="polite">{isMessageKey(key) ? t(key) : ''}</p>
      <span className={`verdict ${s.scenarioResult === 'ok' ? 'good' : s.scenarioResult === 'failed' ? 'bad' : ''}`} data-testid="scenario-result" data-result={s.scenarioResult}>
        {t(s.scenarioResult === 'ok' ? 'scenario.verified' : s.scenarioResult === 'failed' ? 'scenario.failed' : 'scenario.running')}
      </span>
    </div>
  );
}
