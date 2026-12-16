import { AudioEngine } from '../audio/AudioEngine';
import { BotSource, type Difficulty } from '../experiment/bot';
import { DEFAULT_SETTINGS, Experiment, type LabSettings, type Sources } from '../experiment/Experiment';
import { OnlineMatch } from '../experiment/OnlineMatch';
import { scenarioById, scenarioConfig, type Highlight, type ScenarioId } from '../experiment/scenarios/scenarios';
import { ScriptSource, type InputSource } from '../experiment/sources';
import type { PackedInput } from '../game/input/input';
import { FP, Mode, Phase, TICK_MS, TUNING } from '../game/simulation/constants';
import { H, P, playerAt, type GameState } from '../game/state/layout';
import { translator, type Translate } from '../i18n';
import { loadGekkoModule } from '../netcode/gekkonet/module';
import type { ClientOutput, EngineKind, NetClient, NetMethod } from '../netcode/interfaces/types';
import { PRESETS, type NetConditions } from '../network/simulator/conditions';
import type { NetworkTotals } from '../network/simulator/SimNetwork';
import { PeerLink, type IceConfig, type LinkError, type LinkPhase, type MatchTerms } from '../network/webrtc/PeerLink';
import { ArenaRenderer } from '../rendering/ArenaRenderer';
import { drawOverlay } from '../rendering/overlay';
import type { Camera } from '../rendering/types';
import { exportCanonicalReplay, exportNetworkReplay, experimentFromReplay, verifyReplay, type ReplayCheck, type ReplayFile } from '../replay/replay';
import { HumanInput } from './HumanInput';
import { loadPreferences, prefersReducedMotion, savePreferences, type Preferences } from './settings';

export type AppMode = 'compare' | 'scenario' | 'battle' | 'online' | 'replay';
export const SPEEDS = [0.1, 0.25, 0.5, 1, 2] as const;

export interface HudFrame {
  client: NetClient;
  /** 実験時計 − このクライアントが見せているtick */
  lag: number;
  stalled: boolean;
  confirmedKo: boolean;
}

export interface Pane {
  method: NetMethod;
  renderer: ArenaRenderer;
  overlay: CanvasRenderingContext2D;
  element: HTMLElement;
  onHud: (frame: HudFrame) => void;
}

/** React へ渡す低頻度(約10Hz)の状態。毎フレームの描画には使わない。 */
export interface UiState {
  ready: boolean;
  wasmFailed: boolean;
  mode: AppMode;
  paused: boolean;
  speed: number;
  autoSlow: boolean;
  clock: number;
  recordedClock: number;
  review: boolean;
  finished: boolean;
  settings: LabSettings;
  resolvedDelay: number;
  focus: NetMethod | 'both';
  scenario: ScenarioId;
  scenarioLoop: boolean;
  scenarioStep: number;
  scenarioResult: 'running' | 'ok' | 'failed';
  difficulty: Difficulty;
  battleMethod: NetMethod;
  battlePractice: boolean;
  battleResult: number | null;
  autopilot: boolean;
  selectedTick: number | null;
  selectedRollback: number | null;
  tour: number;
  online: { role: 'host' | 'guest' | null; phase: LinkPhase; code: string; error: LinkError | null; detail: string; inject: boolean; waitingRematch: boolean };
  replay: { file: ReplayFile | null; check: ReplayCheck | null };
  prefs: Preferences;
  /** 計測パネルの再描画用カウンタ */
  version: number;
}

const emptyOutput = (): ClientOutput => ({ fresh: [], added: [], removed: [], rollbacks: [], confirmed: [] });
const mergeOutput = (a: ClientOutput, b: ClientOutput): void => {
  a.fresh.push(...b.fresh);
  a.added.push(...b.added);
  a.removed.push(...b.removed);
  a.rollbacks.push(...b.rollbacks);
  a.confirmed.push(...b.confirmed);
};

const BASE_SEED = 20261;
const NET_SEED = 4242;

export class LabController {
  readonly human = new HumanInput();
  readonly audio = new AudioEngine();
  experiment: Experiment | null = null;
  match: OnlineMatch | null = null;
  private link: PeerLink | null = null;
  private module: WebAssembly.Module | null = null;
  private panes = new Map<NetMethod, Pane>();
  private outputs = new Map<NetMethod, ClientOutput>();
  private listeners = new Set<() => void>();
  private frameListeners = new Set<() => void>();
  private raf = 0;
  private lastFrame = 0;
  private lastPublish = 0;
  private accumulator = 0;
  private camera: Camera = { x: TUNING.arenaWidth / 2, y: TUNING.arenaHeight / 2, zoom: 1 };
  private restartAt = 0;
  private netSeed = NET_SEED;
  private matchSeed = BASE_SEED;
  private hiddenTimer: Worker | null = null;
  private lastAimPane: NetMethod = 'rollback';
  /** 捕捉時刻 (performance.now)。入力→描画の実時間計測に使う */
  private readonly captureTimes = new Map<number, number>();
  private readonly renderedHead = new Map<NetMethod, number>();
  readonly renderLatency = new Map<NetMethod, { sum: number; count: number; last: number }>();
  fps = 0;
  frameMs = 0;
  state: UiState;
  t: Translate;

  constructor() {
    const prefs = loadPreferences();
    this.t = translator(prefs.lang);
    this.state = {
      ready: false,
      wasmFailed: false,
      mode: 'compare',
      paused: false,
      speed: 1,
      autoSlow: true,
      clock: 0,
      recordedClock: 0,
      review: false,
      finished: false,
      settings: DEFAULT_SETTINGS,
      resolvedDelay: 0,
      focus: 'both',
      scenario: 'hit-miss',
      scenarioLoop: true,
      scenarioStep: 0,
      scenarioResult: 'running',
      difficulty: 'normal',
      battleMethod: 'rollback',
      battlePractice: false,
      battleResult: null,
      autopilot: true,
      selectedTick: null,
      selectedRollback: null,
      tour: 0,
      online: { role: null, phase: 'idle', code: '', error: null, detail: '', inject: false, waitingRematch: false },
      replay: { file: null, check: null },
      prefs,
      version: 0,
    };
    this.audio.configure(prefs.volume, prefs.music, prefs.muted);
    this.human.resolveAim = (x, y) => this.resolveAim(x, y);
    loadGekkoModule()
      .then((m) => {
        this.module = m;
        this.boot(false);
      })
      .catch(() => this.boot(true));
    this.raf = requestAnimationFrame(this.frame);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private boot(wasmFailed: boolean): void {
    this.patch({ ready: true, wasmFailed });
    this.restart();
  }

  // --- 購読 -------------------------------------------------------------

  subscribe = (f: () => void): (() => void) => {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  };
  getState = (): UiState => this.state;
  /** 毎フレーム呼ばれる (タイムラインなど Canvas 描画用) */
  onFrame(f: () => void): () => void {
    this.frameListeners.add(f);
    return () => this.frameListeners.delete(f);
  }
  patch(next: Partial<UiState>): void {
    this.state = { ...this.state, ...next };
    for (const f of this.listeners) f();
  }

  // --- 実験の組み立て -----------------------------------------------------

  get engineModule(): WebAssembly.Module | null {
    return this.state.prefs.forceFallback ? null : this.module;
  }
  get engineKind(): EngineKind {
    return this.engineModule ? 'gekkonet-wasm' : 'ts-fallback';
  }

  private liveSources(): Sources {
    const s = this.state;
    const seed = this.matchSeed;
    const bot = new BotSource(0, 'normal', seed + 11);
    const human: InputSource = {
      sample: (tick: number, state: GameState): PackedInput => {
        this.captureTimes.set(tick, performance.now());
        if (this.captureTimes.size > 400) this.captureTimes.delete(this.captureTimes.keys().next().value!);
        const fromBot = bot.sample(tick, state);
        return this.state.autopilot ? fromBot : this.human.sample();
      },
    };
    return { a: human, b: new BotSource(1, s.mode === 'battle' ? s.difficulty : 'normal', seed + 77) };
  }

  /** 現在のモードを最初から始める */
  restart(options: { newSeed?: boolean } = {}): void {
    if (!this.state.ready) return;
    if (options.newSeed) this.matchSeed = (this.matchSeed * 1103515245 + 12345) | 0;
    const s = this.state;
    const common = { seed: this.matchSeed, netSeed: this.netSeed, settings: s.settings };
    switch (s.mode) {
      case 'compare':
        this.install(new Experiment({ ...common, mode: Mode.Practice, methods: ['delay', 'rollback'] }, this.liveSources(), this.engineModule));
        break;
      case 'battle':
        this.install(
          new Experiment(
            { ...common, mode: s.battlePractice ? Mode.Practice : Mode.Match, methods: [s.battleMethod] },
            this.liveSources(),
            this.engineModule,
          ),
        );
        break;
      case 'scenario': {
        const scenario = scenarioById(s.scenario);
        this.install(new Experiment(scenarioConfig(scenario), { a: new ScriptSource(scenario.a), b: new ScriptSource(scenario.b) }, this.engineModule));
        break;
      }
      case 'replay':
        if (s.replay.file) this.install(experimentFromReplay(s.replay.file, this.engineModule));
        break;
      case 'online':
        break;
    }
  }

  private install(e: Experiment | null): void {
    this.experiment?.dispose();
    this.experiment = e;
    this.accumulator = 0;
    this.restartAt = 0;
    this.outputs.clear();
    this.captureTimes.clear();
    this.renderedHead.clear();
    this.renderLatency.clear();
    for (const p of this.panes.values()) p.renderer.reset();
    this.patch({
      clock: 0,
      recordedClock: 0,
      review: false,
      finished: false,
      paused: false,
      battleResult: null,
      scenarioResult: 'running',
      scenarioStep: 0,
      selectedTick: null,
      selectedRollback: null,
      ...(e ? { settings: e.settings, resolvedDelay: e.resolvedDelay() } : {}),
      replay: { file: this.state.replay.file, check: null },
    });
  }

  setMode(mode: AppMode): void {
    if (mode === this.state.mode && mode !== 'replay') return;
    const leavingFixed = this.state.mode === 'scenario' || this.state.mode === 'replay';
    if (this.state.mode === 'online') this.leaveOnline();
    this.human.release();
    this.patch({
      mode,
      speed: 1,
      autoSlow: true,
      tour: 0,
      focus: mode === 'compare' || mode === 'scenario' ? 'both' : mode === 'battle' ? this.state.battleMethod : 'rollback',
      ...(leavingFixed ? { settings: DEFAULT_SETTINGS } : {}),
      ...(mode === 'battle' ? { autopilot: false, settings: { ...DEFAULT_SETTINGS, conditions: PRESETS.normal } } : {}),
      ...(mode === 'online' || mode === 'replay' ? { replay: { file: null, check: null } } : {}),
    });
    if (mode === 'online' || mode === 'replay') this.install(null);
    else this.restart();
  }

  setScenario(id: ScenarioId): void {
    this.patch({ mode: 'scenario', scenario: id, autoSlow: true, speed: 1, focus: this.state.mode === 'scenario' ? this.state.focus : 'both' });
    this.restart();
  }

  get scenarioHighlight(): Highlight | null {
    if (this.state.mode !== 'scenario' || !this.experiment) return null;
    const clock = this.experiment.clock;
    return scenarioById(this.state.scenario).highlights.find((h) => clock >= h.from && clock < h.to) ?? null;
  }

  /** 30秒ツアー。条件変更はすべて通常の設定経路を通し、専用の見せかけは使わない */
  setTour(step: number): void {
    const calm: NetConditions = { ...PRESETS.ideal };
    if (step === 1 || step === 2 || step === 3 || step === 5) {
      const fromOther = this.state.mode !== 'compare';
      if (fromOther) this.setMode('compare');
      const rtt = step === 1 ? 0 : step === 5 ? 150 : 300;
      const settings = { ...DEFAULT_SETTINGS, conditions: { ...calm, rtt } };
      if (step === 1) {
        this.patch({ settings, autopilot: false, focus: 'both', speed: 1 });
        this.restart();
      } else this.updateSettings(settings);
      if (this.state.paused) this.patch({ paused: false });
    } else if (step === 4) {
      this.setScenario('hit-miss');
      this.patch({ focus: 'both' });
    }
    this.patch({ tour: step });
  }

  // --- 設定 -------------------------------------------------------------

  updateSettings(next: Partial<LabSettings>): void {
    const settings = { ...this.state.settings, ...next };
    if (this.state.mode === 'replay' || this.state.mode === 'scenario') return;
    const restart = next.rollbackInputDelay !== undefined && next.rollbackInputDelay !== this.state.settings.rollbackInputDelay;
    this.patch({ settings });
    if (restart) this.restart();
    else if (this.experiment) {
      this.experiment.changeSettings(settings);
      this.patch({ resolvedDelay: this.experiment.resolvedDelay() });
    }
  }
  updateConditions(next: Partial<NetConditions>): void {
    this.updateSettings({ conditions: { ...this.state.settings.conditions, ...next } });
  }
  setNetSeed(seed: number): void {
    this.netSeed = seed | 0;
    this.restart();
  }
  getNetSeed(): number {
    return this.netSeed;
  }

  updatePrefs(next: Partial<Preferences>): void {
    const prefs = { ...this.state.prefs, ...next };
    const engineChanged = prefs.forceFallback !== this.state.prefs.forceFallback;
    this.t = translator(prefs.lang);
    document.documentElement.lang = prefs.lang;
    this.audio.configure(prefs.volume, prefs.music, prefs.muted);
    savePreferences(prefs);
    this.patch({ prefs });
    if (engineChanged && this.state.mode !== 'online') this.restart();
  }

  setAutopilot(on: boolean): void {
    this.human.release();
    this.patch({ autopilot: on });
  }

  // --- 再生制御 -----------------------------------------------------------

  togglePause(): void {
    if (this.state.mode === 'online') return;
    const paused = !this.state.paused;
    if (!paused && this.state.finished && !this.state.review) return this.restart();
    this.patch({ paused });
  }
  setSpeed(speed: number): void {
    this.patch({ speed, autoSlow: false });
  }
  setAutoSlow(on: boolean): void {
    this.patch({ autoSlow: on, ...(on ? { speed: 1 } : {}) });
  }

  stepOnce(direction: 1 | -1): void {
    if (!this.experiment) return;
    if (direction < 0) this.seek(this.experiment.clock - 1);
    else {
      this.patch({ paused: true });
      this.advance();
      this.accumulator = 0;
      this.afterAdvance(performance.now());
      this.publish();
    }
  }

  /** 記録から任意の時点を作り直す。以後は最新に追いつくまで記録された入力を使う。 */
  seek(clock: number): void {
    const e = this.experiment;
    if (!e) return;
    const target = Math.max(0, Math.min(clock, this.state.recordedClock));
    const live = this.fallbackSources();
    const next = e.rebuildAt(target, live);
    this.swap(next);
    const recorded = this.state.recordedClock;
    this.patch({
      paused: true,
      clock: next.clock,
      review: next.clock < recorded,
      finished: next.finished,
      settings: next.settings,
      resolvedDelay: next.resolvedDelay(),
      battleResult: null,
    });
  }

  private swap(next: Experiment): void {
    const old = this.experiment;
    this.experiment = next;
    old?.dispose();
    this.accumulator = 0;
    this.outputs.clear();
    this.renderedHead.clear();
    for (const p of this.panes.values()) p.renderer.reset();
  }
  private fallbackSources(): Sources | null {
    const mode = this.state.mode;
    if (mode === 'compare' || mode === 'battle') return this.liveSources();
    if (mode === 'scenario') {
      const s = scenarioById(this.state.scenario);
      return { a: new ScriptSource(s.a), b: new ScriptSource(s.b) };
    }
    return null;
  }

  seekLatest(): void {
    this.seek(this.state.recordedClock);
    this.patch({ review: false, paused: false });
  }

  /** 過去の時点から先の記録を捨て、操作を引き継ぐ */
  takeOver(): void {
    const e = this.experiment;
    if (!e || !this.state.review) return;
    const next = e.rebuildAt(e.clock, this.fallbackSources(), true);
    this.swap(next);
    this.patch({ review: false, recordedClock: next.clock, paused: false, autopilot: false });
  }

  jumpToCorrection(direction: 1 | -1): void {
    const client = this.viewClient('rollback');
    if (!client || !this.experiment) return;
    const now = this.experiment.clock;
    const meaningful = (r: { correctionDistance: number; changedEvents: readonly unknown[] }): boolean => r.correctionDistance >= 2 || r.changedEvents.length > 0;
    const list = client.rollbackEvents().filter(meaningful);
    if (direction < 0) {
      // 訂正が起きる直前 (= atClockTick を実行する前) へ戻る
      const target = [...list].reverse().find((r) => r.atClockTick < now);
      if (target) {
        this.seek(target.atClockTick);
        this.patch({ selectedRollback: target.index, selectedTick: target.earliestMismatchTick });
      }
      return;
    }
    // 先の訂正は、記録の範囲を1クロックずつ進めて探す
    const limit = this.state.recordedClock;
    const before = client.stats.rollbackCount;
    let seen = before;
    for (let i = 0; i < 3600 && this.experiment.clock < limit; i++) {
      this.advance();
      const c = this.viewClient('rollback')!;
      if (c.stats.rollbackCount > seen) {
        seen = c.stats.rollbackCount;
        const r = c.rollbackEvents().at(-1)!;
        if (meaningful(r)) {
          this.patch({ selectedRollback: r.index, selectedTick: r.earliestMismatchTick });
          break;
        }
      }
    }
    this.patch({ paused: true });
    this.publish();
  }

  selectRollback(index: number | null): void {
    const r = index === null ? null : (this.viewClient('rollback')?.rollbackEvents().find((e) => e.index === index) ?? null);
    this.patch({ selectedRollback: r?.index ?? null, selectedTick: r?.earliestMismatchTick ?? null });
  }
  selectTick(tick: number | null): void {
    const r = tick === null ? null : this.viewClient('rollback')?.rollbackEvents().findLast((e) => tick >= e.earliestMismatchTick && tick < e.previousHeadTick);
    this.patch({ selectedTick: tick, selectedRollback: r?.index ?? null });
  }

  // --- リプレイ -----------------------------------------------------------

  playReplay(file: ReplayFile): void {
    if (this.state.mode !== 'replay') this.setMode('replay');
    this.patch({ replay: { file, check: null }, focus: file.network && file.network.methods.length > 1 ? 'both' : 'rollback' });
    this.restart();
  }

  exportReplay(kind: 'network' | 'canonical'): ReplayFile | null {
    const title = `${this.state.mode}${this.state.mode === 'scenario' ? `:${this.state.scenario}` : ''}`;
    if (this.match) return exportCanonicalReplay(this.match.canonicalTrace(), { seed: this.match.terms.seed, mode: Mode.Match }, this.match.client.engine, 'online');
    const e = this.experiment;
    if (!e || e.trace.captured === 0) return null;
    if (kind === 'network') return exportNetworkReplay(e, title);
    return exportCanonicalReplay(e.trace, e.config, e.session('rollback')?.engine ?? 'ts-lockstep', title);
  }

  // --- オンライン ---------------------------------------------------------

  private patchOnline(next: Partial<UiState['online']>): void {
    this.patch({ online: { ...this.state.online, ...next } });
  }

  openLink(role: 'host' | 'guest', ice: IceConfig, terms: MatchTerms): void {
    this.leaveOnline();
    this.patchOnline({ role, phase: 'idle', error: null, code: '' });
    const link = new PeerLink(role, ice, this.engineKind, terms, {
      onPhase: (phase) => this.patchOnline({ phase, code: this.link?.code ?? '' }),
      onError: (error, detail) => this.patchOnline({ error, detail: detail ?? '' }),
      onReady: (agreed, player) => {
        this.match?.dispose();
        this.match = new OnlineMatch(agreed, player, this.engineModule, (data) => link.send(data));
        this.accumulator = 0;
        this.outputs.clear();
        for (const p of this.panes.values()) p.renderer.reset();
        this.patchOnline({ waitingRematch: false });
        this.patch({ battleResult: null, paused: false, selectedRollback: null, selectedTick: null, autopilot: false });
      },
      onDatagram: (data) => this.match?.receive(data),
    });
    this.link = link;
    if (role === 'host') void link.createOffer();
  }
  acceptOffer(code: string): void {
    this.patchOnline({ error: null });
    void this.link?.acceptOffer(code);
  }
  acceptAnswer(code: string): void {
    this.patchOnline({ error: null });
    void this.link?.acceptAnswer(code);
  }
  requestRematch(): void {
    this.patchOnline({ waitingRematch: true });
    this.link?.requestRematch();
  }
  setInjection(on: boolean): void {
    this.patchOnline({ inject: on });
  }
  get realRtt(): number | null {
    return this.link?.rttMs ?? null;
  }
  leaveOnline(): void {
    this.match?.client.backend.disconnect();
    this.link?.close();
    this.link = null;
    this.match?.dispose();
    this.match = null;
    this.outputs.clear();
    this.patch({
      battleResult: null,
      online: { role: null, phase: 'idle', code: '', error: null, detail: '', inject: false, waitingRematch: false },
    });
  }

  // --- 画面 -------------------------------------------------------------

  registerPane(pane: Pane): () => void {
    this.panes.set(pane.method, pane);
    const detach = this.human.attachSurface(pane.element);
    const take = (): void => {
      if (this.state.autopilot && (this.state.mode === 'compare' || this.state.mode === 'battle')) this.setAutopilot(false);
      this.audio.unlock();
    };
    const enter = (): void => {
      this.lastAimPane = pane.method;
    };
    pane.element.addEventListener('pointerdown', take);
    pane.element.addEventListener('pointermove', enter);
    return () => {
      detach();
      pane.element.removeEventListener('pointerdown', take);
      pane.element.removeEventListener('pointermove', enter);
      if (this.panes.get(pane.method) === pane) this.panes.delete(pane.method);
    };
  }

  viewClient(method: NetMethod): NetClient | null {
    if (this.match) return method === 'rollback' ? this.match.client : null;
    return this.experiment?.session(method)?.clients[0] ?? null;
  }
  networkTotals(method: NetMethod): NetworkTotals | null {
    if (this.match) return this.match.injection ? this.match.injector.totals : null;
    return this.experiment?.session(method)?.network.totals ?? null;
  }

  private resolveAim(clientX: number, clientY: number): number | null {
    const pane = this.panes.get(this.lastAimPane) ?? this.panes.values().next().value;
    if (!pane) return null;
    const box = pane.element.getBoundingClientRect();
    if (box.width === 0) return null;
    const [x, y] = pane.renderer.unproject(clientX - box.left, clientY - box.top);
    // 照準の基準は常に最新の自機位置。遅れて見えるDelay画面の表示位置には合わせない
    const reference = this.panes.get('rollback') ?? pane;
    const me = reference.renderer.display[(this.match?.localPlayer ?? 0) as 0 | 1];
    return Math.atan2(y - me.y, x - me.x);
  }

  // --- 実行ループ ---------------------------------------------------------

  private advance(): boolean {
    const e = this.experiment;
    if (!e) return false;
    const moved = e.stepClock();
    for (const s of e.sessions) {
      for (const c of s.clients) {
        const out = c.takeOutput();
        if (c.localPlayer !== 0) continue;
        const merged = this.outputs.get(s.method) ?? emptyOutput();
        mergeOutput(merged, out);
        this.outputs.set(s.method, merged);
      }
    }
    if (e.settings !== this.state.settings) this.patch({ settings: e.settings, resolvedDelay: e.resolvedDelay() });
    return moved;
  }

  private effectiveSpeed(): number {
    const s = this.state;
    if (s.mode === 'scenario' && s.autoSlow) return this.scenarioHighlight?.speed ?? 1;
    return s.speed;
  }

  private tickOnline(dt: number): void {
    const m = this.match!;
    this.accumulator += dt / m.tickDuration();
    if (this.accumulator > 30) this.accumulator = 30;
    m.injection = this.state.online.inject ? this.state.settings.conditions : null;
    while (this.accumulator >= 1) {
      this.accumulator--;
      m.step(() => {
        const tick = m.clock;
        this.captureTimes.set(tick, performance.now());
        if (this.captureTimes.size > 400) this.captureTimes.delete(this.captureTimes.keys().next().value!);
        return this.human.sample();
      });
      const merged = this.outputs.get('rollback') ?? emptyOutput();
      mergeOutput(merged, m.client.takeOutput());
      this.outputs.set('rollback', merged);
    }
    if (m.disconnected && this.state.online.phase === 'connected') this.link?.close(false);
  }

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(100, now - (this.lastFrame || now));
    this.lastFrame = now;
    const started = performance.now();
    if (dt > 0) this.fps += (1000 / dt - this.fps) * 0.05;

    if (this.match) this.tickOnline(dt);
    else if (this.experiment && !this.state.paused) {
      this.accumulator += (dt * this.effectiveSpeed()) / TICK_MS;
      let budget = 8;
      while (this.accumulator >= 1 && budget-- > 0) {
        this.accumulator--;
        if (!this.advance()) {
          this.accumulator = 0;
          break;
        }
        // 見どころの境目では速度を切り替えるため、1クロックごとに端数を作り直す
        if (this.state.mode === 'scenario' && this.state.autoSlow && this.effectiveSpeed() < 0.5) {
          this.accumulator = Math.min(this.accumulator, 0.99);
          break;
        }
      }
      if (budget < 0) this.accumulator = 0;
      this.afterAdvance(now);
    }

    this.render(dt);
    this.frameMs += (performance.now() - started - this.frameMs) * 0.05;
    if (now - this.lastPublish > 100) {
      this.lastPublish = now;
      this.publish();
    }
    for (const f of this.frameListeners) f();
  };

  private afterAdvance(now: number): void {
    const e = this.experiment!;
    const s = this.state;
    if (s.review && e.clock >= s.recordedClock) this.patch({ review: false });
    if (s.mode === 'scenario') {
      if (e.finished && s.scenarioResult === 'running') {
        this.patch({ scenarioResult: scenarioById(s.scenario).verify(e) ? 'ok' : 'failed', finished: true });
        this.restartAt = now + 2600;
      }
      if (e.finished && s.scenarioLoop && this.restartAt > 0 && now > this.restartAt) this.restart();
    } else if (s.mode === 'replay' && e.finished && s.replay.file && !s.replay.check) {
      this.patch({ finished: true, paused: true, replay: { ...s.replay, check: verifyReplay(s.replay.file, e) } });
    } else if (s.mode === 'battle' && s.battleResult === null) {
      const client = e.sessions[0]!.clients[0];
      const confirmed = client.stateBefore(client.confirmedThrough + 1);
      // 勝敗画面は、入力がすべて確定した状態で決着しているときだけ出す
      if (confirmed && confirmed[H.phase] === Phase.MatchEnd) this.patch({ battleResult: confirmed[H.matchWinner]! });
    }
  }

  private render(dt: number): void {
    const main = this.viewClient('rollback') ?? this.viewClient('delay');
    if (!main) return;
    this.updateCamera(main.state, dt);
    const s = this.state;
    const clock = this.match ? this.match.clock : this.experiment!.clock;
    const alpha = s.paused || s.finished ? 1 : Math.min(1, this.accumulator);
    const reduced = prefersReducedMotion();
    this.audio.intensity = s.paused ? 0 : 1;

    for (const pane of this.panes.values()) {
      const client = this.viewClient(pane.method);
      if (!client) continue;
      const visible = pane.element.offsetParent !== null;
      const output = this.outputs.get(pane.method) ?? emptyOutput();
      this.outputs.delete(pane.method);
      if (!visible) continue;
      const frame = {
        client,
        reference: this.experiment?.trace.referenceBefore(client.head) ?? null,
        output,
        clock: clock - 1 + alpha,
        alpha,
        camera: this.camera,
        overlay: s.prefs.overlay,
        visual: s.prefs.visual,
        selectedRollback: s.selectedRollback,
        reducedMotion: reduced,
      };
      pane.renderer.render(frame);
      const canvas = pane.overlay.canvas;
      const ratio = canvas.width / Math.max(1, canvas.clientWidth);
      drawOverlay(pane.overlay, canvas.clientWidth, canvas.clientHeight, ratio, pane.renderer, frame, this.t);
      pane.onHud({ client, lag: clock - client.head, stalled: client.stalled, confirmedKo: false });
      this.measureRender(pane.method, client);
    }
  }

  /** 入力を捕捉した実時刻から、その入力を含むtickを初めて描いた実時刻まで */
  private measureRender(method: NetMethod, client: NetClient): void {
    const s = this.state;
    const previous = this.renderedHead.get(method) ?? client.head;
    this.renderedHead.set(method, client.head);
    if (s.paused || s.speed !== 1 || s.review || s.autopilot || s.mode === 'scenario' || s.mode === 'replay') return;
    const now = performance.now();
    for (let tick = previous; tick < client.head; tick++) {
      const captured = this.captureTimes.get(tick);
      if (captured === undefined) continue;
      const entry = this.renderLatency.get(method) ?? { sum: 0, count: 0, last: 0 };
      entry.last = now - captured;
      entry.sum += entry.last;
      entry.count++;
      // 古い標本ほど軽くして、条件を変えた後の値へ追従させる
      if (entry.count >= 120) {
        entry.sum /= 2;
        entry.count /= 2;
      }
      this.renderLatency.set(method, entry);
    }
  }

  /** 両画面で共通のカメラ。二人が収まる範囲で寄る */
  private updateCamera(state: GameState, dt: number): void {
    const follow = this.state.prefs.followCamera;
    const W = TUNING.arenaWidth;
    const Hh = TUNING.arenaHeight;
    // 横長(または縦長)の画面では、その分だけ広く見えている
    const shown = [...this.panes.values()].find((p) => p.element.offsetParent !== null)?.element;
    const aspect = shown ? shown.clientWidth / Math.max(1, shown.clientHeight) / (W / Hh) : 1;
    const viewW = W * Math.max(1, aspect);
    const viewH = Hh / Math.min(1, aspect);
    let target: Camera = { x: W / 2, y: Hh / 2, zoom: 1 };
    if (follow) {
      const [a, b] = [playerAt(0), playerAt(1)];
      const ax = state[a + P.x]! / FP;
      const ay = state[a + P.y]! / FP;
      const bx = state[b + P.x]! / FP;
      const by = state[b + P.y]! / FP;
      const limit = this.state.mode === 'scenario' ? 2.1 : Math.max(1.45, Math.min(1.8, Math.max(aspect, 1 / aspect)));
      const zoom = Math.max(1, Math.min(limit, viewW / (Math.abs(ax - bx) + 300), viewH / (Math.abs(ay - by) + 240)));
      const hw = viewW / 2 / zoom;
      const hh = viewH / 2 / zoom;
      const place = (mid: number, half: number, size: number): number => (half * 2 >= size ? size / 2 : Math.max(half, Math.min(size - half, mid)));
      target = { x: place((ax + bx) / 2, hw, W), y: place((ay + by) / 2, hh, Hh), zoom };
    }
    const k = 1 - Math.exp(-dt / 260);
    this.camera = {
      x: this.camera.x + (target.x - this.camera.x) * k,
      y: this.camera.y + (target.y - this.camera.y) * k,
      zoom: this.camera.zoom + (target.zoom - this.camera.zoom) * k,
    };
  }

  private publish(): void {
    const clock = this.match?.clock ?? this.experiment?.clock ?? 0;
    if (this.match && this.state.battleResult === null) {
      const c = this.match.client;
      const confirmed = c.stateBefore(c.confirmedThrough + 1);
      if (confirmed && confirmed[H.phase] === Phase.MatchEnd) this.patch({ battleResult: confirmed[H.matchWinner]! });
    }
    // 解説の段階は再生・コマ送り・過去への移動のどれでも、現在のクロックだけから決める
    const scenarioStep = this.state.mode === 'scenario' ? (scenarioById(this.state.scenario).highlights.findLast((h) => h.from <= clock)?.step ?? 1) : 0;
    this.patch({
      clock,
      scenarioStep,
      recordedClock: Math.max(this.state.recordedClock, clock),
      version: this.state.version + 1,
    });
  }

  /** 非表示タブでは rAF が止まる。オンライン中だけ Worker のタイマーで進行を保つ */
  private onVisibility = (): void => {
    if (document.hidden && this.match) {
      const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 16)'], { type: 'text/javascript' }));
      this.hiddenTimer = new Worker(url);
      URL.revokeObjectURL(url);
      let last = performance.now();
      this.hiddenTimer.onmessage = () => {
        const now = performance.now();
        if (this.match) this.tickOnline(Math.min(100, now - last));
        this.outputs.clear();
        last = now;
      };
    } else if (this.hiddenTimer) {
      this.hiddenTimer.terminate();
      this.hiddenTimer = null;
      this.lastFrame = performance.now();
    }
  };

  dispose(): void {
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.hiddenTimer?.terminate();
    this.leaveOnline();
    this.experiment?.dispose();
    this.human.dispose();
    this.audio.dispose();
  }
}
