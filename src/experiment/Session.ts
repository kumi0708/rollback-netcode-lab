import { TICK_MS } from '../game/simulation/constants';
import type { GameState } from '../game/state/layout';
import { DelayClient } from '../netcode/delay/DelayClient';
import type { FaultInjection, InputFeed } from '../netcode/interfaces/ClientBase';
import { ENGINE_LABEL, type EngineKind, type NetMethod } from '../netcode/interfaces/types';
import { createRollbackCore } from '../netcode/rollback/createCore';
import { RollbackClient } from '../netcode/rollback/RollbackClient';
import type { NetConditions } from '../network/simulator/conditions';
import { SimNetwork, type Direction, type ForcedRule } from '../network/simulator/SimNetwork';

export const MAX_PREDICTION_WINDOW = 30;
/** 遅れを取り戻すとき、1クロックで実行してよい最大tick数 */
const MAX_TICKS_PER_CLOCK = 2;

export interface SessionOptions {
  method: NetMethod;
  initial: GameState;
  feed: InputFeed;
  netSeed: number;
  rules: readonly ForcedRule[];
  inputDelay: number;
  predictionWindow: number;
  module: WebAssembly.Module | null;
  fault: FaultInjection | null;
}

/** 1方式ぶんの独立した世界: 2クライアント + 専用の疑似ネットワーク */
export class Session {
  readonly method: NetMethod;
  readonly clients: readonly [DelayClient | RollbackClient, DelayClient | RollbackClient];
  readonly network: SimNetwork;
  private clock = 0;
  private warmupMs = 1000;

  constructor(options: SessionOptions) {
    this.method = options.method;
    this.network = new SimNetwork(options.netSeed, options.rules);
    const make = (player: 0 | 1): DelayClient | RollbackClient => {
      if (options.method === 'delay') {
        return new DelayClient(player, options.initial, options.feed, options.inputDelay, options.fault);
      }
      const core = createRollbackCore(options.module, {
        localPlayer: player,
        predictionWindow: options.predictionWindow,
        maxPredictionWindow: MAX_PREDICTION_WINDOW,
        inputDelay: options.inputDelay,
        now: () => this.warmupMs + this.clock * TICK_MS,
        entropy: options.netSeed * 2 + player + 1,
        desyncDetection: true,
      });
      return new RollbackClient(core, player, options.initial, options.feed, options.inputDelay, options.fault);
    };
    this.clients = [make(0), make(1)];
    if (options.method === 'rollback') this.handshake();
  }

  get engine(): EngineKind {
    return this.clients[0].engine;
  }
  get engineLabel(): string {
    return ENGINE_LABEL[this.engine];
  }

  /**
   * GekkoNet のセッション開始手順は実験時計が 0 になる前に、損失のない直結で済ませる。
   * 計測対象は対戦中の通信だけにするため。
   */
  private handshake(): void {
    const [a, b] = this.clients as [RollbackClient, RollbackClient];
    const started = [false, false];
    for (let i = 0; i < 200; i++) {
      this.warmupMs += 50;
      for (const [k, c] of [a, b].entries()) {
        c.backend.update(c);
        for (const n of c.backend.takeNotices()) if (n.type === 'started') started[k] = true;
      }
      for (const m of a.backend.takeOutgoing()) b.backend.receive(m);
      for (const m of b.backend.takeOutgoing()) a.backend.receive(m);
      if (started[0] && started[1]) {
        a.backend.poll();
        b.backend.poll();
        a.backend.takeOutgoing();
        b.backend.takeOutgoing();
        return;
      }
    }
    throw new Error('rollback handshake did not complete');
  }

  setInputDelay(ticks: number): void {
    for (const c of this.clients) if (c instanceof DelayClient) c.inputDelay = ticks;
  }

  get inputDelay(): number {
    return this.clients[0].inputDelay;
  }

  setPredictionWindow(window: number): void {
    for (const c of this.clients) if (c instanceof RollbackClient) c.backend.setPredictionWindow(window);
  }

  private deliver(clock: number): void {
    for (const c of this.clients) {
      const from = (1 - c.localPlayer) as Direction;
      for (const data of this.network.deliver(from, clock)) c.receive(data);
    }
  }

  /**
   * 1クロック進める。順序は固定:
   *   期限の来た配送 → 入力と送信 → 遅延0の配送 → 各クライアントを進行
   * 両者が送ってから両者が受けるので、遅延0では余計な1tick遅れが生じない。
   */
  step(clock: number, conditions: NetConditions): void {
    this.clock = clock;
    this.deliver(clock);
    for (const c of this.clients) c.prepare(clock);
    for (const c of this.clients) {
      const data = c.takeDatagram();
      if (data) this.network.send(c.localPlayer as Direction, clock, data, c.sentThrough, conditions);
    }
    this.deliver(clock);
    for (const c of this.clients) {
      let advanced = c.advanceClock(clock);
      for (let n = 1; n < MAX_TICKS_PER_CLOCK && advanced && c.behind; n++) {
        c.prepare(clock);
        advanced = c.advanceClock(clock);
      }
    }
  }

  dispose(): void {
    for (const c of this.clients) c.dispose();
  }
}
