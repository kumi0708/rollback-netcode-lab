import type { PackedInput } from '../../game/input/input';
import type { SimEvent } from '../../game/simulation/events';
import { step } from '../../game/simulation/step';
import { FP } from '../../game/simulation/constants';
import { hashState, P, playerAt, STATE_WORDS, type GameState } from '../../game/state/layout';
import {
  emptyStats,
  type ClientOutput,
  type EngineKind,
  type NetClient,
  type NetMethod,
  type NetStats,
  type RollbackEvent,
  type TickRecord,
} from './types';

/** スナップショット・記録の保持数。最大予測幅30 + 入力遅延12 に十分な余裕を持つ。 */
export const SNAPSHOT_HISTORY = 256;
export const RECORD_HISTORY = 1024;
const MAX_ROLLBACK_EVENTS = 400;

/** 意図的な状態破損 (Desync検出シナリオ専用)。指定tickを実行するたびに適用する。 */
export interface FaultInjection {
  tick: number;
  client: number;
  player: number;
  hpDelta: number;
}

/** ローカル入力の供給元。捕捉順 = tick番号。 */
export interface InputFeed {
  /** 捕捉済みtick数 */
  readonly captured: number;
  get(player: number, tick: number): PackedInput;
  captureClock(tick: number): number;
}

const now = (): number => performance.now();

/** 状態・履歴・計測など、方式によらない部分 */
export abstract class ClientBase implements NetClient {
  abstract readonly method: NetMethod;
  abstract readonly engine: EngineKind;
  abstract readonly head: number;
  abstract readonly confirmedThrough: number;

  readonly state: GameState;
  readonly previousState: GameState;
  readonly stats: NetStats = emptyStats();
  stalled = false;
  protected clock = 0;
  protected pendingStall = 0;
  protected readonly remote: number;
  protected lastHash: number;
  private readonly snapshots: GameState[] = [];
  private readonly snapshotTicks = new Int32Array(SNAPSHOT_HISTORY).fill(-1);
  private readonly records: (TickRecord | null)[] = new Array<TickRecord | null>(RECORD_HISTORY).fill(null);
  protected readonly rollbackLog: RollbackEvent[] = [];
  protected output: ClientOutput = { fresh: [], added: [], removed: [], rollbacks: [], confirmed: [] };
  private confirmedEmitted = -1;

  constructor(
    readonly localPlayer: number,
    initial: GameState,
    protected readonly feed: InputFeed,
    private readonly fault: FaultInjection | null,
  ) {
    this.remote = 1 - localPlayer;
    this.state = initial.slice();
    this.previousState = initial.slice();
    this.lastHash = hashState(initial);
    for (let i = 0; i < SNAPSHOT_HISTORY; i++) this.snapshots.push(new Int32Array(STATE_WORDS));
  }

  abstract receive(datagram: Uint8Array): void;
  abstract dispose(): void;

  record(tick: number): TickRecord | null {
    if (tick < 0) return null;
    const rec = this.records[tick % RECORD_HISTORY];
    return rec && rec.tick === tick ? rec : null;
  }

  stateBefore(tick: number): GameState | null {
    if (tick === this.head) return this.state;
    if (tick < 0 || this.snapshotTicks[tick % SNAPSHOT_HISTORY] !== tick) return null;
    return this.snapshots[tick % SNAPSHOT_HISTORY]!;
  }

  rollbackEvents(): readonly RollbackEvent[] {
    return this.rollbackLog;
  }

  takeOutput(): ClientOutput {
    const out = this.output;
    this.output = { fresh: [], added: [], removed: [], rollbacks: [], confirmed: [] };
    return out;
  }

  protected pushRollback(event: RollbackEvent): void {
    this.rollbackLog.push(event);
    if (this.rollbackLog.length > MAX_ROLLBACK_EVENTS) this.rollbackLog.shift();
    this.output.rollbacks.push(event);
  }

  /** tick を1回実行し、スナップショットと記録を更新する */
  protected execute(
    tick: number,
    input0: PackedInput,
    input1: PackedInput,
    resimulating: boolean,
    predicted: boolean,
  ): void {
    const started = now();
    const slot = tick % SNAPSHOT_HISTORY;
    this.snapshots[slot]!.set(this.state);
    this.snapshotTicks[slot] = tick;
    this.previousState.set(this.state);

    const events: SimEvent[] = [];
    step(this.state, input0, input1, events);
    if (this.fault && this.fault.tick === tick && this.fault.client === this.localPlayer) {
      this.state[playerAt(this.fault.player) + P.hp]! += this.fault.hpDelta;
    }
    this.lastHash = hashState(this.state);

    let rec = this.record(tick);
    if (!rec) {
      const remoteInput = this.remote === 0 ? input0 : input1;
      rec = {
        tick,
        clock: this.clock,
        inputs: [input0, input1],
        wasPredicted: predicted,
        firstRemote: remoteInput,
        arrival: -1,
        actualRemote: 0,
        mismatched: false,
        resimulated: 0,
        hash: 0,
        hp: [0, 0],
        pos: [0, 0, 0, 0],
        events,
        stalledBefore: this.pendingStall,
      };
      this.pendingStall = 0;
      this.records[tick % RECORD_HISTORY] = rec;
      this.output.fresh.push(...events);
      const latency = this.clock - this.feed.captureClock(tick);
      this.stats.inputLatencyLast = latency;
      this.stats.inputLatencySum += latency;
      this.stats.inputLatencyCount++;
    } else {
      rec.inputs = [input0, input1];
      rec.events = events;
      if (resimulating) rec.resimulated++;
    }
    const a = playerAt(0);
    const b = playerAt(1);
    rec.hash = this.lastHash;
    rec.hp = [this.state[a + P.hp]!, this.state[b + P.hp]!];
    rec.pos = [
      this.state[a + P.x]! / FP,
      this.state[a + P.y]! / FP,
      this.state[b + P.x]! / FP,
      this.state[b + P.y]! / FP,
    ];
    if (!resimulating) {
      this.stats.simMs += now() - started;
      this.stats.simSamples++;
    }
  }

  protected markArrival(tick: number, input: PackedInput): void {
    const rec = this.record(tick);
    if (!rec) {
      this.earlyArrivals.set(tick, this.clock);
      return;
    }
    if (rec.arrival >= 0) return;
    rec.arrival = this.clock;
    rec.actualRemote = input;
    this.stats.predictionsChecked++;
    if (rec.inputs[this.remote as 0 | 1] !== input) {
      rec.mismatched = true;
      this.stats.predictionMismatches++;
    }
  }

  /** 実行前に届いた入力の到着時刻 */
  private readonly earlyArrivals = new Map<number, number>();

  protected resolveEarlyArrival(tick: number): void {
    const arrival = this.earlyArrivals.get(tick);
    if (arrival === undefined) return;
    this.earlyArrivals.delete(tick);
    const rec = this.record(tick);
    if (!rec) return;
    rec.arrival = arrival;
    rec.actualRemote = rec.inputs[this.remote as 0 | 1];
  }

  protected emitConfirmed(): void {
    const through = Math.min(this.confirmedThrough, this.head - 1);
    while (this.confirmedEmitted < through) {
      this.confirmedEmitted++;
      const rec = this.record(this.confirmedEmitted);
      if (rec) this.output.confirmed.push(...rec.events);
    }
  }

  protected noteStall(): void {
    if (!this.stalled) this.stats.stallCount++;
    this.stalled = true;
    this.stats.stallTicks++;
    this.pendingStall++;
  }
}
