import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.MTERMINALS_E2E_BASE_URL
  || 'http://127.0.0.1:5500/dist/Dashboard/DashboardPro.html';
const browserChannel = process.env.CI
  ? undefined
  : (process.env.MTERMINALS_E2E_CHANNEL || 'chrome');
const allBrowsers = process.env.MTERMINALS_E2E_BROWSERS === 'all' || Boolean(process.env.CI);

const projects = [
  {
    name: 'chromium',
    use: {
      ...devices['Desktop Chrome'],
      ...(browserChannel ? { channel: browserChannel } : {}),
    },
  },
];

if (allBrowsers) {
  projects.push(
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  );
}

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  projects,
  webServer: {
    command: 'python3 -m http.server 5500 --directory .',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  use: {
    baseURL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Keep the foundation dependency-light: traces and screenshots provide
    // deterministic diagnostics without requiring Playwright's optional
    // FFmpeg download on every developer machine.
    video: 'off',
  },
});
