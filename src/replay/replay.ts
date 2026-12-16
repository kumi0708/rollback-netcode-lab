import { BUILD_ID } from '../app/build';
import { Experiment, type ExperimentConfig, type LabSettings, type SettingsChange } from '../experiment/Experiment';
import { InputTrace } from '../experiment/InputTrace';
import { RecordedSource } from '../experiment/sources';
import { isValidInput } from '../game/input/input';
import { Mode, RULES_VERSION, TICK_RATE } from '../game/simulation/constants';
import { createState, formatHash } from '../game/state/layout';
import type { EngineKind, NetMethod } from '../netcode/interfaces/types';
import { LIMITS, sanitizeConditions } from '../network/simulator/conditions';
import type { PacketFate } from '../network/simulator/SimNetwork';

export const REPLAY_FORMAT = 'rollback-arena-replay';
export const REPLAY_VERSION = 1;
export const MAX_REPLAY_BYTES = 4 * 1024 * 1024;
export const MAX_REPLAY_TICKS = 60 * 60 * 20;

export interface RollbackDigest {
  clock: number;
  from: number;
  ticks: number;
  hash: string;
}

/**
 * kind:
 *  - canonical: 確定入力だけ。通信を介さず正解の試合内容を再現する
 *  - network  : 加えて通信条件・配送seed・変更イベントを持ち、当時の予測・遅延・訂正まで再現する
 */
export interface ReplayFile {
  format: typeof REPLAY_FORMAT;
  version: number;
  kind: 'canonical' | 'network';
  title: string;
  createdAt: string;
  build: string;
  rules: number;
  tickRate: number;
  engine: EngineKind;
  seed: number;
  mode: Mode;
  initial: ExperimentConfig['initial'] | null;
  ticks: number;
  /** リトルエンディアン u32 列の base64 (A, B) */
  inputs: [string, string];
  finalHash: string;
  network: {
    netSeed: number;
    methods: NetMethod[];
    settings: LabSettings;
    changes: SettingsChange[];
    rules: ExperimentConfig['rules'];
    fault: ExperimentConfig['fault'] | null;
    clocks: number;
    /** 照合用: 方式ごとの訂正イベント列 */
    rollbacks: RollbackDigest[];
    /** 直近の配送結果 (閲覧用。再生時は seed から同じ判断を再計算する) */
    deliveries: { direction: number; sent: number; due: number; fate: PacketFate }[];
    summary: { rollbackCount: number; maxRollback: number; stallTicks: number; delayStallTicks: number };
  } | null;
}

const toBase64 = (words: Uint32Array): string => {
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  words.forEach((w, i) => view.setUint32(i * 4, w, true));
  let text = '';
  for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(text);
};

const fromBase64 = (text: string): Uint32Array => {
  const raw = atob(text);
  if (raw.length % 4 !== 0) throw new ReplayError('corrupt');
  const view = new DataView(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) view.setUint8(i, raw.charCodeAt(i));
  return Uint32Array.from({ length: raw.length / 4 }, (_, i) => view.getUint32(i * 4, true));
};

export const rollbackDigest = (e: Experiment): RollbackDigest[] =>
  (e.session('rollback')?.clients[0].rollbackEvents() ?? []).map((r) => ({
    clock: r.atClockTick,
    from: r.earliestMismatchTick,
    ticks: r.resimulatedTicks,
    hash: formatHash(r.after.hash),
  }));

export function exportNetworkReplay(e: Experiment, title: string, createdAt = new Date()): ReplayFile {
  const rollback = e.session('rollback');
  const main = rollback ?? e.sessions[0]!;
  return {
    ...common(e.trace, e.config, title, createdAt),
    kind: 'network',
    engine: main.engine,
    network: {
      netSeed: e.config.netSeed,
      methods: [...e.config.methods],
      settings: e.config.settings,
      changes: e.changes.filter((c) => c.clock < e.clock),
      rules: e.config.rules ?? [],
      fault: e.config.fault ?? null,
      clocks: e.clock,
      rollbacks: rollbackDigest(e),
      deliveries: main.network.log.slice(-240).map((p) => ({
        direction: p.direction,
        sent: p.sentClock,
        due: p.scheduledClock,
        fate: p.fate,
      })),
      summary: {
        rollbackCount: rollback?.clients[0].stats.rollbackCount ?? 0,
        maxRollback: rollback?.clients[0].stats.maxRollback ?? 0,
        stallTicks: rollback?.clients[0].stats.stallTicks ?? 0,
        delayStallTicks: e.session('delay')?.clients[0].stats.stallTicks ?? 0,
      },
    },
  };
}

type CommonFields = Omit<ReplayFile, 'kind' | 'network' | 'engine'>;

function common(
  trace: InputTrace,
  config: Pick<ExperimentConfig, 'seed' | 'mode' | 'initial'>,
  title: string,
  createdAt: Date,
): CommonFields {
  const [a, b] = trace.inputs();
  return {
    format: REPLAY_FORMAT,
    version: REPLAY_VERSION,
    title,
    createdAt: createdAt.toISOString(),
    build: BUILD_ID,
    rules: RULES_VERSION,
    tickRate: TICK_RATE,
    seed: config.seed,
    mode: config.mode,
    initial: config.initial ?? null,
    ticks: trace.captured,
    inputs: [toBase64(a), toBase64(b)],
    finalHash: formatHash(trace.referenceHash(trace.captured - 1)),
  };
}

export function exportCanonicalReplay(
  trace: InputTrace,
  config: Pick<ExperimentConfig, 'seed' | 'mode' | 'initial'>,
  engine: EngineKind,
  title: string,
  createdAt = new Date(),
): ReplayFile {
  return { ...common(trace, config, title, createdAt), kind: 'canonical', engine, network: null };
}

export type ReplayErrorCode = 'too-large' | 'not-json' | 'not-replay' | 'version' | 'rules' | 'corrupt';

export class ReplayError extends Error {
  constructor(readonly code: ReplayErrorCode) {
    super(`replay: ${code}`);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

function parseSettings(v: unknown): LabSettings {
  if (!isObject(v) || !isObject(v.conditions)) throw new ReplayError('corrupt');
  const [, maxDelay] = LIMITS.inputDelay;
  const [minWindow, maxWindow] = LIMITS.predictionWindow;
  if (v.delayInputDelay !== 'auto' && !isInt(v.delayInputDelay, 0, maxDelay)) throw new ReplayError('corrupt');
  if (!isInt(v.rollbackInputDelay, 0, maxDelay) || !isInt(v.predictionWindow, minWindow, maxWindow)) {
    throw new ReplayError('corrupt');
  }
  return {
    conditions: sanitizeConditions(v.conditions as unknown as LabSettings['conditions']),
    delayInputDelay: v.delayInputDelay,
    rollbackInputDelay: v.rollbackInputDelay,
    predictionWindow: v.predictionWindow,
  };
}

/** 外部ファイルを検証しながら読む。形式・範囲・入力値・最終ハッシュのすべてを確認する。 */
export function parseReplay(text: string): ReplayFile {
  if (text.length > MAX_REPLAY_BYTES) throw new ReplayError('too-large');
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new ReplayError('not-json');
  }
  if (!isObject(v) || v.format !== REPLAY_FORMAT) throw new ReplayError('not-replay');
  if (v.version !== REPLAY_VERSION) throw new ReplayError('version');
  if (v.rules !== RULES_VERSION || v.tickRate !== TICK_RATE) throw new ReplayError('rules');
  if (
    (v.kind !== 'canonical' && v.kind !== 'network') ||
    typeof v.title !== 'string' ||
    typeof v.finalHash !== 'string' ||
    !isInt(v.seed, -0x80000000, 0xffffffff) ||
    !isInt(v.mode, 0, 2) ||
    !isInt(v.ticks, 1, MAX_REPLAY_TICKS) ||
    !Array.isArray(v.inputs) ||
    v.inputs.length !== 2 ||
    !v.inputs.every((x) => typeof x === 'string' && x.length <= Math.ceil((MAX_REPLAY_TICKS * 4) / 3) * 4)
  ) {
    throw new ReplayError('corrupt');
  }
  const file = v as unknown as ReplayFile;
  file.title = file.title.slice(0, 80);
  file.initial = parseInitial(v.initial);
  const [a, b] = decodeInputs(file);
  if (file.kind === 'network') {
    const n = v.network;
    if (
      !isObject(n) ||
      !isInt(n.netSeed, -0x80000000, 0xffffffff) ||
      !isInt(n.clocks, 1, MAX_REPLAY_TICKS * 2) ||
      !Array.isArray(n.methods) ||
      n.methods.length === 0 ||
      n.methods.length > 2 ||
      new Set(n.methods).size !== n.methods.length ||
      !n.methods.every((m) => m === 'delay' || m === 'rollback') ||
      !Array.isArray(n.changes) ||
      n.changes.length > 5000 ||
      !Array.isArray(n.rollbacks) ||
      !Array.isArray(n.rules) ||
      n.rules.length > 100
    ) {
      throw new ReplayError('corrupt');
    }
    for (const r of n.rules) {
      if (
        !isObject(r) ||
        !isInt(r.direction, 0, 1) ||
        !isInt(r.fromClock, 0, MAX_REPLAY_TICKS) ||
        !isInt(r.toClock, 0, MAX_REPLAY_TICKS) ||
        !isInt(r.deliverAt, -1, MAX_REPLAY_TICKS)
      ) {
        throw new ReplayError('corrupt');
      }
    }
    const fault = n.fault;
    if (
      fault !== null &&
      !(
        isObject(fault) &&
        isInt(fault.tick, 0, MAX_REPLAY_TICKS) &&
        isInt(fault.client, 0, 1) &&
        isInt(fault.player, 0, 1) &&
        isInt(fault.hpDelta, -100, 100)
      )
    ) {
      throw new ReplayError('corrupt');
    }
    const network = file.network!;
    network.settings = parseSettings(n.settings);
    network.changes = n.changes.map((c) => {
      if (!isObject(c) || !isInt(c.clock, 0, MAX_REPLAY_TICKS * 2)) throw new ReplayError('corrupt');
      return { clock: c.clock, settings: parseSettings(c.settings) };
    });
  } else {
    file.network = null;
  }
  // 記録された最終ハッシュを実際に計算して照合する
  const trace = new InputTrace(createState({ seed: file.seed, mode: file.mode, ...(file.initial ?? {}) }));
  for (let t = 0; t < file.ticks; t++) trace.push(a[t]!, b[t]!, t);
  if (formatHash(trace.referenceHash(file.ticks - 1)) !== file.finalHash) throw new ReplayError('corrupt');
  return file;
}

function parseInitial(v: unknown): ReplayFile['initial'] {
  if (v === null || v === undefined) return null;
  if (!isObject(v)) throw new ReplayError('corrupt');
  const out: NonNullable<ReplayFile['initial']> = {};
  if (v.positions !== undefined) {
    const p = v.positions;
    if (!Array.isArray(p) || p.length !== 2 || !p.every((q) => Array.isArray(q) && q.length === 2 && isInt(q[0], 30, 930) && isInt(q[1], 30, 610))) {
      throw new ReplayError('corrupt');
    }
    out.positions = p as [number, number][];
  }
  if (v.aims !== undefined) {
    if (!Array.isArray(v.aims) || v.aims.length !== 2 || !v.aims.every((a) => isInt(a, 0, 255))) throw new ReplayError('corrupt');
    out.aims = v.aims as number[];
  }
  if (v.hp !== undefined) {
    if (!Array.isArray(v.hp) || v.hp.length !== 2 || !v.hp.every((h) => isInt(h, 1, 100))) throw new ReplayError('corrupt');
    out.hp = v.hp as number[];
  }
  return out;
}

export function decodeInputs(file: ReplayFile): [Uint32Array, Uint32Array] {
  let pair: [Uint32Array, Uint32Array];
  try {
    pair = [fromBase64(file.inputs[0]), fromBase64(file.inputs[1])];
  } catch {
    throw new ReplayError('corrupt');
  }
  for (const words of pair) {
    if (words.length !== file.ticks || !words.every(isValidInput)) throw new ReplayError('corrupt');
  }
  return pair;
}

/** リプレイから実験を組み立てる。canonical は遅延0のロールバックとして再生する。 */
export function experimentFromReplay(file: ReplayFile, module: WebAssembly.Module | null): Experiment {
  const [a, b] = decodeInputs(file);
  const n = file.network;
  const settings: LabSettings = n?.settings ?? {
    conditions: sanitizeConditions({ rtt: 0, jitter: 0, loss: 0, duplicate: 0, burst: false, burstEvery: 180, burstLength: 8 }),
    delayInputDelay: 0,
    rollbackInputDelay: 0,
    predictionWindow: 12,
  };
  const config: ExperimentConfig = {
    seed: file.seed,
    netSeed: n?.netSeed ?? 1,
    mode: file.mode,
    methods: n?.methods ?? ['rollback'],
    settings,
    rules: n?.rules ?? [],
    fault: n?.fault ?? null,
    length: n?.clocks ?? file.ticks,
    ...(file.initial ? { initial: file.initial } : {}),
  };
  return new Experiment(config, { a: new RecordedSource(a), b: new RecordedSource(b) }, module, n?.changes ?? []);
}

export interface ReplayCheck {
  hashOk: boolean;
  rollbacksOk: boolean;
}

/** 再生し終えた実験が記録と一致するか (T14) */
export function verifyReplay(file: ReplayFile, e: Experiment): ReplayCheck {
  const recorded = file.network?.rollbacks ?? [];
  const actual = rollbackDigest(e);
  return {
    hashOk: formatHash(e.trace.referenceHash(file.ticks - 1)) === file.finalHash,
    rollbacksOk:
      file.kind === 'canonical' ||
      (recorded.length === actual.length &&
        recorded.every((r, i) => {
          const x = actual[i]!;
          return r.clock === x.clock && r.from === x.from && r.ticks === x.ticks && r.hash === x.hash;
        })),
  };
}

