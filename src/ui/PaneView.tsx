import { useEffect, useRef, useState } from 'react';
import type { HudFrame } from '../app/LabController';
import { H, P, playerAt } from '../game/state/layout';
import { Mode, Phase, TUNING } from '../game/simulation/constants';
import { ENGINE_LABEL, type NetMethod } from '../netcode/interfaces/types';
import { ArenaRenderer } from '../rendering/ArenaRenderer';
import { useLab } from './context';
import { Icon } from './icons';

const text = (el: HTMLElement | null, value: string): void => {
  if (el && el.textContent !== value) el.textContent = value;
};

/** 1方式ぶんのゲーム画面。HUDは毎フレーム DOM を直接更新し、React の再描画を起こさない。 */
export function PaneView({ method }: { method: NetMethod }) {
  const { lab, s, t } = useLab();
  const surface = useRef<HTMLDivElement>(null);
  const gl = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const hud = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const banner = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const hp = useRef([100, 100]);

  useEffect(() => {
    let renderer: ArenaRenderer;
    try {
      renderer = new ArenaRenderer(gl.current!, (cue, x) => {
        // 音は1画面ぶんだけ鳴らす。比較中は Rollback 側、拡大中はその画面
        const audible = lab.state.focus === 'both' ? 'rollback' : lab.state.focus;
        if (method === audible || lab.viewClient(audible) === null) lab.audio.play(cue, x);
      });
    } catch {
      setFailed(true);
      return;
    }
    const resize = (): void => {
      const box = surface.current!.getBoundingClientRect();
      if (box.width < 2) return;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      renderer.resize(box.width, box.height, ratio);
      overlay.current!.width = Math.round(box.width * ratio);
      overlay.current!.height = Math.round(box.height * ratio);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(surface.current!);
    resize();

    const root = hud.current!;
    const q = (name: string): HTMLElement | null => root.querySelector(`[data-hud="${name}"]`);
    const parts = [0, 1].map((i) => ({
      hp: q(`hp${i}`),
      bar: q(`bar${i}`),
      trail: q(`trail${i}`),
      dash: q(`dash${i}`),
      shield: q(`shield${i}`),
      score: q(`score${i}`),
    }));
    const timer = q('timer');
    const round = q('round');

    const onHud = (f: HudFrame): void => {
      const state = f.client.state;
      const translate = lab.t;
      for (const i of [0, 1] as const) {
        const p = playerAt(i);
        const value = state[p + P.hp]!;
        const part = parts[i]!;
        text(part.hp, String(value));
        if (value !== hp.current[i]) {
          // 体力が戻るのは訂正か復帰。訂正なら色を変えて「取り消された」ことを示す
          const restored = value > hp.current[i]! && value < 100 + 1 && state[p + P.alive] === 1 && f.client.rollbackEvents().at(-1)?.after.players[i].hp === value;
          if (restored) {
            part.bar!.classList.remove('restored');
            void part.bar!.offsetWidth;
            part.bar!.classList.add('restored');
          }
          hp.current[i] = value;
          part.bar!.style.setProperty('--hp', `${value}%`);
          part.trail!.style.setProperty('--hp', `${value}%`);
          part.bar!.classList.toggle('low', value <= 40);
        }
        part.dash!.style.setProperty('--ready', String(1 - state[p + P.dashCd]! / TUNING.dashCooldown));
        part.shield!.style.setProperty('--ready', String(1 - state[p + P.shieldCd]! / TUNING.shieldCooldown));
        text(part.score, String(state[H.score0 + i]));
      }
      const match = state[H.mode] === Mode.Match;
      text(timer, match ? String(Math.ceil(state[H.roundTicks]! / 60)) : `t${f.client.head}`);
      text(round, match ? translate('pane.round', { n: state[H.round]! }) : translate('pane.ko'));

      // 状態表示: 止まっているのか、予測しているのか、確定しているのか
      const predicted = f.client.head - 1 - f.client.confirmedThrough;
      const el = status.current;
      if (el) {
        const desync = f.client.stats.desyncTick;
        const kind = desync >= 0 ? 'desync' : f.stalled ? 'stall' : predicted > 0 ? 'predicted' : 'confirmed';
        if (el.dataset.kind !== kind) el.dataset.kind = kind;
        text(
          el,
          kind === 'desync'
            ? translate('pane.desync', { n: desync })
            : kind === 'stall'
              ? translate('pane.stall')
              : kind === 'predicted'
                ? translate('pane.predicting', { n: predicted })
                : translate('pane.confirmed'),
        );
      }
      surface.current!.classList.toggle('is-stalled', f.stalled);

      // 中央の告知
      const phase = state[H.phase];
      let message = '';
      if (match && phase === Phase.Countdown) {
        message = state[H.phaseTicks]! > 24 ? String(Math.ceil((state[H.phaseTicks]! - 24) / 22)) : translate('pane.fight');
      } else if (match && phase === Phase.RoundEnd) {
        const settled = f.client.stateBefore(f.client.confirmedThrough + 1)?.[H.phase] === Phase.RoundEnd;
        const winner = state[H.roundWinner]!;
        message = winner === 2 ? translate('pane.draw') : winner === f.client.localPlayer ? translate('pane.win') : translate('pane.lose');
        if (!settled) message += ` (${translate('pane.provisional')})`;
      }
      const b = banner.current!;
      if (b.textContent !== message) {
        b.textContent = message;
        b.classList.remove('pop');
        void b.offsetWidth;
        if (message) b.classList.add('pop');
      }
    };
    const off = lab.registerPane({ method, renderer, overlay: overlay.current!.getContext('2d')!, element: surface.current!, onHud });
    return () => {
      off();
      observer.disconnect();
      renderer.dispose();
    };
  }, [lab, method]);

  const engine = lab.viewClient(method)?.engine;
  const delay = method === 'delay' ? s.resolvedDelay : s.mode === 'online' ? (lab.match?.terms.inputDelay ?? 0) : s.settings.rollbackInputDelay;
  const solo = s.focus !== 'both';
  const canSplit = s.mode !== 'online' && (lab.experiment?.config.methods.length ?? 0) > 1;
  return (
    <section className={`pane pane-${method}`} data-testid={`pane-${method}`} aria-label={t(`method.${method}`)}>
      <header className="pane-head">
        <h2>{t(`method.${method}`)}</h2>
        <span className="pane-desc">{t(`method.${method}.desc`)}</span>
        <span className="engine" data-testid={`engine-${method}`}>
          {engine ? ENGINE_LABEL[engine] : ''}
        </span>
        {canSplit && (
          <button type="button" className="icon-button" aria-label={solo ? t('pane.unfocus') : t('pane.focus')} title={solo ? t('pane.unfocus') : t('pane.focus')} onClick={() => lab.patch({ focus: solo ? 'both' : method })}>
            <Icon name={solo ? 'split' : 'expand'} />
          </button>
        )}
      </header>
      <div className="hud" ref={hud}>
        {([0, 1] as const).map((i) => (
          <div key={i} className={`hud-side side-${i}`}>
            <div className="hud-bar" data-hud={`bar${i}`}>
              <i data-hud={`trail${i}`} className="trail" />
              <i className="fill" />
              <b>{i === 0 ? '▲ A' : '⬢ B'}</b>
              <span data-hud={`hp${i}`}>100</span>
            </div>
            <div className="hud-cool">
              <i data-hud={`dash${i}`} title={t('touch.dash')}>
                DASH
              </i>
              <i data-hud={`shield${i}`} title={t('touch.shield')}>
                SHIELD
              </i>
            </div>
          </div>
        ))}
        <div className="hud-center">
          <b data-hud="score0">0</b>
          <div>
            <span data-hud="timer">0</span>
            <small data-hud="round" />
          </div>
          <b data-hud="score1">0</b>
        </div>
      </div>
      <div className="surface" ref={surface} data-testid={`surface-${method}`}>
        {failed ? (
          <p className="surface-error">{t('error.webgl')}</p>
        ) : (
          <>
            <canvas ref={gl} aria-label={t(`method.${method}`)} />
            <canvas ref={overlay} className="overlay" aria-hidden="true" />
          </>
        )}
        <div className="banner" ref={banner} aria-live="polite" />
        <div className="pane-foot">
          <span className="status" ref={status} data-kind="confirmed" data-testid={`status-${method}`} />
          <span className="latency">
            {t('pane.inputWait')}
            <b className={delay === 0 ? 'fast' : 'slow'}>{delay === 0 ? t('pane.immediate') : `${delay} tick / ${Math.round((delay * 1000) / 60)}ms`}</b>
          </span>
        </div>
      </div>
    </section>
  );
}
