import { Mode } from '../game/simulation/constants';
import { createState, type GameState, type InitialOptions } from '../game/state/layout';
import type { FaultInjection } from '../netcode/interfaces/ClientBase';
import type { NetMethod } from '../netcode/interfaces/types';
import { DEFAULT_CONDITIONS, sanitizeConditions, type NetConditions } from '../network/simulator/conditions';
import { recommendedDelay, type ForcedRule } from '../network/simulator/SimNetwork';
import { InputTrace } from './InputTrace';
import { Session } from './Session';
import { RecordedSource, type InputSource } from './sources';

export interface LabSettings {
  conditions: NetConditions;
  /** Delay方式の入力バッファ。'auto' は通信条件から算出し、条件変更にも追従する */
  delayInputDelay: number | 'auto';
  rollbackInputDelay: number;
  predictionWindow: number;
}

export const DEFAULT_SETTINGS: LabSettings = {
  conditions: DEFAULT_CONDITIONS,
  delayInputDelay: 'auto',
  rollbackInputDelay: 0,
  predictionWindow: 12,
};

export interface SettingsChange {
  clock: number;
  settings: LabSettings;
}

export interface ExperimentConfig {
  seed: number;
  netSeed: number;
  mode: Mode;
  methods: readonly NetMethod[];
  settings: LabSettings;
  initial?: Pick<InitialOptions, 'positions' | 'aims' | 'hp'>;
  rules?: readonly ForcedRule[];
  fault?: FaultInjection | null;
  /** 有限の実験ならその長さ (クロック) */
  length?: number;
}

export interface Sources {
  a: InputSource;
  b: InputSource;
}

/** どの方式も追いつけていないとき、入力捕捉を止めるまでの許容差 (tick) */
const MAX_BACKLOG = 2;

/**
 * 共通の実験時計の上で、同じ入力トレース・同じ配送判断を各方式へ与える。
 * 壁時計・描画フレームレートには一切依存しない。設定変更は発生クロックとともに記録する。
 */
export class Experiment {
  clock = 0;
  finished = false;
  readonly trace: InputTrace;
  readonly sessions: readonly Session[];
  readonly changes: SettingsChange[];
  settings: LabSettings;
  readonly initial: GameState;

  constructor(
    readonly config: ExperimentConfig,
    private readonly sources: Sources,
    readonly module: WebAssembly.Module | null,
    changes: readonly SettingsChange[] = [],
    /** 再構築元が持っていた全入力。現在のクロックより先の記録も失わないために保持する */
    private readonly tape: readonly [Uint32Array, Uint32Array] | null = null,
  ) {
    this.settings = config.settings;
    this.changes = changes.map((c) => ({ ...c }));
    this.initial = createState({ seed: config.seed, mode: config.mode, ...config.initial });
    this.trace = new InputTrace(this.initial);
    this.sessions = config.methods.map(
      (method) =>
        new Session({
          method,
          initial: this.initial,
          feed: this.trace,
          netSeed: config.netSeed,
          rules: config.rules ?? [],
          inputDelay: method === 'delay' ? this.resolvedDelay() : config.settings.rollbackInputDelay,
          predictionWindow: config.settings.predictionWindow,
          module: this.module,
          fault: config.fault ?? null,
        }),
    );
  }

  session(method: NetMethod): Session | null {
    return this.sessions.find((s) => s.method === method) ?? null;
  }

  resolvedDelay(): number {
    const d = this.settings.delayInputDelay;
    return d === 'auto' ? recommendedDelay(this.settings.conditions) : d;
  }

  /** 今のクロックから設定を変える。以降に予定されていた変更は破棄する。 */
  changeSettings(next: LabSettings): void {
    const settings: LabSettings = {
      ...next,
      conditions: sanitizeConditions(next.conditions),
      // 入力遅延は双方の入力の割り当てを変えるため、実行中は変更しない
      rollbackInputDelay: this.settings.rollbackInputDelay,
    };
    const kept = this.changes.filter((c) => c.clock < this.clock);
    this.changes.length = 0;
    this.changes.push(...kept, { clock: this.clock, settings });
    this.apply(settings);
  }

  private apply(settings: LabSettings): void {
    this.settings = settings;
    for (const s of this.sessions) {
      if (s.method === 'delay') s.setInputDelay(this.resolvedDelay());
      else s.setPredictionWindow(settings.predictionWindow);
    }
  }

  stepClock(): boolean {
    if (this.finished) return false;
    for (const c of this.changes) if (c.clock === this.clock && c.settings !== this.settings) this.apply(c.settings);

    const leadingBacklog = Math.min(
      ...this.sessions.map((s) => this.trace.captured - s.clients[0].head - s.inputDelay),
    );
    if (leadingBacklog <= MAX_BACKLOG) {
      const tick = this.trace.captured;
      const a = this.sources.a.sample(tick, this.trace.reference);
      const b = this.sources.b.sample(tick, this.trace.reference);
      if (a === null || b === null) {
        this.finished = true;
        return false;
      }
      this.trace.push(a, b, this.clock);
    }

    for (const s of this.sessions) s.step(this.clock, this.settings.conditions);
    this.clock++;
    if (this.config.length !== undefined && this.clock >= this.config.length) this.finished = true;
    return true;
  }

  /** これまでに捕捉した全入力 (再構築後は、まだ再生していない先の分も含む) */
  recordedInputs(): readonly [Uint32Array, Uint32Array] {
    return this.tape && this.tape[0].length > this.trace.captured ? this.tape : this.trace.inputs();
  }

  /**
   * 任意のクロックを、記録した入力と設定変更から再構築する。
   * live を渡すと、記録が尽きた後はそこから入力を受け取って続きを実行できる。
   * truncate なら、現在のクロックより先の記録を捨てて分岐する。
   */
  rebuildAt(clock: number, live: Sources | null, truncate = false): Experiment {
    const tape = truncate ? this.trace.inputs() : this.recordedInputs();
    const changes = truncate ? this.changes.filter((c) => c.clock < this.clock) : this.changes;
    const next = new Experiment(
      this.config,
      { a: new RecordedSource(tape[0], live?.a ?? null), b: new RecordedSource(tape[1], live?.b ?? null) },
      this.module,
      changes,
      tape,
    );
    while (next.clock < clock && next.stepClock()) {
      for (const s of next.sessions) for (const c of s.clients) c.takeOutput();
    }
    return next;
  }

  dispose(): void {
    for (const s of this.sessions) s.dispose();
  }
}
