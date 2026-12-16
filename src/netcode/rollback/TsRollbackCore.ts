import { isValidInput, type PackedInput } from '../../game/input/input';
import { STATE_WORDS } from '../../game/state/layout';
import type { CoreHandler, CoreNotice, RollbackCore, RollbackCoreOptions } from '../interfaces/types';

const HISTORY = 256;
const MAGIC = 0x52;
const HEADER = 1 + 4 + 1 + 4 + 4 + 4 + 1;
const MAX_INPUTS = 128;

/**
 * WASM を使えない環境向けの TypeScript 実装。GekkoNet と同じ境界・同じ予測規則
 * (直近の確定入力を保持) を持つため、テストでは GekkoNet の独立した検算役も兼ねる。
 * 実行中は画面に必ず「TypeScript fallback」と表示する。
 */
export class TsRollbackCore implements RollbackCore {
  readonly kind = 'ts-fallback' as const;
  private frame = 0;
  private window: number;
  private readonly remote: number;
  private readonly inputs = [new Uint32Array(HISTORY), new Uint32Array(HISTORY)] as const;
  private readonly received = [-1, -1];
  /** 最後に予測として使ったリモート入力 */
  private readonly used = new Uint32Array(HISTORY);
  private incorrect = -1;
  private readonly states: Int32Array[];
  private readonly hashes = new Map<number, number>();
  private readonly remoteHashes = new Map<number, number>();
  private peerAck = -1;
  private remoteAdvantage = 0;
  private inbox: Uint8Array[] = [];
  private outgoing: Uint8Array[] = [];
  private notices: CoreNotice[] = [];
  private started = false;
  private lastSentFrame = -2;
  private lastSentAck = -2;
  private lastSentAt = -Infinity;
  private lastReceivedAt: number;

  constructor(private readonly options: RollbackCoreOptions) {
    this.window = options.predictionWindow;
    this.remote = 1 - options.localPlayer;
    this.states = Array.from({ length: options.maxPredictionWindow + 2 }, () => new Int32Array(STATE_WORDS));
    this.lastReceivedAt = options.now();
  }

  currentFrame(): number {
    return this.frame;
  }
  lastReceived(player: number): number {
    return this.received[player]!;
  }
  readInput(player: number, frame: number): PackedInput | null {
    if (frame < 0 || frame > this.received[player]! || frame <= this.received[player]! - HISTORY) return null;
    return this.inputs[player]![frame % HISTORY]!;
  }

  addLocalInput(input: PackedInput): void {
    const local = this.options.localPlayer;
    const target = this.frame + this.options.inputDelay;
    while (this.received[local]! + 1 < target && this.frame === 0) {
      this.received[local]!++;
      this.inputs[local]![this.received[local]! % HISTORY] = 0;
    }
    if (target !== this.received[local]! + 1) return;
    this.inputs[local]![target % HISTORY] = input;
    this.received[local] = target;
  }

  poll(): void {
    for (const message of this.inbox) this.parse(message);
    this.inbox = [];
    this.flush();
  }

  private flush(): void {
    const local = this.options.localPlayer;
    const last = this.received[local]!;
    const ack = this.received[this.remote]!;
    const now = this.options.now();
    // 新しい入力かACKがあれば即送信。なければ 200ms 間隔で再送する (GekkoNet と同じ間隔)
    if (last === this.lastSentFrame && ack === this.lastSentAck && now - this.lastSentAt < 200) return;
    const first = Math.max(this.peerAck + 1, last - MAX_INPUTS + 1, 0);
    const count = Math.max(0, Math.min(MAX_INPUTS, last - first + 1));
    const view = new DataView(new ArrayBuffer(HEADER + count * 4));
    const checkFrame = this.frame - this.options.maxPredictionWindow - 2;
    view.setUint8(0, MAGIC);
    view.setInt32(1, ack, true);
    view.setInt8(5, Math.max(-127, Math.min(127, this.frame - ack + this.options.inputDelay)));
    view.setInt32(6, checkFrame, true);
    view.setUint32(10, this.hashes.get(checkFrame) ?? 0, true);
    view.setInt32(14, first, true);
    view.setUint8(18, count);
    for (let i = 0; i < count; i++) view.setUint32(HEADER + i * 4, this.inputs[local]![(first + i) % HISTORY]!, true);
    this.outgoing.push(new Uint8Array(view.buffer));
    this.lastSentFrame = last;
    this.lastSentAck = ack;
    this.lastSentAt = now;
  }

  private parse(message: Uint8Array): void {
    if (message.length < HEADER || message[0] !== MAGIC) return;
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
    const count = view.getUint8(18);
    if (message.length !== HEADER + count * 4) return;
    const ack = view.getInt32(1, true);
    const first = view.getInt32(14, true);
    if (ack > this.received[this.options.localPlayer]! || first < 0) return;
    this.lastReceivedAt = this.options.now();
    if (ack > this.peerAck) {
      this.peerAck = ack;
      this.remoteAdvantage = view.getInt8(5);
    }
    const hash = view.getUint32(10, true);
    if (hash !== 0) this.remoteHashes.set(view.getInt32(6, true), hash);
    for (let i = 0; i < count; i++) {
      const frame = first + i;
      const input = view.getUint32(HEADER + i * 4, true);
      if (frame !== this.received[this.remote]! + 1 || !isValidInput(input)) continue;
      // 先行しすぎた入力は保持できない。ACK されないので後で再送される。
      if (frame - this.frame >= MAX_INPUTS) break;
      this.received[this.remote] = frame;
      this.inputs[this.remote]![frame % HISTORY] = input;
      if (frame < this.frame && this.used[frame % HISTORY] !== input && this.incorrect < 0) this.incorrect = frame;
    }
  }

  private remoteInput(frame: number): PackedInput {
    const last = this.received[this.remote]!;
    const value = frame <= last ? this.inputs[this.remote]![frame % HISTORY]! : last < 0 ? 0 : this.inputs[this.remote]![last % HISTORY]!;
    this.used[frame % HISTORY] = value;
    return value;
  }

  private run(handler: CoreHandler, resimulating: boolean): void {
    const local = this.inputs[this.options.localPlayer]![this.frame % HISTORY]!;
    const remote = this.remoteInput(this.frame);
    handler.advance(this.frame, this.options.localPlayer === 0 ? [local, remote] : [remote, local], resimulating);
    this.save(handler, this.frame);
    this.frame++;
  }

  private save(handler: CoreHandler, frame: number): void {
    this.hashes.set(frame, handler.save(frame, this.states[(frame + this.states.length) % this.states.length]!));
    this.hashes.delete(frame - HISTORY);
  }

  update(handler: CoreHandler): void {
    this.poll();
    if (!this.started) {
      this.started = true;
      this.notices.push({ type: 'started', frame: 0, localHash: 0, remoteHash: 0 });
      this.save(handler, -1);
    }
    if (this.incorrect >= 0) {
      const head = this.frame;
      const restore = this.incorrect - 1;
      this.incorrect = -1;
      handler.load(restore, this.states[(restore + this.states.length) % this.states.length]!);
      this.frame = restore + 1;
      while (this.frame < head) this.run(handler, true);
    }
    this.compareHashes();
    const timeout = this.options.disconnectTimeoutMs ?? 0;
    if (timeout > 0 && this.options.now() - this.lastReceivedAt > timeout) {
      this.lastReceivedAt = Infinity;
      this.notices.push({ type: 'disconnected', frame: this.frame, localHash: 0, remoteHash: 0 });
    }
    if (this.received[this.options.localPlayer]! < this.frame) return;
    if (this.frame - this.received[this.remote]! > this.window) return;
    this.run(handler, false);
  }

  private compareHashes(): void {
    if (!this.options.desyncDetection) return;
    for (const [frame, remoteHash] of this.remoteHashes) {
      const localHash = this.hashes.get(frame);
      if (frame > this.received[this.remote]! || frame >= this.frame) continue;
      this.remoteHashes.delete(frame);
      if (localHash !== undefined && localHash !== remoteHash) {
        this.notices.push({ type: 'desync', frame, localHash, remoteHash });
      }
    }
  }

  receive(message: Uint8Array): void {
    this.inbox.push(message);
  }
  takeOutgoing(): Uint8Array[] {
    const out = this.outgoing;
    this.outgoing = [];
    return out;
  }
  takeNotices(): CoreNotice[] {
    const out = this.notices;
    this.notices = [];
    return out;
  }
  setPredictionWindow(window: number): void {
    this.window = Math.min(window, this.options.maxPredictionWindow);
  }
  framesAhead(): number {
    const mine = this.frame - this.received[this.remote]! + this.options.inputDelay;
    return (mine - this.remoteAdvantage) / 2;
  }
  disconnect(): void {}
  memoryBytes(): number {
    return this.states.length * STATE_WORDS * 4;
  }
  dispose(): void {}
}
