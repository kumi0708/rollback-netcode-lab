export interface NetConditions {
  /** 設定RTT (ms) 0..500 */
  rtt: number;
  /** 片道ごとの揺らぎ ±ms 0..100 */
  jitter: number;
  /** パケットロス率 (%) 0..20 */
  loss: number;
  /** 重複率 (%) 0..20。検証用の拡張項目 */
  duplicate: number;
  burst: boolean;
  /** バーストロス: every tick ごとに length tick 連続で失う */
  burstEvery: number;
  burstLength: number;
}

export const LIMITS = {
  rtt: [0, 500],
  jitter: [0, 100],
  loss: [0, 20],
  duplicate: [0, 20],
  burstEvery: [30, 600],
  burstLength: [1, 60],
  inputDelay: [0, 12],
  predictionWindow: [2, 30],
} as const;

export type PresetId = 'ideal' | 'good' | 'normal' | 'bad' | 'extreme';

const base = { duplicate: 0, burst: false, burstEvery: 180, burstLength: 8 };

export const PRESETS: Record<PresetId, NetConditions> = {
  ideal: { rtt: 0, jitter: 0, loss: 0, ...base },
  good: { rtt: 50, jitter: 5, loss: 0, ...base },
  normal: { rtt: 100, jitter: 10, loss: 1, ...base },
  bad: { rtt: 200, jitter: 30, loss: 5, ...base },
  extreme: { rtt: 300, jitter: 60, loss: 10, ...base },
};

export const DEFAULT_CONDITIONS = PRESETS.bad;

export function presetOf(c: NetConditions): PresetId | 'custom' {
  for (const [id, p] of Object.entries(PRESETS) as [PresetId, NetConditions][]) {
    if (p.rtt === c.rtt && p.jitter === c.jitter && p.loss === c.loss && !c.burst && c.duplicate === 0) return id;
  }
  return 'custom';
}

export function sanitizeConditions(c: NetConditions): NetConditions {
  const within = (v: number, [lo, hi]: readonly [number, number]): number =>
    Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
  return {
    rtt: within(c.rtt, LIMITS.rtt),
    jitter: within(c.jitter, LIMITS.jitter),
    loss: within(c.loss, LIMITS.loss),
    duplicate: within(c.duplicate, LIMITS.duplicate),
    burst: c.burst === true,
    burstEvery: Math.round(within(c.burstEvery, LIMITS.burstEvery)),
    burstLength: Math.round(within(c.burstLength, LIMITS.burstLength)),
  };
}
