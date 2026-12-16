import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { clock, ready, slide, watch } from './util';

test('T19: サブパスの本番ビルドがWASMで起動し、エラーを出さない', async ({ page }) => {
  const problems = watch(page);
  await ready(page);
  await expect(page.getByTestId('engine-rollback')).toHaveText('GekkoNet C++ / WASM');
  await expect(page.getByTestId('engine-delay')).toHaveText('TypeScript lockstep');
  for (const mode of ['compare', 'scenario', 'battle', 'online', 'replay']) {
    await page.getByTestId(`mode-${mode}`).click();
    await page.waitForTimeout(500);
  }
  expect(problems).toEqual([]);
});

test('T15: 条件・停止・コマ送り・巻き戻しが実際のエンジンへ届く', async ({ page }) => {
  await ready(page);
  await page.getByTestId('start-compare').click();
  await page.getByTestId('presets').getByRole('button', { name: '理想' }).click();
  expect(await page.evaluate(() => window.__lab.experiment!.settings.conditions.rtt)).toBe(0);
  await slide(page, 'rtt', 300);
  await slide(page, 'jitter', 0);
  await slide(page, 'loss', 0);
  await expect.poll(() => page.evaluate(() => window.__lab.experiment!.resolvedDelay())).toBe(9);
  await expect(page.getByTestId('metric-input-delay')).toHaveText('150 ms', { timeout: 20_000 });
  await expect(page.getByTestId('metric-input-rollback')).toHaveText('0 ms');
  await expect(page.getByTestId('metric-hash-rollback')).toContainText('一致');

  await page.getByTestId('play').click();
  const stopped = await clock(page);
  await page.waitForTimeout(300);
  expect(await clock(page)).toBe(stopped);
  await page.getByTestId('step').click();
  expect(await clock(page)).toBe(stopped + 1);
  await page.getByTestId('step-back').click();
  await page.getByTestId('step-back').click();
  expect(await clock(page)).toBe(stopped - 1);
  await page.keyboard.press('Period');
  expect(await clock(page)).toBe(stopped);

  await page.getByTestId('prev-event').click();
  expect(await clock(page)).toBeLessThan(stopped);
  await page.getByTestId('to-live').click();
  await expect.poll(() => clock(page)).toBeGreaterThan(stopped);

  await page.getByTestId('speed').getByRole('button', { name: '0.25×' }).click();
  expect(await page.evaluate(() => window.__lab.state.speed)).toBe(0.25);
  await page.getByTestId('reset').click();
  expect(await clock(page)).toBeLessThan(30);
});

test('操作: キーとマウスで動いて撃て、フォーカスを失うと離される', async ({ page }) => {
  await ready(page);
  await page.getByTestId('start-compare').click();
  const x = () => page.evaluate(() => window.__lab.viewClient('rollback')!.state[12]! / 256);
  const before = await x();
  await page.keyboard.down('KeyD');
  await expect.poll(x).toBeGreaterThan(before + 60);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  expect(await page.evaluate(() => window.__lab.human.active)).toBe(false);
  await page.keyboard.up('KeyD');
  const box = (await page.getByTestId('surface-rollback').boundingBox())!;
  const shots = () => page.evaluate(() => window.__lab.viewClient('rollback')!.state[12 + 16]!);
  const fired = await shots();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5);
  await page.mouse.down();
  await expect.poll(shots).toBeGreaterThan(fired + 1);
  await page.mouse.up();
});

test('自動実演: HIT → MISS が実行結果の検証に合格し、ログから詳細を見られる', async ({ page }) => {
  await ready(page);
  await page.getByTestId('mode-scenario').click();
  await page.getByRole('checkbox', { name: '繰り返す' }).uncheck();
  await expect(page.getByTestId('scenario-result')).toHaveAttribute('data-result', 'ok', { timeout: 60_000 });
  await page.getByTestId('info-tabs').getByRole('button', { name: '訂正ログ' }).click();
  await page.getByTestId('rollback-event').filter({ hasText: 'HIT → MISS' }).click();
  await expect(page.getByTestId('rollback-detail')).toContainText('11 tick（62..72）');
  await expect(page.getByTestId('rollback-detail')).toContainText('B 80');
});

test('自動実演: コマ送りでも解説と検証が進む', async ({ page }) => {
  await ready(page);
  await page.getByTestId('mode-scenario').click();
  await page.getByTestId('play').click();
  const first = await page.getByTestId('caption').locator('p').textContent();
  await page.evaluate(() => {
    while (window.__lab.experiment!.clock < 75) window.__lab.stepOnce(1);
  });
  await expect(page.getByTestId('caption').locator('p')).not.toHaveText(first!);
  await page.evaluate(() => {
    while (!window.__lab.experiment!.finished) window.__lab.stepOnce(1);
  });
  await expect(page.getByTestId('scenario-result')).toHaveAttribute('data-result', 'ok');
});

test('リプレイ: サンプルの照合、保存と読み直し、壊れたファイルの拒否', async ({ page }) => {
  await ready(page);
  await page.getByTestId('mode-replay').click();
  await page.getByTestId('sample-hit-miss').click();
  await expect(page.getByTestId('replay-verdict')).toContainText('一致', { timeout: 30_000 });

  await page.getByTestId('mode-compare').click();
  await expect.poll(() => clock(page)).toBeGreaterThan(90);
  await page.getByTestId('play').click();
  await page.locator('#panel-save summary').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('save-network').click()]);
  const text = await readFile((await download.path())!, 'utf8');
  await page.getByTestId('mode-replay').click();
  await page.getByTestId('replay-file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(text.slice(0, 400)) });
  await expect(page.getByTestId('replay-error')).toBeVisible();
  await page.getByTestId('replay-file').setInputFiles({ name: 'good.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await expect(page.getByTestId('replay-verdict')).toContainText(/訂正\d+件が記録と一致/, { timeout: 30_000 });
});

test('対戦: 決着が確定してから結果を出し、再戦できる', async ({ page }) => {
  await ready(page);
  await page.getByTestId('start-battle').click();
  await page.getByTestId('difficulty').getByRole('button', { name: 'つよい' }).click();
  await page.getByTestId('speed').getByRole('button', { name: '2×' }).click();
  await expect(page.getByTestId('result')).toBeVisible({ timeout: 80_000 });
  expect(await page.evaluate(() => window.__lab.state.battleResult)).toBe(1);
  await page.getByTestId('rematch').click();
  await expect(page.getByTestId('result')).toBeHidden();
});

test('英語切替とフォールバックエンジンの表示', async ({ page }) => {
  await ready(page);
  await page.getByTestId('start-compare').click();
  await page.getByTestId('lang').click();
  await expect(page.getByTestId('mode-battle')).toHaveText('Battle');
  await page.getByTestId('open-settings').click();
  await page.getByTestId('engine-choice').getByRole('button', { name: 'TypeScript fallback' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('engine-rollback')).toHaveText('TypeScript fallback');
  await expect(page.getByTestId('metric-hash-rollback')).toContainText('✓');
});

for (const [name, width, height] of [['スマホ縦', 390, 844], ['小型スマホ', 360, 640], ['スマホ横', 844, 390], ['タブレット', 768, 1024], ['PC', 1280, 720]] as const) {
  test(`T17: ${name} ${width}x${height} で横にはみ出さず操作できる`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1000 });
    const page = await context.newPage();
    await ready(page);
    await page.getByTestId('start-compare').click();
    for (const mode of ['compare', 'scenario', 'battle', 'online', 'replay']) {
      await page.getByTestId(`mode-${mode}`).click();
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), mode).toBeLessThanOrEqual(0);
    }
    await page.getByTestId('mode-battle').click();
    const dash = page.getByTestId('touch-dash');
    if (await dash.isVisible()) {
      await page.waitForFunction(() => window.__lab.viewClient('rollback')!.state[3] === 1);
      await dash.dispatchEvent('pointerdown', { pointerId: 1 }).catch(() => undefined);
      await expect.poll(() => page.evaluate(() => window.__lab.viewClient('rollback')!.state[12 + 9]!)).toBeGreaterThan(0);
    }
    await context.close();
  });
}
