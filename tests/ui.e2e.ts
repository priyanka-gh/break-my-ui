import { expect, test as base, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join, resolve } from 'node:path';

const site = 'http://localhost:4198';
const test = base.extend<{ ui: { url: string; home: string } }>({
  ui: async ({}, use, info) => {
    const home = info.outputPath('home');
    await mkdir(home, { recursive: true });
    // Another copy may be using the usual port, so each test asks for its own.
    const child = spawn(process.execPath, [resolve('dist-cli/cli.js'), 'ui', '--no-open', '--port', String(4300 + info.parallelIndex), '--parallel', '3'], { env: { ...process.env, BREAKMYUI_HOME: home, BREAKMYUI_HEADLESS: '1' } });
    const url = await new Promise<string>((done, reject) => {
      let out = '';
      const read = (d: Buffer) => { out += d; const m = /running at (\S+)/.exec(out); if (m) done(m[1]!); };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('exit', () => reject(new Error(out)));
    });
    await use({ url, home });
    const ended = new Promise((done) => child.once('exit', done));
    child.kill('SIGINT');
    await ended;
  },
});
test.use({ channel: 'chromium' });

const start = async (page: Page, address: string, modes = ['Data']) => {
  await page.getByLabel('Page to test').fill(address);
  for (const box of await page.getByRole('checkbox').all()) await box.uncheck();
  for (const mode of modes) await page.getByRole('checkbox', { name: mode }).check();
  await page.getByRole('button', { name: 'Break this page' }).click();
};
const title = (page: Page) => page.getByRole('status');

test('tests a page, shows the results and saves them', async ({ page, ui }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(ui.url);
  await page.screenshot({ path: 'test-results/ui-start.png' });
  await start(page, 'localhost:4198/orders');
  await expect(title(page)).toHaveText(/of 6 checks done/, { timeout: 40_000 });
  // Results arrive while the test is still running.
  await expect(page.locator('article').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/ui-running.png' });
  await expect(title(page)).toHaveText('6 problems in 6 checks', { timeout: 40_000 });
  await expect(page.getByRole('img')).toHaveCount(12);
  expect(await page.evaluate(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0))).toBe(true);
  await page.screenshot({ path: 'test-results/ui-done.png', fullPage: true });

  const [report] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Save report' }).click()]);
  expect(report.suggestedFilename()).toBe('orders.breakmyui.html');
  expect(await readFile(await report.path(), 'utf8')).toContain('6 problems in 6 checks');
  const [tests] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Save as Playwright tests' }).click()]);
  expect(tests.suggestedFilename()).toBe('orders.breakmyui.spec.ts');

  await page.getByRole('button', { name: 'Show me live: Error' }).click();
  await expect(page.getByText('Opening a window')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show me live: Error' })).toHaveText('Show me live', { timeout: 20_000 });
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'test-results/ui-phone.png' });
  // The address is remembered, and the results survive a reload.
  await page.reload();
  await expect(page.getByLabel('Page to test')).toHaveValue('localhost:4198/orders');
  await expect(title(page)).toHaveText('6 problems in 6 checks');
  expect(errors).toEqual([]);
});

test('can be stopped and used again', async ({ page, ui }) => {
  await page.goto(ui.url);
  await start(page, 'localhost:4198/orders');
  await expect(title(page)).toHaveText(/of 6 checks done/, { timeout: 40_000 });
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(title(page)).toHaveText('You stopped this test', { timeout: 20_000 });
  await start(page, 'localhost:4198/static');
  await expect(title(page)).toHaveText('Nothing to test here', { timeout: 40_000 });
});

test('explains problems, and offers to log in', async ({ page, ui }) => {
  await page.goto(ui.url);
  await start(page, 'localhost:4197');
  await expect(page.getByRole('alert')).toHaveText(/Is your server running\?/, { timeout: 30_000 });
  await start(page, 'ftp://x');
  await expect(page.getByRole('alert')).toContainText('not a web address');
  await start(page, 'localhost:4198/members');
  await expect(page.getByRole('alert')).toContainText('log in first', { timeout: 40_000 });
  await page.getByRole('alert').getByRole('button', { name: 'Log in once' }).click();
  await expect(page.getByText('in the window that opened')).toBeVisible({ timeout: 20_000 });
  await page.screenshot({ path: 'test-results/ui-login.png' });
  await page.getByRole('button', { name: 'I’m logged in' }).click();
  await expect(page.getByText('Using your saved login')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const file = join(ui.home, 'logins/http_localhost_4198.json');
  expect(existsSync(file)).toBe(true);
  // Nobody pressed "Sign in" in the hidden window, so put a real login in its place.
  const cookie = { name: 'user', value: 'asha', domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
  await writeFile(file, JSON.stringify({ origin: site, state: { cookies: [cookie], origins: [] }, session: { tab: 'open' } }));
  await start(page, 'localhost:4198/members');
  await expect(title(page)).toHaveText('0 problems in 6 checks', { timeout: 40_000 });
  await page.getByRole('button', { name: 'Delete it' }).click();
  await expect(page.getByText('Does this page need a login?')).toBeVisible();
  expect(existsSync(file)).toBe(false);
});

test('other websites cannot use it', async ({ ui }) => {
  const { port } = new URL(ui.url);
  const ask = (path: string, method: string, headers: Record<string, string>) => new Promise<number>((done, reject) => {
    request({ host: '127.0.0.1', port, path, method, headers }, (r) => { r.resume(); done(r.statusCode!); }).on('error', reject).end(method === 'POST' ? '{}' : undefined);
  });
  // A name that points at this computer, but is not one of ours.
  expect(await ask('/', 'GET', { host: `evil.example:${port}` })).toBe(403);
  expect(await ask('/api/run', 'POST', { host: `localhost:${port}` })).toBe(403);
  expect(await ask('/api/state', 'GET', { host: `localhost:${port}`, 'x-token': 'guess' })).toBe(403);
  const token = /name="token" content="([^"]+)"/.exec(await (await fetch(ui.url)).text())![1]!;
  expect(await ask('/api/state', 'GET', { host: `localhost:${port}`, 'x-token': token })).toBe(200);
  expect(await ask('/api/constructor', 'POST', { host: `localhost:${port}`, 'x-token': token })).toBe(404);
  // Only this computer can connect.
  const answer = await fetch(ui.url);
  expect(answer.headers.get('access-control-allow-origin')).toBeNull();
});
