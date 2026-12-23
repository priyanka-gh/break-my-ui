import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  testMatch: '*.e2e.ts',
  timeout: 60_000,
  // Every test has its own browser and counts its own requests.
  fullyParallel: true,
  workers: 3,
  use: { actionTimeout: 10_000 },
  webServer: { command: 'node demo/server.mjs', url: 'http://localhost:4199/orders', env: { PORT: '4199' }, reuseExistingServer: false },
});
