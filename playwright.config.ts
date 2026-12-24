import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  testMatch: '*.e2e.ts',
  timeout: 60_000,
  // Every test has its own browser and counts its own requests.
  fullyParallel: true,
  workers: 3,
  use: { actionTimeout: 10_000 },
  // The command line tests have a server of their own, because they count every write it receives.
  webServer: ['4199', '4198'].map((PORT) => ({ command: 'node demo/server.mjs', url: `http://localhost:${PORT}/orders`, env: { PORT }, reuseExistingServer: false })),
});
