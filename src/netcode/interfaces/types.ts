import type { PackedInput } from '../../game/input/input';
import type { SimEvent } from '../../game/simulation/events';
import type { GameState, StateSummary } from '../../game/state/layout';

export type NetMethod = 'delay' | 'rollback';

/** 画面・README・リプレイに表示する「実際に動いているエンジン」 */
export type EngineKind = 'gekkonet-wasm' | 'ts-fallback' | 'ts-lockstep';

export const ENGINE_LABEL: Record<EngineKind, string> = {
  'gekkonet-wasm': 'GekkoNet C++ / WASM',
  'ts-fallback': 'TypeScript fallback',
  'ts-lockstep': 'TypeScript lockstep',
};

/** ロールバックコアがゲームへ依頼する処理。GekkoNet の Advance / Save / Load と1対1に対応する。 */
export interface CoreHandler {
  /** frame を input で1回進める */
  advance(frame: number, inputs: readonly [PackedInput, PackedInput], resimulating: boolean): void;
  /** 現在の状態を buffer へ保存し、チェックサムを返す。frame は「処理し終えたフレーム」(-1 は初期状態) */
  save(frame: number, buffer: Int32Array): number;
  /** buffer の状態(= frame を処理し終えた状態)へ復元する */
  load(frame: number, buffer: Int32Array): void;
}

export interface CoreNotice {
  type: 'started' | 'disconnected' | 'desync';
  frame: number;
  localHash: number;
  remoteHash: number;
}

/**
 * ロールバックエンジンの境界。GekkoNet WASM と TypeScript フォールバックが同じ形で実装する。
 * エンジンは描画もゲームルールも知らず、パケットはバイト列として出し入れする。
 */
export interface RollbackCore {
  readonly kind: EngineKind;
  /** 次に進めるフレーム */
  currentFrame(): number;
  /** 指定プレイヤーの入力が連続して届いている最終フレーム */
  lastReceived(player: number): number;
  /** 受信済みの確定入力。保持範囲外なら null */
  readInput(player: number, frame: number): PackedInput | null;
  addLocalInput(input: PackedInput): void;
  /** 受信処理と送信だけを行い、ゲームは進めない */
  poll(): void;
  /** 受信・訂正・1フレーム進行。進めなければ何も advance されない(= stall) */
  update(handler: CoreHandler): void;
  receive(message: Uint8Array): void;
  takeOutgoing(): Uint8Array[];
  takeNotices(): CoreNotice[];
  setPredictionWindow(window: number): void;
  framesAhead(): number;
  disconnect(): void;
  memoryBytes(): number;
  dispose(): void;
}

export interface RollbackCoreOptions {
  localPlayer: number;
  predictionWindow: number;
  maxPredictionWindow: number;
  /** ローカル入力を何フレーム先へ割り当てるか。双方で同じ値を使う。 */
  inputDelay: number;
  /** エンジン内部のタイマーに使う時刻(ms)。ローカル実験では仮想時計を渡す。 */
  now: () => number;
  /** セッション識別用の乱数seed。実験では固定、オンラインではランダム。 */
  entropy: number;
  desyncDetection: boolean;
  /** 無通信で切断とみなす時間。0 または省略で無効。 */
  disconnectTimeoutMs?: number;
}

export type TickStatus = 'confirmed' | 'predicted';

/** 1tickごとの記録。タイムラインと詳細表示の唯一のデータ源。 */
export interface TickRecord {
  tick: number;
  /** 最初に実行した実験時計 */
  clock: number;
  inputs: [PackedInput, PackedInput];
  /** 最初に実行した時点でリモート入力が未着だったか */
  wasPredicted: boolean;
  /** 最初の実行で使った(予測)リモート入力 */
  firstRemote: PackedInput;
  /** リモート入力が届いた実験時計。未着なら -1 */
  arrival: number;
  actualRemote: PackedInput;
  mismatched: boolean;
  /** 再計算された回数 */
  resimulated: number;
  /** このtickを処理した後の状態ハッシュ */
  hash: number;
  hp: [number, number];
  pos: [number, number, number, number];
  events: SimEvent[];
  /** このtickを実行する直前に停止していたtick数 */
  stalledBefore: number;
}

export interface EventDiff {
  kind: 'removed' | 'added' | 'moved';
  before: SimEvent | null;
  after: SimEvent | null;
}

export interface RollbackEvent {
  index: number;
  atClockTick: number;
  earliestMismatchTick: number;
  previousHeadTick: number;
  resimulatedTicks: number;
  before: StateSummary;
  after: StateSummary;
  changedEvents: EventDiff[];
  /** 訂正の引き金になったtickの予測入力と実入力 */
  predictedInput: PackedInput;
  actualInput: PackedInput;
  /** 同一headでのリモート/ローカル座標の差 (論理単位) */
  correctionDistance: number;
  cpuTimeMs: number;
}

export interface NetStats {
  stallTicks: number;
  stallCount: number;
  rollbackCount: number;
  lastRollback: number;
  maxRollback: number;
  resimulatedTicks: number;
  /** 予測で実行したtickのうち、実入力が判明した数 */
  predictionsChecked: number;
  predictionMismatches: number;
  lastCorrection: number;
  maxCorrection: number;
  /** 入力捕捉→最初のシミュレーション反映 (仮想時計, tick) */
  inputLatencyLast: number;
  inputLatencySum: number;
  inputLatencyCount: number;
  simMs: number;
  saveMs: number;
  loadMs: number;
  resimMs: number;
  simSamples: number;
  desyncTick: number;
}

export const emptyStats = (): NetStats => ({
  stallTicks: 0,
  stallCount: 0,
  rollbackCount: 0,
  lastRollback: 0,
  maxRollback: 0,
  resimulatedTicks: 0,
  predictionsChecked: 0,
  predictionMismatches: 0,
  lastCorrection: 0,
  maxCorrection: 0,
  inputLatencyLast: 0,
  inputLatencySum: 0,
  inputLatencyCount: 0,
  simMs: 0,
  saveMs: 0,
  loadMs: 0,
  resimMs: 0,
  simSamples: 0,
  desyncTick: -1,
});

/** 演出・UI 向けの通知。ゲーム判定には戻さない。 */
export interface ClientOutput {
  /** 新しく進めたtickのイベント */
  fresh: SimEvent[];
  /** 訂正で新たに生じたイベント / 取り消されたイベント */
  added: SimEvent[];
  removed: SimEvent[];
  rollbacks: RollbackEvent[];
  /** 確定したイベント (KO 音など取り消せない演出用) */
  confirmed: SimEvent[];
}

/** 比較・対戦のどちらでも使う、1クライアントの共通インターフェース */
export interface NetClient {
  readonly method: NetMethod;
  readonly engine: EngineKind;
  readonly localPlayer: number;
  /** 次に実行するtick */
  readonly head: number;
  /** 全入力が連続して確定している最終tick (-1 = なし) */
  readonly confirmedThrough: number;
  readonly state: GameState;
  readonly previousState: GameState;
  readonly stats: NetStats;
  readonly stalled: boolean;
  record(tick: number): TickRecord | null;
  /** tick を処理する前の状態。保持範囲外なら null */
  stateBefore(tick: number): GameState | null;
  rollbackEvents(): readonly RollbackEvent[];
  takeOutput(): ClientOutput;
  receive(datagram: Uint8Array): void;
  dispose(): void;
}
