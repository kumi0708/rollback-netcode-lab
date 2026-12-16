import { useState } from 'react';
import { SCENARIOS } from '../experiment/scenarios/scenarios';
import { recommendedDelay } from '../network/simulator/SimNetwork';
import { LIMITS, PRESETS, presetOf, type PresetId } from '../network/simulator/conditions';
import type { OverlayFlags } from '../rendering/types';
import { useLab } from './context';
import { Panel, Segmented, Slider, Toggle } from './controls';
import { downloadReplay } from './files';


export function Sidebar() {
  const { s } = useLab();
  return (
    <aside className="sidebar" data-testid="sidebar">
      {s.mode === 'scenario' && <ScenarioPanel />}
      {s.mode === 'battle' && <BattlePanel />}
      {s.mode === 'online' && s.online.phase === 'connected' && <OnlineStatus />}
      <NetworkLab />
      <ViewPanel />
      <SavePanel />
    </aside>
  );
}

/** 狭い画面では、ゲームを優先して設定を閉じた状態から始める */
const startsOpen = (): boolean => window.matchMedia('(min-width: 1000px)').matches;

export function NetworkLab() {
  const { lab, s, t } = useLab();
  const c = s.settings.conditions;
  const online = s.mode === 'online';
  const locked = s.mode === 'scenario' || s.mode === 'replay' || (online && !s.online.inject);
  const preset = presetOf(c);
  const oneWay = Math.ceil((c.rtt / 2 + c.jitter) / (1000 / 60));
  const [seed, setSeed] = useState(String(lab.getNetSeed()));
  return (
    <Panel title={t('lab.title')} id="panel-lab" open={startsOpen()} aside={<span className="panel-value">{c.rtt}ms</span>}>
      {online && <Toggle label={t('online.inject')} testId="inject" checked={s.online.inject} onChange={(v) => lab.setInjection(v)} />}
      <Segmented<PresetId>
        label={t('lab.title')}
        testId="presets"
        value={preset === 'custom' ? null : preset}
        disabled={locked}
        options={(Object.keys(PRESETS) as PresetId[]).map((id) => ({ value: id, label: t(`preset.${id}`) }))}
        onChange={(id) => lab.updateConditions(PRESETS[id])}
      />
      <Slider testId="rtt" label={t('lab.rtt')} min={0} max={LIMITS.rtt[1]} step={10} value={c.rtt} text={`${c.rtt} ms`} disabled={locked} onChange={(rtt) => lab.updateConditions({ rtt })} />
      <Slider testId="jitter" label={t('lab.jitter')} min={0} max={LIMITS.jitter[1]} step={5} value={c.jitter} text={`${c.jitter} ms`} disabled={locked} onChange={(jitter) => lab.updateConditions({ jitter })} />
      <Slider testId="loss" label={t('lab.loss')} min={0} max={LIMITS.loss[1]} value={c.loss} text={`${c.loss} %`} disabled={locked} onChange={(loss) => lab.updateConditions({ loss })} />
      {!online && (
        <Slider
          testId="window"
          label={t('lab.window')}
          min={LIMITS.predictionWindow[0]}
          max={LIMITS.predictionWindow[1]}
          value={s.settings.predictionWindow}
          text={`${s.settings.predictionWindow} tick`}
          disabled={locked}
          onChange={(predictionWindow) => lab.updateSettings({ predictionWindow })}
        />
      )}
      {!online && oneWay > s.settings.predictionWindow && <p className="hint warn">{t('lab.windowHint')}</p>}
      {(s.mode === 'scenario' || s.mode === 'replay') && <p className="hint">{t('lab.locked')}</p>}
      {s.mode === 'compare' && <p className="hint">{t('lab.hint.same')}</p>}

      <details className="sub">
        <summary>{t('lab.advanced')}</summary>
        {!online && (
          <>
            <div className="field-row">
              <span>{t('lab.delayBuffer')}</span>
              <Toggle
                label={`${t('lab.auto')} (${recommendedDelay(c)})`}
                checked={s.settings.delayInputDelay === 'auto'}
                disabled={locked}
                onChange={(auto) => lab.updateSettings({ delayInputDelay: auto ? 'auto' : Math.min(s.resolvedDelay, 30) })}
              />
            </div>
            {s.settings.delayInputDelay !== 'auto' && (
              <Slider label={t('lab.delayBuffer')} min={0} max={30} value={s.settings.delayInputDelay} text={`${s.settings.delayInputDelay} tick`} disabled={locked} onChange={(v) => lab.updateSettings({ delayInputDelay: v })} />
            )}
            <Slider
              label={t('lab.rollbackDelay')}
              min={0}
              max={LIMITS.inputDelay[1]}
              value={s.settings.rollbackInputDelay}
              text={`${s.settings.rollbackInputDelay} tick`}
              disabled={locked}
              onChange={(rollbackInputDelay) => lab.updateSettings({ rollbackInputDelay })}
            />
            <p className="hint">{t('lab.rollbackDelay.note')}</p>
          </>
        )}
        <Slider label={t('lab.duplicate')} min={0} max={LIMITS.duplicate[1]} value={c.duplicate} text={`${c.duplicate} %`} disabled={locked} onChange={(duplicate) => lab.updateConditions({ duplicate })} />
        <Toggle label={t('lab.burst')} checked={c.burst} disabled={locked} onChange={(burst) => lab.updateConditions({ burst })} />
        {c.burst && (
          <>
            <Slider label={t('lab.burstEvery')} min={LIMITS.burstEvery[0]} max={LIMITS.burstEvery[1]} step={10} value={c.burstEvery} text={`${c.burstEvery} tick`} disabled={locked} onChange={(burstEvery) => lab.updateConditions({ burstEvery })} />
            <Slider label={t('lab.burstLength')} min={LIMITS.burstLength[0]} max={LIMITS.burstLength[1]} value={c.burstLength} text={`${c.burstLength} tick`} disabled={locked} onChange={(burstLength) => lab.updateConditions({ burstLength })} />
          </>
        )}
        {(s.mode === 'compare' || s.mode === 'battle') && (
          <form
            className="field-row"
            onSubmit={(e) => {
              e.preventDefault();
              lab.setNetSeed(Number(seed) || 0);
            }}
          >
            <label htmlFor="net-seed">{t('lab.seed')}</label>
            <input id="net-seed" type="text" inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value.replace(/[^0-9]/g, '').slice(0, 9))} />
            <button type="submit" className="button small">
              {t('transport.reset')}
            </button>
          </form>
        )}
      </details>
      {s.mode === 'compare' && (
        <button type="button" className="button wide" data-testid="lab-restart" onClick={() => lab.restart()}>
          {t('lab.restart')}
        </button>
      )}
    </Panel>
  );
}

const FLAGS: { key: keyof OverlayFlags; label: 'view.labels' | 'view.ghosts' | 'view.confirmed' | 'view.reference' | 'view.hitboxes' | 'view.smoothing' }[] = [
  { key: 'ghosts', label: 'view.ghosts' },
  { key: 'confirmed', label: 'view.confirmed' },
  { key: 'reference', label: 'view.reference' },
  { key: 'hitboxes', label: 'view.hitboxes' },
  { key: 'labels', label: 'view.labels' },
  { key: 'smoothing', label: 'view.smoothing' },
];

function ViewPanel() {
  const { lab, s, t } = useLab();
  const overlay = s.prefs.overlay;
  return (
    <Panel title={t('view.title')} id="panel-view" open={startsOpen()}>
      {FLAGS.map(({ key, label }) => (
        <Toggle
          key={key}
          label={t(label)}
          testId={`view-${key}`}
          checked={overlay[key]}
          disabled={(key === 'confirmed' && !overlay.ghosts) || (key === 'reference' && s.mode === 'online')}
          onChange={(v) => lab.updatePrefs({ overlay: { ...overlay, [key]: v } })}
        />
      ))}
      <Toggle label={t('settings.camera')} checked={s.prefs.followCamera} onChange={(followCamera) => lab.updatePrefs({ followCamera })} />
    </Panel>
  );
}

function ScenarioPanel() {
  const { lab, s, t } = useLab();
  return (
    <Panel title={t('scenario.title')} id="panel-scenario">
      <ol className="scenario-list">
        {SCENARIOS.map((x) => (
          <li key={x.id}>
            <button type="button" data-testid={`scenario-${x.id}`} aria-pressed={x.id === s.scenario} onClick={() => lab.setScenario(x.id)}>
              <b>{t(`scenario.${x.id}.name`)}</b>
              <span>{t(`scenario.${x.id}.desc`)}</span>
            </button>
          </li>
        ))}
      </ol>
      <Toggle label={t('scenario.autoplay')} checked={s.scenarioLoop} onChange={(scenarioLoop) => lab.patch({ scenarioLoop })} />
    </Panel>
  );
}

function BattlePanel() {
  const { lab, s, t } = useLab();
  const change = (next: Parameters<typeof lab.patch>[0]): void => {
    lab.patch(next);
    lab.restart();
  };
  return (
    <Panel title={t('sidebar.battle')} id="panel-battle">
      <p className="field-label">{t('battle.difficulty')}</p>
      <Segmented
        label={t('battle.difficulty')}
        testId="difficulty"
        value={s.difficulty}
        options={(['easy', 'normal', 'hard'] as const).map((d) => ({ value: d, label: t(`battle.${d}`) }))}
        onChange={(difficulty) => change({ difficulty })}
      />
      <p className="field-label">{t('lab.method')}</p>
      <Segmented
        label={t('lab.method')}
        testId="battle-method"
        value={s.battleMethod}
        options={(['rollback', 'delay'] as const).map((m) => ({ value: m, label: t(`method.${m}.short`) }))}
        onChange={(battleMethod) => change({ battleMethod, focus: battleMethod })}
      />
      <Toggle label={t('battle.practice')} checked={s.battlePractice} onChange={(battlePractice) => change({ battlePractice })} />
      {!s.battlePractice && <p className="hint">{t('battle.rule')}</p>}
      <button type="button" className="button wide" onClick={() => lab.restart({ newSeed: true })}>
        {t('transport.reset')}
      </button>
    </Panel>
  );
}

function OnlineStatus() {
  const { lab, s, t } = useLab();
  return (
    <Panel title={t('online.title')} id="panel-online">
      <p className="online-role" data-role={s.online.role}>
        {t(s.online.role === 'guest' ? 'online.role.guest' : 'online.role.host')}
      </p>
      <dl className="plain">
        <dt>{t('online.realRtt')}</dt>
        <dd data-testid="real-rtt">{lab.realRtt === null ? '—' : `${lab.realRtt.toFixed(1)} ms`}</dd>
        {s.online.inject && (
          <>
            <dt>{t('online.injected')}</dt>
            <dd>{s.settings.conditions.rtt / 2} ms</dd>
          </>
        )}
      </dl>
      <button type="button" className="button wide" onClick={() => lab.leaveOnline()}>
        {t('online.leave')}
      </button>
    </Panel>
  );
}

function SavePanel() {
  const { lab, s, t } = useLab();
  const [saved, setSaved] = useState('');
  const save = (kind: 'network' | 'canonical'): void => {
    const file = lab.exportReplay(kind);
    if (file) setSaved(downloadReplay(file));
  };
  const none = s.clock === 0;
  return (
    <Panel title={t('replay.title')} id="panel-save" open={false}>
      {none && <p className="hint">{t('replay.saveNone')}</p>}
      {s.mode !== 'online' && (
        <button type="button" className="button wide" data-testid="save-network" disabled={none} onClick={() => save('network')}>
          {t('replay.save')}
        </button>
      )}
      <button type="button" className="button wide" data-testid="save-canonical" disabled={none} onClick={() => save('canonical')}>
        {t('replay.saveCanonical')}
      </button>
      {saved && (
        <p className="hint" role="status">
          {t('replay.saved', { name: saved })}
        </p>
      )}
    </Panel>
  );
}
