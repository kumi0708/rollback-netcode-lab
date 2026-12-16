import { TICK_MS } from '../../game/simulation/constants';
import { hashUnit } from '../../game/simulation/rng';
import type { NetConditions } from './conditions';

/** 送信方向 = 送信元プレイヤー番号 */
export type Direction = 0 | 1;

/** 特定の送信区間のパケットだけを、指定クロックまで配送保留 or 破棄する */
export interface ForcedRule {
  direction: Direction;
  fromClock: number;
  toClock: number;
  /** 配送クロック。-1 なら破棄 */
  deliverAt: number;
}

export type PacketFate = 'in-flight' | 'delivered' | 'lost';
export type PacketReason = 'random' | 'burst' | 'forced' | 'none';

export interface PacketLog {
  id: number;
  direction: Direction;
  sentClock: number;
  /** ms 単位の決定済み遅延 (仮想時計) */
  delayMs: number;
  scheduledClock: number;
  deliveredClock: number;
  fate: PacketFate;
  reason: PacketReason;
  bytes: number;
  /** このパケットが初めて運ぶ最新の入力tick */
  inputTick: number;
  /** 新しい入力を含まない = 再送・ACKのみ */
  resend: boolean;
  duplicate: boolean;
}

export interface NetworkTotals {
  sent: number;
  delivered: number;
  lost: number;
  resent: number;
  duplicated: number;
  reordered: number;
  bytes: number;
  delaySumMs: number;
  delayMinMs: number;
  delayMaxMs: number;
}

interface Queued {
  log: PacketLog;
  data: Uint8Array;
}

const SALT = { loss: 0x11, jitter: 0x22, duplicate: 0x33, duplicateDelay: 0x44 } as const;
const LOG_LIMIT = 600;

/**
 * 決定論的な疑似ネットワーク。
 *
 * - 配送判断は (通信seed, 方向, 送信クロック) のハッシュだけで決まる。呼び出し順・
 *   フレームレート・方式に依存しないため、複製した2つのインスタンスは同じ判断を下す。
 * - 片道遅延 = max(0, RTT/2 + U[-jitter, +jitter])。配送クロックは切り上げ
 *   (送信 + ceil(遅延 / 16.67ms))。遅延0なら同じクロック内に届く。
 */
export class SimNetwork {
  private queue: Queued[] = [];
  readonly log: PacketLog[] = [];
  readonly totals: NetworkTotals = {
    sent: 0,
    delivered: 0,
    lost: 0,
    resent: 0,
    duplicated: 0,
    reordered: 0,
    bytes: 0,
    delaySumMs: 0,
    delayMinMs: Infinity,
    delayMaxMs: 0,
  };
  private nextId = 0;
  private readonly newestInput = [-1, -1];
  private readonly newestDelivered = [-1, -1];

  constructor(
    private readonly seed: number,
    private readonly rules: readonly ForcedRule[] = [],
  ) {}

  send(direction: Direction, clock: number, data: Uint8Array, inputTick: number, c: NetConditions): void {
    const unit = (salt: number): number => hashUnit(this.seed, direction, clock, salt);
    const rule = this.rules.find((r) => r.direction === direction && clock >= r.fromClock && clock <= r.toClock);

    let delayMs = Math.max(0, c.rtt / 2 + (unit(SALT.jitter) * 2 - 1) * c.jitter);
    let scheduled = clock + Math.ceil(delayMs / TICK_MS - 1e-9);
    let reason: PacketReason = 'none';
    let lost = false;

    if (unit(SALT.loss) * 100 < c.loss) {
      lost = true;
      reason = 'random';
    }
    if (c.burst && clock % c.burstEvery >= c.burstEvery - c.burstLength) {
      lost = true;
      reason = 'burst';
    }
    if (rule) {
      reason = 'forced';
      lost = rule.deliverAt < 0;
      scheduled = Math.max(clock, rule.deliverAt);
      delayMs = (scheduled - clock) * TICK_MS;
    }

    const resend = inputTick <= this.newestInput[direction]!;
    this.newestInput[direction] = Math.max(this.newestInput[direction]!, inputTick);
    const log: PacketLog = {
      id: this.nextId++,
      direction,
      sentClock: clock,
      delayMs,
      scheduledClock: scheduled,
      deliveredClock: -1,
      fate: lost ? 'lost' : 'in-flight',
      reason,
      bytes: data.length,
      inputTick,
      resend,
      duplicate: false,
    };
    this.push(log);
    this.totals.sent++;
    this.totals.bytes += data.length;
    if (resend) this.totals.resent++;
    if (lost) {
      this.totals.lost++;
      return;
    }
    this.queue.push({ log, data });

    if (!rule && unit(SALT.duplicate) * 100 < c.duplicate) {
      const extra = Math.ceil(unit(SALT.duplicateDelay) * 4);
      const copy: PacketLog = { ...log, id: this.nextId++, scheduledClock: scheduled + extra, duplicate: true };
      this.push(copy);
      this.totals.duplicated++;
      this.queue.push({ log: copy, data });
    }
  }

  private push(log: PacketLog): void {
    this.log.push(log);
    if (this.log.length > LOG_LIMIT) this.log.splice(0, this.log.length - LOG_LIMIT);
  }

  /** clock までに到着するものを取り出す。同時到着は送信ID順で固定。 */
  deliver(direction: Direction, clock: number): Uint8Array[] {
    if (this.queue.length === 0) return [];
    const due: Queued[] = [];
    const rest: Queued[] = [];
    for (const q of this.queue) {
      (q.log.direction === direction && q.log.scheduledClock <= clock ? due : rest).push(q);
    }
    if (due.length === 0) return [];
    this.queue = rest;
    due.sort((a, b) => a.log.scheduledClock - b.log.scheduledClock || a.log.id - b.log.id);
    for (const { log } of due) {
      log.fate = 'delivered';
      log.deliveredClock = clock;
      const actual = (clock - log.sentClock) * TICK_MS;
      const t = this.totals;
      t.delivered++;
      t.delaySumMs += actual;
      t.delayMinMs = Math.min(t.delayMinMs, actual);
      t.delayMaxMs = Math.max(t.delayMaxMs, actual);
      if (log.sentClock < this.newestDelivered[direction]!) t.reordered++;
      this.newestDelivered[direction] = Math.max(this.newestDelivered[direction]!, log.sentClock);
    }
    return due.map((q) => q.data);
  }

  inFlight(): readonly PacketLog[] {
    return this.queue.map((q) => q.log);
  }
}

/** ジッターとロス回復を吸収できる、Delay方式の推奨入力バッファ (tick) */
export function recommendedDelay(c: NetConditions): number {
  if (c.rtt === 0 && c.jitter === 0) return c.loss > 0 || c.burst ? 1 : 0;
  const base = Math.ceil((c.rtt / 2 + c.jitter) / TICK_MS);
  return Math.min(12, base + (c.loss > 0 ? 1 : 0));
}
