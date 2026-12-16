import { isValidInput, type PackedInput } from '../../game/input/input';
import type { GameState } from '../../game/state/layout';
import { ClientBase, type FaultInjection, type InputFeed } from '../interfaces/ClientBase';
import { decodeBundle, encodeBundle } from '../interfaces/datagram';

const MAGIC = 0x44;
const HEADER = 1 + 4 + 4 + 4 + 4 + 1;
const MAX_INPUTS = 64;

/**
 * Delay (ロックステップ) 方式。
 * 入力 n は時刻 n に捕捉・送信し、時刻 n + inputDelay 以降に、
 * 双方の入力が揃ってから実行する。揃わなければ止まって待つ (stall)。予測は一切しない。
 */
export class DelayClient extends ClientBase {
  readonly method = 'delay' as const;
  readonly engine = 'ts-lockstep' as const;
  private tick = 0;
  private receivedThrough = -1;
  private peerAck = -1;
  private readonly remoteInputs = new Map<number, PackedInput>();
  private readonly remoteHashes = new Map<number, number>();

  constructor(
    localPlayer: number,
    initial: GameState,
    feed: InputFeed,
    public inputDelay: number,
    fault: FaultInjection | null = null,
  ) {
    super(localPlayer, initial, feed, fault);
  }

  get head(): number {
    return this.tick;
  }
  get confirmedThrough(): number {
    return this.tick - 1;
  }
  get behind(): boolean {
    return this.tick + this.inputDelay < this.feed.captured;
  }
  get sentThrough(): number {
    return this.feed.captured - 1;
  }

  prepare(clock: number): void {
    this.clock = clock;
  }

  /** 未ACKの入力をすべて載せる冗長送信。落ちても次のパケットが同じ入力を運ぶ。 */
  takeDatagram(): Uint8Array | null {
    const first = this.peerAck + 1;
    const count = Math.max(0, Math.min(MAX_INPUTS, this.feed.captured - first));
    const view = new DataView(new ArrayBuffer(HEADER + count * 4));
    const checkTick = this.tick - 1;
    view.setUint8(0, MAGIC);
    view.setInt32(1, this.receivedThrough, true);
    view.setInt32(5, checkTick, true);
    view.setUint32(9, checkTick >= 0 ? this.lastHash : 0, true);
    view.setInt32(13, first, true);
    view.setUint8(17, count);
    for (let i = 0; i < count; i++) view.setUint32(HEADER + i * 4, this.feed.get(this.localPlayer, first + i), true);
    return encodeBundle([new Uint8Array(view.buffer)]);
  }

  receive(datagram: Uint8Array): void {
    for (const message of decodeBundle(datagram) ?? []) this.parse(message);
  }

  private parse(message: Uint8Array): void {
    if (message.length < HEADER || message[0] !== MAGIC) return;
    const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
    const count = view.getUint8(17);
    if (message.length !== HEADER + count * 4) return;
    const ack = view.getInt32(1, true);
    if (ack >= this.feed.captured) return;
    this.peerAck = Math.max(this.peerAck, ack);
    const hash = view.getUint32(9, true);
    if (hash !== 0) this.remoteHashes.set(view.getInt32(5, true), hash);
    const first = view.getInt32(13, true);
    for (let i = 0; i < count; i++) {
      const tick = first + i;
      const input = view.getUint32(HEADER + i * 4, true);
      // 重複・順序逆転は無視してよい (冪等)。飛びは確定とみなさない。
      if (tick !== this.receivedThrough + 1 || !isValidInput(input)) continue;
      this.receivedThrough = tick;
      this.remoteInputs.set(tick, input);
      this.markArrival(tick, input);
    }
  }

  advanceClock(clock: number): boolean {
    this.clock = clock;
    if (!this.behind) return false;
    const remote = this.remoteInputs.get(this.tick);
    if (remote === undefined) {
      this.noteStall();
      return false;
    }
    this.stalled = false;
    this.remoteInputs.delete(this.tick);
    const local = this.feed.get(this.localPlayer, this.tick);
    const tick = this.tick;
    this.tick++;
    this.execute(tick, this.localPlayer === 0 ? local : remote, this.localPlayer === 0 ? remote : local, false, false);
    this.resolveEarlyArrival(tick);
    this.compareHashes();
    this.emitConfirmed();
    return true;
  }

  private compareHashes(): void {
    for (const [tick, hash] of this.remoteHashes) {
      if (tick >= this.tick) continue;
      this.remoteHashes.delete(tick);
      const mine = this.record(tick)?.hash;
      if (mine !== undefined && mine !== hash && this.stats.desyncTick < 0) this.stats.desyncTick = tick;
    }
  }

  dispose(): void {}
}
