import type { PackedInput } from '../game/input/input';
import { Mode, TICK_MS } from '../game/simulation/constants';
import { createState, type GameState } from '../game/state/layout';
import type { InputFeed } from '../netcode/interfaces/ClientBase';
import { createRollbackCore } from '../netcode/rollback/createCore';
import { RollbackClient } from '../netcode/rollback/RollbackClient';
import type { NetConditions } from '../network/simulator/conditions';
import { SimNetwork, type Direction } from '../network/simulator/SimNetwork';
import type { MatchTerms } from '../network/webrtc/PeerLink';
import { InputTrace } from './InputTrace';
import { MAX_PREDICTION_WINDOW } from './Session';

/** 自分の入力だけを持つ供給元。相手の入力は通信でしか得られない。 */
class LocalFeed implements InputFeed {
  private readonly inputs: PackedInput[] = [];
  private readonly clocks: number[] = [];
  constructor(private readonly player: number) {}
  get captured(): number {
    return this.inputs.length;
  }
  get(player: number, tick: number): PackedInput {
    if (player !== this.player) throw new Error('remote input is not known locally');
    return this.inputs[tick]!;
  }
  captureClock(tick: number): number {
    return this.clocks[tick] ?? 0;
  }
  push(input: PackedInput, clock: number): void {
    this.inputs.push(input);
    this.clocks.push(clock);
  }
}

/**
 * 実回線での対戦。両端が独立にシミュレーションを進め、入力だけを交換する。
 * 片方の端末が速く進みすぎたら GekkoNet の frames-ahead を見て実行間隔を少し伸ばす。
 */
export class OnlineMatch {
  readonly client: RollbackClient;
  readonly initial: GameState;
  /** 任意の疑似劣化。既定はOFFで、自分が送るパケットにだけ掛かる */
  injection: NetConditions | null = null;
  readonly injector: SimNetwork;
  clock = 0;
  disconnected = false;
  private readonly feed: LocalFeed;
  private readonly startedAt = performance.now();
  private readonly confirmedA: PackedInput[] = [];
  private readonly confirmedB: PackedInput[] = [];
  received = 0;
  sent = 0;

  constructor(
    readonly terms: MatchTerms,
    readonly localPlayer: 0 | 1,
    module: WebAssembly.Module | null,
    private readonly transmit: (data: Uint8Array) => void,
  ) {
    this.initial = createState({ seed: terms.seed, mode: Mode.Match });
    this.feed = new LocalFeed(localPlayer);
    this.injector = new SimNetwork(terms.seed ^ 0x5eed);
    const core = createRollbackCore(module, {
      localPlayer,
      predictionWindow: terms.predictionWindow,
      maxPredictionWindow: MAX_PREDICTION_WINDOW,
      inputDelay: terms.inputDelay,
      now: () => 1000 + performance.now() - this.startedAt,
      entropy: crypto.getRandomValues(new Uint32Array(1))[0]!,
      desyncDetection: true,
      disconnectTimeoutMs: 6000,
    });
    this.client = new RollbackClient(core, localPlayer, this.initial, this.feed, terms.inputDelay);
    this.client.started = false;
  }

  receive(data: Uint8Array): void {
    this.received++;
    this.client.receive(data);
  }

  /** 次のtickまでの実時間。先行している側だけがわずかに減速する */
  tickDuration(): number {
    const ahead = this.client.backend.framesAhead();
    return ahead > 0.75 ? TICK_MS * (1 + Math.min(0.12, ahead * 0.025)) : TICK_MS;
  }

  step(sample: () => PackedInput): void {
    const core = this.client.backend;
    if (core.currentFrame() >= this.feed.captured) this.feed.push(sample(), this.clock);
    this.client.prepare(this.clock);
    const data = this.client.takeDatagram();
    if (data) {
      this.sent++;
      if (this.injection) this.injector.send(this.localPlayer as Direction, this.clock, data, this.client.sentThrough, this.injection);
      else this.transmit(data);
    }
    for (const late of this.injector.deliver(this.localPlayer as Direction, this.clock)) this.transmit(late);
    this.client.advanceClock(this.clock);
    for (const n of this.client.notices.splice(0)) if (n.type === 'disconnected') this.disconnected = true;
    for (let t = this.confirmedA.length; t <= this.client.confirmedThrough; t++) {
      const rec = this.client.record(t);
      if (!rec) break;
      this.confirmedA.push(rec.inputs[0]);
      this.confirmedB.push(rec.inputs[1]);
    }
    this.clock++;
  }

  /** 確定した入力だけから正規の試合内容を組み立てる */
  canonicalTrace(): InputTrace {
    const trace = new InputTrace(this.initial);
    for (let t = 0; t < this.confirmedA.length; t++) trace.push(this.confirmedA[t]!, this.confirmedB[t]!, t);
    return trace;
  }

  dispose(): void {
    this.client.dispose();
  }
}
