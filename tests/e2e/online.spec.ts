import { expect, test, type Page } from '@playwright/test';
import { ready } from './util';

async function connect(host: Page, guest: Page): Promise<void> {
  for (const p of [host, guest]) {
    await ready(p);
    await p.getByTestId('mode-online').click();
    await p.locator('.lobby summary').click();
    await p.getByTestId('stun').fill('');
  }
  await host.getByTestId('host').click();
  await guest.getByTestId('join').click();
  await expect(host.getByTestId('code-out')).toHaveValue(/^RA1\.O\./);
  await guest.getByTestId('code-in').fill('broken');
  await guest.getByTestId('code-submit').click();
  await expect(guest.getByTestId('online-error')).toBeVisible();
  await guest.getByTestId('code-in').fill(await host.getByTestId('code-out').inputValue());
  await guest.getByTestId('code-submit').click();
  await expect(guest.getByTestId('code-out')).toHaveValue(/^RA1\.A\./);
  await host.getByTestId('code-in').fill(await guest.getByTestId('code-out').inputValue());
  await host.getByTestId('code-submit').click();
  for (const p of [host, guest]) await expect.poll(() => p.evaluate(() => window.__lab.match?.client.confirmedThrough ?? -1)).toBeGreaterThan(60);
}

test('T16: 2つのブラウザがDataChannelで対戦し、確定状態が一致する', async ({ browser }) => {
  const contexts = [await browser.newContext(), await browser.newContext()];
  const [host, guest] = [await contexts[0]!.newPage(), await contexts[1]!.newPage()];
  await connect(host, guest);
  // 片側に疑似劣化を加え、実際に訂正が起きる状態で照合する
  await guest.evaluate(() => {
    window.__lab.updateConditions({ rtt: 200, jitter: 30, loss: 10 });
    window.__lab.setInjection(true);
  });
  await host.keyboard.down('KeyD');
  await guest.keyboard.down('KeyW');
  for (let i = 0; i < 8; i++) {
    await guest.keyboard.press('Space');
    await guest.keyboard.press(i % 2 ? 'KeyA' : 'KeyS', { delay: 300 });
    await host.keyboard.press('ShiftLeft');
  }
  const through = Math.min(...(await Promise.all([host, guest].map((p) => p.evaluate(() => window.__lab.match!.client.confirmedThrough)))));
  expect(through).toBeGreaterThan(150);
  const hashes = await Promise.all([host, guest].map((p) => p.evaluate((n) => Array.from({ length: n }, (_, t) => window.__lab.match!.client.record(t)!.hash), through)));
  expect(hashes[0]).toEqual(hashes[1]);
  const stats = await host.evaluate(() => ({ ...window.__lab.match!.client.stats, rtt: window.__lab.realRtt }));
  console.log(`確定 ${through} tick 一致 / host 訂正 ${stats.rollbackCount} 回 最大 ${stats.maxRollback} tick / 実RTT ${stats.rtt?.toFixed(2)} ms`);
  expect(stats.rollbackCount).toBeGreaterThan(0);
  expect(stats.desyncTick).toBe(-1);

  // 切断の表示
  await guest.getByRole('button', { name: '対戦を終える' }).click();
  await expect(host.getByTestId('connection-lost')).toBeVisible({ timeout: 20_000 });
  for (const c of contexts) await c.close();
});
