import type { PackedInput } from '../../game/input/input';
import type { SimEvent } from '../../game/simulation/events';
import { hashState, summarize, type GameState, type StateSummary } from '../../game/state/layout';
import { ClientBase, type FaultInjection, type InputFeed } from '../interfaces/ClientBase';
import { decodeBundle, encodeBundle } from '../interfaces/datagram';
import type { CoreHandler, CoreNotice, EngineKind, RollbackCore } from '../interfaces/types';
import { diffEvents } from './diff';

interface PendingRollback {
  startTick: number;
  headTick: number;
  before: StateSummary;
  eventsBefore: SimEvent[];
  predictedInput: PackedInput;
  startedAt: number;
}

const now = (): number => performance.now();

/**
 * ロールバックコア (GekkoNet / TS) とゲームをつなぐ。
 *
 * フレームとtickの対応: コアの frame g は、入力遅延 d のとき tick g - d を実行する。
 * 入力 n は時刻 n に捕捉・送信され n + d に実行されるので、
 * tick n に適用される入力は方式や入力遅延によらず常に同じ「捕捉 n」になる。
 */
export class RollbackClient extends ClientBase implements CoreHandler {
  readonly method = 'rollback' as const;
  private pending: PendingRollback | null = null;
  private arrivedThrough = -1;
  private readonly held: Uint8Array[] = [];
  readonly notices: CoreNotice[] = [];
  /** 接続手順中の待ちを停止として数えないためのフラグ (オンライン用) */
  started = true;

  constructor(
    private readonly core: RollbackCore,
    localPlayer: number,
    initial: GameState,
    feed: InputFeed,
    readonly inputDelay: number,
    fault: FaultInjection | null = null,
  ) {
    super(localPlayer, initial, feed, fault);
  }

  get engine(): EngineKind {
    return this.core.kind;
  }
  get head(): number {
    return Math.max(0, this.core.currentFrame() - this.inputDelay);
  }
  get confirmedThrough(): number {
    return Math.min(this.head - 1, this.core.lastReceived(this.remote) - this.inputDelay);
  }
  get backend(): RollbackCore {
    return this.core;
  }
  /** 今のクロックで実行すべきtickがまだ残っているか */
  get behind(): boolean {
    return this.core.currentFrame() < this.feed.captured;
  }
  /** このクライアントが送った最新の入力tick */
  get sentThrough(): number {
    return this.core.lastReceived(this.localPlayer) - this.inputDelay;
  }

  receive(datagram: Uint8Array): void {
    const messages = decodeBundle(datagram);
    if (messages) for (const m of messages) this.core.receive(m);
  }

  /** 入力を渡し、送信すべきデータグラムを作る */
  prepare(clock: number): void {
    this.clock = clock;
    const frame = this.core.currentFrame();
    if (frame < this.feed.captured) this.core.addLocalInput(this.feed.get(this.localPlayer, frame));
    this.core.poll();
    this.held.push(...this.core.takeOutgoing());
    this.noteArrivals();
  }

  takeDatagram(): Uint8Array | null {
    if (this.held.length === 0) return null;
    return encodeBundle(this.held.splice(0, 255));
  }

  /** 受信分を反映し、可能なら1tick進める。進んだら true */
  advanceClock(clock: number): boolean {
    this.clock = clock;
    this.core.poll();
    this.noteArrivals();
    const before = this.core.currentFrame();
    this.core.update(this);
    this.finishRollback();
    this.held.push(...this.core.takeOutgoing());
    for (const notice of this.core.takeNotices()) {
      this.notices.push(notice);
      if (notice.type === 'started') this.started = true;
      if (notice.type === 'desync' && this.stats.desyncTick < 0) this.stats.desyncTick = notice.frame - this.inputDelay;
    }
    const advanced = this.core.currentFrame() > before;
    if (advanced) this.stalled = false;
    else if (this.started && before < this.feed.captured) this.noteStall();
    this.emitConfirmed();
    return advanced;
  }

  private noteArrivals(): void {
    const last = this.core.lastReceived(this.remote);
    for (let frame = Math.max(this.arrivedThrough + 1, 0); frame <= last; frame++) {
      const tick = frame - this.inputDelay;
      const input = tick < 0 ? null : this.core.readInput(this.remote, frame);
      if (input !== null) this.markArrival(tick, input);
    }
    this.arrivedThrough = Math.max(this.arrivedThrough, last);
  }

  // --- CoreHandler -------------------------------------------------------

  load(frame: number, buffer: Int32Array): void {
    this.finishRollback();
    const startTick = Math.max(0, frame - this.inputDelay + 1);
    const headTick = this.head0;
    const eventsBefore: SimEvent[] = [];
    for (let t = startTick; t < headTick; t++) eventsBefore.push(...(this.record(t)?.events ?? []));
    this.pending = {
      startTick,
      headTick,
      before: summarize(this.state, this.lastHash),
      eventsBefore,
      predictedInput: this.record(startTick)?.inputs[this.remote as 0 | 1] ?? 0,
      startedAt: now(),
    };
    this.state.set(buffer);
    this.lastHash = hashState(this.state);
    this.stats.loadMs += now() - this.pending.startedAt;
  }

  /** 復元直前の状態が指しているtick (= ロールバック前のhead) */
  private get head0(): number {
    return this.state[0]!;
  }

  advance(frame: number, inputs: readonly [PackedInput, PackedInput], resimulating: boolean): void {
    if (!resimulating) this.finishRollback();
    const tick = frame - this.inputDelay;
    if (tick < 0) return;
    const predicted = frame > this.core.lastReceived(this.remote);
    const first = this.record(tick) === null;
    this.execute(tick, inputs[0], inputs[1], resimulating, predicted);
    if (first && !predicted) this.resolveEarlyArrival(tick);
  }

  save(_frame: number, buffer: Int32Array): number {
    const started = now();
    buffer.set(this.state);
    this.stats.saveMs += now() - started;
    return this.lastHash;
  }

  private finishRollback(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const resimulated = p.headTick - p.startTick;
    if (resimulated <= 0) return;
    const eventsAfter: SimEvent[] = [];
    for (let t = p.startTick; t < p.headTick; t++) eventsAfter.push(...(this.record(t)?.events ?? []));
    const changedEvents = diffEvents(p.eventsBefore, eventsAfter);
    const after = summarize(this.state, this.lastHash);
    const distance = Math.max(
      ...[0, 1].map((i) => Math.hypot(after.players[i]!.x - p.before.players[i]!.x, after.players[i]!.y - p.before.players[i]!.y)),
    );
    const cpuTimeMs = now() - p.startedAt;
    const s = this.stats;
    s.rollbackCount++;
    s.lastRollback = resimulated;
    s.maxRollback = Math.max(s.maxRollback, resimulated);
    s.resimulatedTicks += resimulated;
    s.resimMs += cpuTimeMs;
    s.lastCorrection = distance;
    s.maxCorrection = Math.max(s.maxCorrection, distance);
    for (const d of changedEvents) {
      if (d.kind === 'added') this.output.added.push(d.after!);
      else if (d.kind === 'removed') this.output.removed.push(d.before!);
    }
    this.pushRollback({
      index: s.rollbackCount,
      atClockTick: this.clock,
      earliestMismatchTick: p.startTick,
      previousHeadTick: p.headTick,
      resimulatedTicks: resimulated,
      before: p.before,
      after,
      changedEvents,
      predictedInput: p.predictedInput,
      actualInput: this.record(p.startTick)?.inputs[this.remote as 0 | 1] ?? 0,
      correctionDistance: distance,
      cpuTimeMs,
    });
  }

  dispose(): void {
    this.core.dispose();
  }
}
