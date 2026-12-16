import { readFileSync } from 'node:fs';
import { Experiment, DEFAULT_SETTINGS, type ExperimentConfig, type LabSettings } from '../src/experiment/Experiment';
import { ScriptSource } from '../src/experiment/sources';
import { packRaw, type PackedInput } from '../src/game/input/input';
import { Mode } from '../src/game/simulation/constants';
import { hash32 } from '../src/game/simulation/rng';
import type { NetConditions } from '../src/network/simulator/conditions';

export const gekkoModule = new WebAssembly.Module(
  readFileSync(new URL('../src/netcode/gekkonet/gekkonet.wasm', import.meta.url)),
);

/** 数tickごとに行動を変える、決定論的なランダム入力 */
export const randomInput =
  (seed: number, hold = 9) =>
  (tick: number): PackedInput => {
    const h = hash32(seed, Math.floor(tick / hold), 1, 2);
    return packRaw(((h & 3) - 1) * 112 * ((h & 3) === 3 ? 0 : 1), (((h >> 2) % 3) - 1) * 112, (h >> 8) & 255, (h >> 16) & 7);
  };

export const conditions = (rtt: number, jitter: number, loss: number, extra: Partial<NetConditions> = {}): NetConditions => ({
  rtt,
  jitter,
  loss,
  duplicate: 0,
  burst: false,
  burstEvery: 180,
  burstLength: 8,
  ...extra,
});

export function makeExperiment(
  settings: Partial<LabSettings>,
  overrides: Partial<ExperimentConfig> = {},
  options: { seed?: number; module?: WebAssembly.Module | null; length?: number } = {},
): Experiment {
  const seed = options.seed ?? 7;
  return new Experiment(
    {
      seed,
      netSeed: seed * 31 + 5,
      mode: Mode.Practice,
      methods: ['delay', 'rollback'],
      settings: { ...DEFAULT_SETTINGS, ...settings },
      ...overrides,
    },
    {
      a: new ScriptSource(randomInput(seed * 2 + 1), options.length),
      b: new ScriptSource(randomInput(seed * 2 + 2), options.length),
    },
    options.module === undefined ? gekkoModule : options.module,
  );
}

export const run = (e: Experiment, clocks: number): Experiment => {
  for (let i = 0; i < clocks; i++) e.stepClock();
  return e;
};
