import { expect, type Page } from '@playwright/test';
import type { LabController } from '../../src/app/LabController';

declare global {
  interface Window {
    __lab: LabController;
  }
}

/** コンソールエラー・例外・失敗した通信を集める */
export function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('response', (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
  return problems;
}

export async function ready(page: Page): Promise<void> {
  await page.goto('./');
  await page.waitForFunction(() => window.__lab?.state.ready);
}

export const clock = (page: Page): Promise<number> => page.evaluate(() => window.__lab.experiment?.clock ?? -1);

export async function slide(page: Page, id: string, value: number): Promise<void> {
  await page.getByTestId(id).fill(String(value));
  await expect(page.getByTestId(id)).toHaveValue(String(value));
}
