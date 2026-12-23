import { chromium, expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { resolve } from 'node:path';

const site = 'http://localhost:4199';

const test = base.extend<{ context: BrowserContext; panelFor: (path: string) => Promise<{ app: Page; panel: Page }> }>({
  context: async ({}, use) => {
    const dist = resolve('dist-test');
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium', viewport: { width: 1000, height: 700 },
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
    await use(context);
    await context.close();
  },
  panelFor: async ({ context }, use) => {
    await use(async (path) => {
      const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      const app = await context.newPage();
      await app.goto(site + path);
      const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url)!.id, site + path);
      const panel = await context.newPage();
      await panel.setViewportSize({ width: 380, height: 900 });
      await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html?tabId=${tabId}`);
      return { app, panel };
    });
  },
});

const runAll = async (app: Page, panel: Page) => {
  await panel.getByRole('button', { name: 'Break this page' }).click();
  await app.bringToFront();
  await expect(panel.getByRole('region', { name: 'Report' })).toBeVisible({ timeout: 60_000 });
};

for (const path of ['/orders', '/orders?xhr=1']) {
  test(`finds all four planted bugs on ${path}`, async ({ panelFor }) => {
    const { app, panel } = await panelFor(path);
    await runAll(app, panel);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('4 problems in 4 checks');
    for (const title of ['Empty: no message shown', 'Error: page goes blank', 'Slow: no loading indicator', 'Long text: text overflows']) {
      await expect(panel.getByRole('heading', { name: title })).toBeVisible();
    }
  });
}

for (const path of ['/fixed', '/fixed?xhr=1']) {
  test(`reports nothing on ${path}`, async ({ panelFor }) => {
    const { app, panel } = await panelFor(path);
    await runAll(app, panel);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('0 problems in 4 checks');
    await expect(panel.locator('[data-status="passed"]')).toHaveCount(4);
  });
}

test('blocks writes during a run and restores the normal page', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/orders');
  let writes = 0;
  app.on('request', (r) => { if (r.method() === 'POST') writes++; });
  await runAll(app, panel);
  await expect(app.getByText('Asha Rao')).toBeVisible();
  // Only the final, normal reload may write.
  await expect.poll(() => writes).toBe(1);
  await expect(panel.getByLabel('Allow POST /api/visits')).not.toBeChecked();
});

test('shows screenshots, replays a problem and resets', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/orders');
  await runAll(app, panel);
  await panel.bringToFront();
  await panel.screenshot({ path: 'test-results/panel-report.png', fullPage: true });
  await panel.getByRole('button', { name: 'Details for Error' }).click();
  await expect(panel.getByRole('img')).toHaveCount(2);
  await panel.screenshot({ path: 'test-results/panel-detail.png', fullPage: true });
  await panel.getByRole('button', { name: 'Replay' }).click();
  await expect(panel.getByText('Test data is on: Error')).toBeVisible();
  await expect(app.getByRole('heading', { name: 'Orders' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Reset' }).click();
  await expect(app.getByText('Asha Rao')).toBeVisible();
  await expect(panel.getByText('Test data is on')).toHaveCount(0);
});

test('one state can be shown without a full run', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/fixed');
  await panel.getByRole('button', { name: 'Empty' }).click();
  await expect(app.getByText('No orders yet')).toBeVisible();
  // The banner on the page can switch it off too.
  await app.bringToFront();
  await app.getByRole('button', { name: 'Reset' }).click();
  await expect(app.getByText('Asha Rao')).toBeVisible();
});

test('explains when there is nothing to test', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/static');
  await panel.getByRole('button', { name: 'Break this page' }).click();
  await app.bringToFront();
  await expect(panel.getByRole('heading', { name: 'Nothing to test here' })).toBeVisible({ timeout: 30_000 });
});

test('a run can be stopped', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/orders');
  await panel.getByRole('button', { name: 'Break this page' }).click();
  await panel.getByRole('button', { name: 'Stop' }).click();
  await expect(panel.getByText('You stopped this run.')).toBeVisible({ timeout: 30_000 });
  await expect(app.getByText('Asha Rao')).toBeVisible();
});

test('tests calls one by one and never leaves fake data behind', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/saved');
  await expect(app.getByText('Mina Park')).toBeVisible();
  const saved = () => app.evaluate(() => localStorage.getItem('orders'));
  const before = await saved();
  await runAll(app, panel);
  await expect(panel.getByRole('heading', { name: 'Error: raw error details shown' })).toBeVisible();
  // The saved copy hides the second failure, so it is flagged rather than passed.
  await expect(panel.getByRole('heading', { name: 'Error: failure not mentioned' })).toBeVisible();
  await expect(app.getByText('Mina Park')).toBeVisible();
  expect(await saved()).toBe(before);

  // The page's own Reset button restores saved data too.
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Replay Empty' }).click();
  await expect(app.getByText('No orders yet')).toBeVisible();
  await app.bringToFront();
  await app.getByRole('button', { name: 'Reset' }).click();
  await expect(app.getByText('Mina Park')).toBeVisible();
  await expect.poll(saved).toBe(before);
});
