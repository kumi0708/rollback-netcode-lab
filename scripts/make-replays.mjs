// 同梱サンプルのリプレイを、実際に実験を走らせて作る。
// 使い方: npm run make:replays
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, ws: false }, appType: 'custom', logLevel: 'error' });
const load = (path) => server.ssrLoadModule(path);
try {
  const { Experiment } = await load('/src/experiment/Experiment.ts');
  const { scenarioById, scenarioConfig } = await load('/src/experiment/scenarios/scenarios.ts');
  const { ScriptSource } = await load('/src/experiment/sources.ts');
  const { BotSource } = await load('/src/experiment/bot.ts');
  const { exportNetworkReplay, experimentFromReplay, parseReplay, verifyReplay } = await load('/src/replay/replay.ts');
  const { H } = await load('/src/game/state/layout.ts');
  const { PRESETS } = await load('/src/network/simulator/conditions.ts');
  const wasm = new WebAssembly.Module(readFileSync('src/netcode/gekkonet/gekkonet.wasm'));
  const createdAt = new Date('2026-12-16T00:00:00Z');

  const save = (name, experiment, title) => {
    const text = JSON.stringify(exportNetworkReplay(experiment, title, createdAt));
    const replay = experimentFromReplay(parseReplay(text), wasm);
    while (replay.stepClock());
    const check = verifyReplay(parseReplay(text), replay);
    if (!check.hashOk || !check.rollbacksOk) throw new Error(`${name}: 再生結果が記録と一致しません`);
    writeFileSync(`public/replays/${name}.json`, `${text}\n`);
    console.log(`${name}: ${experiment.trace.captured} tick, 訂正 ${experiment.session('rollback').clients[0].stats.rollbackCount} 回, ${(text.length / 1024).toFixed(1)} KB`);
  };

  for (const [name, id] of [['hit-miss', 'hit-miss'], ['loss-recovery', 'loss']]) {
    const scenario = scenarioById(id);
    const e = new Experiment(scenarioConfig(scenario), { a: new ScriptSource(scenario.a), b: new ScriptSource(scenario.b) }, wasm);
    while (e.stepClock());
    save(name, e, `sample:${name}`);
  }

  const battle = new Experiment(
    {
      seed: 77,
      netSeed: 9,
      mode: 0,
      methods: ['delay', 'rollback'],
      settings: { conditions: { ...PRESETS.bad, rtt: 160 }, delayInputDelay: 'auto', rollbackInputDelay: 0, predictionWindow: 12 },
    },
    { a: new BotSource(0, 'hard', 5), b: new BotSource(1, 'hard', 6) },
    wasm,
  );
  while (battle.clock < 60 * 240 && battle.trace.reference[H.phase] !== 3) battle.stepClock();
  for (let i = 0; i < 90; i++) battle.stepClock();
  save('cpu-battle', battle, 'sample:cpu-battle');
} finally {
  await server.close();
}
