import { packRaw, type PackedInput } from '../../game/input/input';
import { BTN_DASH, BTN_FIRE, BTN_SHIELD, Mode } from '../../game/simulation/constants';
import { hash32 } from '../../game/simulation/rng';
import type { NetConditions } from '../../network/simulator/conditions';
import type { ForcedRule } from '../../network/simulator/SimNetwork';
import type { FaultInjection } from '../../netcode/interfaces/ClientBase';
import { classify, type CorrectionKind } from '../../netcode/rollback/diff';
import type { ExperimentConfig, Experiment } from '../Experiment';

export type ScenarioId =
  | 'hit-miss'
  | 'miss-hit'
  | 'shield'
  | 'move'
  | 'projectile'
  | 'loss'
  | 'limit'
  | 'desync';

export interface Highlight {
  from: number;
  to: number;
  /** この区間の再生倍率 */
  speed: number;
  /** i18n キー: scenario.<id>.step<n> */
  step: number;
}

export interface Scenario {
  id: ScenarioId;
  length: number;
  conditions: NetConditions;
  predictionWindow: number;
  positions: readonly (readonly [number, number])[];
  rules: readonly ForcedRule[];
  fault: FaultInjection | null;
  a: (tick: number) => PackedInput;
  b: (tick: number) => PackedInput;
  highlights: readonly Highlight[];
  /** 実行結果が狙いどおりかを、記録されたイベントだけから判定する */
  verify: (experiment: Experiment) => boolean;
}

const net = (rtt: number, loss = 0): NetConditions => ({
  rtt,
  jitter: 0,
  loss,
  duplicate: 0,
  burst: false,
  burstEvery: 180,
  burstLength: 8,
});

const RIGHT = 0;
const LEFT = 128;
const inRange = (t: number, from: number, length: number): boolean => t >= from && t < from + length;
const idle = (aim: number): PackedInput => packRaw(0, 0, aim, 0);

const sawCorrection =
  (kind: CorrectionKind) =>
  (e: Experiment): boolean =>
    e
      .session('rollback')!
      .clients[0].rollbackEvents()
      .some((r) => classify(r.changedEvents, r.correctionDistance).includes(kind)) && matchesReference(e);

/** 確定済みの全tickが、完全入力で計算した基準と一致するか */
export function matchesReference(e: Experiment): boolean {
  return e.sessions.every((s) =>
    s.clients.every((c) => {
      const through = c.confirmedThrough;
      for (let t = Math.max(0, through - 900); t <= through; t++) {
        const rec = c.record(t);
        if (rec && rec.hash !== e.trace.referenceHash(t)) return false;
      }
      return through >= 0;
    }),
  );
}

/** 特定区間に B が送ったパケットをまとめて保留し、deliverAt に一斉に届ける */
const hold = (fromClock: number, deliverAt: number): ForcedRule => ({
  direction: 1,
  fromClock,
  toClock: deliverAt - 1,
  deliverAt,
});

export const SCENARIOS: readonly Scenario[] = [
  {
    // A の弾が tick 65 前後に届く。B は直前の tick 62 でダッシュするが、その入力は clock 73 まで届かない。
    id: 'hit-miss',
    length: 170,
    conditions: net(100),
    predictionWindow: 12,
    positions: [
      [300, 250],
      [620, 250],
    ],
    rules: [hold(62, 73)],
    fault: null,
    a: (t) => packRaw(0, 0, RIGHT, inRange(t, 40, 2) ? BTN_FIRE : 0),
    b: (t) => packRaw(0, inRange(t, 62, 12) ? 112 : 0, LEFT, inRange(t, 62, 4) ? BTN_DASH : 0),
    highlights: [
      { from: 36, to: 58, speed: 0.6, step: 1 },
      { from: 58, to: 73, speed: 0.14, step: 2 },
      { from: 73, to: 92, speed: 0.1, step: 3 },
      { from: 92, to: 170, speed: 0.6, step: 4 },
    ],
    verify: sawCorrection('hit-to-miss'),
  },
  {
    // B は下へ走り続けていたが tick 58 で停止する。A の画面では走り続けると予測し、弾が外れる。
    id: 'miss-hit',
    length: 170,
    conditions: net(100),
    predictionWindow: 12,
    positions: [
      [300, 384],
      [600, 222],
    ],
    rules: [hold(58, 70)],
    fault: null,
    a: (t) => packRaw(0, 0, RIGHT, inRange(t, 42, 2) ? BTN_FIRE : 0),
    b: (t) => packRaw(0, inRange(t, 18, 40) ? 112 : 0, LEFT, 0),
    highlights: [
      { from: 36, to: 57, speed: 0.6, step: 1 },
      { from: 57, to: 70, speed: 0.14, step: 2 },
      { from: 70, to: 90, speed: 0.1, step: 3 },
      { from: 90, to: 170, speed: 0.6, step: 4 },
    ],
    verify: sawCorrection('miss-to-hit'),
  },
  {
    id: 'shield',
    length: 170,
    conditions: net(100),
    predictionWindow: 12,
    positions: [
      [300, 250],
      [620, 250],
    ],
    rules: [hold(60, 72)],
    fault: null,
    a: (t) => packRaw(0, 0, RIGHT, inRange(t, 40, 2) ? BTN_FIRE : 0),
    b: (t) => packRaw(0, 0, LEFT, inRange(t, 60, 18) ? BTN_SHIELD : 0),
    highlights: [
      { from: 36, to: 58, speed: 0.6, step: 1 },
      { from: 58, to: 72, speed: 0.14, step: 2 },
      { from: 72, to: 90, speed: 0.1, step: 3 },
      { from: 90, to: 170, speed: 0.6, step: 4 },
    ],
    verify: sawCorrection('hit-to-block'),
  },
  {
    // 通常の遅延だけで起きる訂正。急反転のたびに予測が外れる。
    id: 'move',
    length: 240,
    conditions: net(200),
    predictionWindow: 12,
    positions: [
      [320, 250],
      [600, 180],
    ],
    rules: [],
    fault: null,
    a: (t) => packRaw(0, Math.floor(t / 40) % 2 ? -112 : 112, RIGHT, 0),
    b: (t) => (t < 20 ? idle(LEFT) : packRaw(0, Math.floor((t - 20) / 45) % 2 ? -112 : 112, LEFT, 0)),
    highlights: [
      { from: 20, to: 62, speed: 0.6, step: 1 },
      { from: 62, to: 84, speed: 0.12, step: 2 },
      { from: 84, to: 240, speed: 0.4, step: 3 },
    ],
    verify: sawCorrection('move'),
  },
  {
    // B の射撃入力が遅れて届き、弾が途中の位置から現れ、A の被弾まで過去へ遡って確定する。
    id: 'projectile',
    length: 180,
    conditions: net(100),
    predictionWindow: 12,
    positions: [
      [330, 250],
      [480, 250],
    ],
    rules: [hold(50, 62)],
    fault: null,
    a: (t) => packRaw(0, 0, RIGHT, 0) | (inRange(t, 96, 2) ? BTN_FIRE << 24 : 0),
    b: (t) => packRaw(0, 0, LEFT, inRange(t, 50, 3) ? BTN_FIRE : 0),
    highlights: [
      { from: 40, to: 62, speed: 0.2, step: 1 },
      { from: 62, to: 84, speed: 0.1, step: 2 },
      { from: 84, to: 180, speed: 0.5, step: 3 },
    ],
    verify: sawCorrection('projectile'),
  },
  {
    id: 'loss',
    length: 420,
    conditions: { ...net(120, 20), jitter: 20, duplicate: 10, burst: true, burstEvery: 90, burstLength: 7 },
    predictionWindow: 16,
    positions: [
      [300, 230],
      [620, 250],
    ],
    rules: [],
    fault: null,
    a: (t) => {
      const h = hash32(11, Math.floor(t / 22), 0, 0);
      return packRaw(((h % 3) - 1) * 48, (((h >> 3) % 3) - 1) * 112, RIGHT, t % 50 < 14 ? BTN_FIRE : 0);
    },
    b: (t) => {
      const h = hash32(29, Math.floor(t / 17), 0, 0);
      return packRaw(((h % 3) - 1) * 48, (((h >> 3) % 3) - 1) * 112, LEFT, t % 62 < 12 ? BTN_FIRE : 0);
    },
    highlights: [
      { from: 0, to: 80, speed: 0.6, step: 1 },
      { from: 80, to: 130, speed: 0.25, step: 2 },
      { from: 130, to: 420, speed: 0.6, step: 3 },
    ],
    verify: (e) => {
      const s = e.session('rollback')!;
      return s.network.totals.lost > 0 && s.clients[0].confirmedThrough > 380 && matchesReference(e);
    },
  },
  {
    id: 'limit',
    length: 260,
    conditions: net(100),
    predictionWindow: 12,
    positions: [
      [320, 250],
      [600, 180],
    ],
    rules: [hold(80, 135)],
    fault: null,
    a: (t) => packRaw(0, Math.floor(t / 30) % 2 ? -112 : 112, RIGHT, 0),
    // tick 84 の反転は保留区間に入るため、再開時に大きな訂正が起きる
    b: (t) => packRaw(0, Math.floor((t + 24) / 36) % 2 ? -112 : 112, LEFT, 0),
    highlights: [
      { from: 60, to: 94, speed: 0.4, step: 1 },
      { from: 94, to: 135, speed: 0.4, step: 2 },
      { from: 135, to: 160, speed: 0.15, step: 3 },
      { from: 160, to: 260, speed: 0.6, step: 4 },
    ],
    verify: (e) => {
      const c = e.session('rollback')!.clients[0];
      return c.stats.stallTicks > 20 && c.stats.maxRollback <= 12 && c.stats.maxRollback >= 8 && c.head > 200 && matchesReference(e);
    },
  },
  {
    // 故障注入: クライアントB側だけで tick 90 の A の HP を 7 減らす。入力は一致したまま状態がずれる。
    id: 'desync',
    length: 260,
    conditions: net(80),
    predictionWindow: 12,
    positions: [
      [320, 250],
      [600, 250],
    ],
    rules: [],
    fault: { tick: 90, client: 1, player: 0, hpDelta: -7 },
    a: (t) => packRaw(0, Math.floor(t / 30) % 2 ? -112 : 112, RIGHT, 0),
    b: (t) => packRaw(0, Math.floor(t / 36) % 2 ? -112 : 112, LEFT, 0),
    highlights: [
      { from: 40, to: 88, speed: 0.6, step: 1 },
      { from: 88, to: 112, speed: 0.2, step: 2 },
      { from: 112, to: 260, speed: 0.4, step: 3 },
    ],
    verify: (e) => {
      const c = e.session('rollback')!.clients[0];
      return c.stats.desyncTick >= 90;
    },
  },
];

export const scenarioById = (id: ScenarioId): Scenario => SCENARIOS.find((s) => s.id === id)!;

export function scenarioConfig(s: Scenario): ExperimentConfig {
  return {
    seed: 1,
    netSeed: 20240,
    mode: Mode.Lab,
    methods: ['delay', 'rollback'],
    settings: {
      conditions: s.conditions,
      delayInputDelay: 'auto',
      rollbackInputDelay: 0,
      predictionWindow: s.predictionWindow,
    },
    initial: { positions: s.positions, aims: [RIGHT, LEFT] },
    rules: s.rules,
    fault: s.fault,
    length: s.length,
  };
}
