import type { PackedInput } from '../game/input/input';
import { step } from '../game/simulation/step';
import { hashState, STATE_WORDS, type GameState } from '../game/state/layout';
import type { InputFeed } from '../netcode/interfaces/ClientBase';

const REFERENCE_HISTORY = 512;

/**
 * 全方式が共有する入力トレースと、その入力を順方向に実行した基準シミュレーション。
 * 基準は「全入力を既知とした正解」。各クライアントへ状態を渡すことはなく、照合にだけ使う。
 */
export class InputTrace implements InputFeed {
  private a = new Uint32Array(4096);
  private b = new Uint32Array(4096);
  private clocks = new Int32Array(4096);
  private hashes = new Uint32Array(4096);
  private count = 0;
  readonly reference: GameState;
  private readonly ring: GameState[] = [];

  constructor(initial: GameState) {
    this.reference = initial.slice();
    for (let i = 0; i < REFERENCE_HISTORY; i++) this.ring.push(new Int32Array(STATE_WORDS));
  }

  get captured(): number {
    return this.count;
  }

  get(player: number, tick: number): PackedInput {
    if (tick < 0 || tick >= this.count) throw new RangeError(`input tick ${tick} is not captured`);
    return (player === 0 ? this.a : this.b)[tick]!;
  }

  captureClock(tick: number): number {
    return this.clocks[tick] ?? -1;
  }

  push(a: PackedInput, b: PackedInput, clock: number): void {
    const n = this.count;
    if (n === this.a.length) this.grow();
    this.a[n] = a;
    this.b[n] = b;
    this.clocks[n] = clock;
    this.ring[n % REFERENCE_HISTORY]!.set(this.reference);
    step(this.reference, a, b);
    this.hashes[n] = hashState(this.reference);
    this.count = n + 1;
  }

  /** tick を処理した後の基準ハッシュ */
  referenceHash(tick: number): number {
    return tick >= 0 && tick < this.count ? this.hashes[tick]! : 0;
  }

  /** tick を処理する前の基準状態 */
  referenceBefore(tick: number): GameState | null {
    if (tick === this.count) return this.reference;
    if (tick < 0 || tick > this.count || tick <= this.count - REFERENCE_HISTORY) return null;
    return this.ring[tick % REFERENCE_HISTORY]!;
  }

  inputs(): [Uint32Array, Uint32Array] {
    return [this.a.slice(0, this.count), this.b.slice(0, this.count)];
  }

  private grow(): void {
    const size = this.a.length * 2;
    const grown = <T extends Uint32Array | Int32Array>(old: T, next: T): T => {
      next.set(old);
      return next;
    };
    this.a = grown(this.a, new Uint32Array(size));
    this.b = grown(this.b, new Uint32Array(size));
    this.clocks = grown(this.clocks, new Int32Array(size));
    this.hashes = grown(this.hashes, new Uint32Array(size));
  }
}
