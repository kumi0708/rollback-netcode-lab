import { defineConfig, devices } from '@playwright/test';

// 手元に別リビジョンのChromiumしかない場合は PW_CHROMIUM に実行ファイルを指定できる
// 公開済みのサイトを試験するときは E2E_URL を指定する (末尾のスラッシュが必要)
const remote = process.env.E2E_URL;
const executablePath = process.env.PW_CHROMIUM;
const args = ['--use-angle=' + (process.platform === 'darwin' ? 'metal' : 'swiftshader'), '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-features=WebRtcHideLocalIpsWithMdns'];
const chromium = { launchOptions: { args, ...(executablePath ? { executablePath } : {}) } };

/**
 * 本番ビルドを GitHub Pages と同じサブパス (/rollback-netcode-lab/) で配信して試験する。
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: remote ?? 'http://localhost:4197/rollback-netcode-lab/', trace: 'retain-on-failure' },
  ...(remote ? {} : { webServer: { command: 'node scripts/serve-pages.mjs 4197', url: 'http://localhost:4197/rollback-netcode-lab/', reuseExistingServer: false } }),
  projects: [
    { name: 'chromium', use: { viewport: { width: 1440, height: 810 }, ...chromium } },
    { name: 'webkit', testMatch: /app\.spec\.ts/, use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 810 } } },
  ],
});
