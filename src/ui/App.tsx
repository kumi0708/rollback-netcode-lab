import { useEffect, useState } from 'react';
import type { AppMode } from '../app/LabController';
import { BUILD_ID } from '../app/build';
import { useLab } from './context';
import { Icon } from './icons';
import { Info } from './Info';
import { OnlineLobby, ReplayPicker } from './Lobby';
import { ConnectionLost, HelpDialog, MatchResult, SettingsDialog, StartScreen, Tour } from './Overlays';
import { PaneView } from './PaneView';
import { Sidebar } from './Sidebar';
import { Timeline } from './Timeline';
import { TouchControls } from './Touch';
import { Caption, Transport } from './Transport';

const MODES: AppMode[] = ['compare', 'scenario', 'battle', 'online', 'replay'];

export function App() {
  const { lab, s, t } = useLab();
  const [started, setStarted] = useState(false);
  const [dialog, setDialog] = useState<'settings' | 'help' | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || !started) return;
      if (target.matches('textarea, select, input:not([type=range]):not([type=checkbox])')) return;
      if (e.code === 'Escape') lab.togglePause();
      else if (lab.state.paused && e.code === 'Comma') lab.stepOnce(-1);
      else if (lab.state.paused && e.code === 'Period') lab.stepOnce(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lab, started]);

  const begin = (choice: 'tour' | 'compare' | 'battle'): void => {
    setStarted(true);
    lab.audio.unlock();
    if (choice === 'tour') lab.setTour(1);
    else if (choice === 'battle') lab.setMode('battle');
    else {
      lab.setAutopilot(false);
      lab.restart();
    }
  };

  const lobby = (s.mode === 'online' && !lab.match) || (s.mode === 'replay' && !s.replay.file);
  const panes = (['delay', 'rollback'] as const).filter((m) => lab.viewClient(m) && (s.focus === 'both' || s.focus === m));
  return (
    <div className={`app mode-${s.mode} ${started ? '' : 'is-intro'}`} data-panes={lobby ? 0 : panes.length}>
      <header className="top">
        <a className="logo" href="./" aria-label="ROLLBACK ARENA">
          ROLLBACK <b>ARENA</b>
        </a>
        <nav aria-label={t('nav.label')}>
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              data-testid={`mode-${m}`}
              aria-current={s.mode === m ? 'page' : undefined}
              onClick={() => {
                setStarted(true);
                lab.audio.unlock();
                lab.setMode(m);
              }}
            >
              {t(`nav.${m}`)}
            </button>
          ))}
        </nav>
        <div className="top-tools">
          <button type="button" className="lang" data-testid="lang" aria-label={t('settings.lang')} onClick={() => lab.updatePrefs({ lang: s.prefs.lang === 'ja' ? 'en' : 'ja' })}>
            <span className={s.prefs.lang === 'ja' ? 'on' : ''}>JP</span>
            <span className={s.prefs.lang === 'en' ? 'on' : ''}>EN</span>
          </button>
          <button type="button" className="icon-button" aria-pressed={s.prefs.muted} aria-label={t(s.prefs.muted ? 'settings.unmute' : 'settings.mute')} title={t(s.prefs.muted ? 'settings.unmute' : 'settings.mute')} onClick={() => lab.updatePrefs({ muted: !s.prefs.muted })}>
            <Icon name={s.prefs.muted ? 'mute' : 'sound'} />
          </button>
          <button type="button" className="icon-button" data-testid="open-settings" aria-label={t('common.settings')} title={t('common.settings')} onClick={() => setDialog('settings')}>
            <Icon name="gear" />
          </button>
          <button type="button" className="icon-button" data-testid="open-help" aria-label={t('common.help')} title={t('common.help')} onClick={() => setDialog('help')}>
            <Icon name="help" />
          </button>
        </div>
      </header>

      <main className="work">
        <div className="stage">
          {lobby ? (
            s.mode === 'online' ? (
              <OnlineLobby />
            ) : (
              <ReplayPicker />
            )
          ) : (
            <div className="panes">
              {panes.map((m) => (
                <PaneView key={m} method={m} />
              ))}
              {!s.ready && <p className="loading">{t('common.loading')}</p>}
              {started && <MatchResult />}
              <ConnectionLost />
            </div>
          )}
          {started && <Tour />}
          {!lobby && <Caption />}
          {!lobby && <TouchControls />}
          {!lobby && <Transport />}
        </div>
        {!lobby && (
          <div className="analysis">
            <Timeline />
            <Info />
          </div>
        )}
        {!lobby && <Sidebar />}
      </main>
      <footer className="foot">
        <span>build {BUILD_ID}</span>
      </footer>

      {!started && <StartScreen onStart={begin} />}
      {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} />}
      {dialog === 'help' && <HelpDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
