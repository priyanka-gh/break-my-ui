import { chromium, expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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
      await app.goto(site + path, { waitUntil: 'domcontentloaded' });
      const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url)!.id, site + path);
      const panel = await context.newPage();
      await panel.setViewportSize({ width: 380, height: 900 });
      await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html?tabId=${tabId}`);
      return { app, panel };
    });
  },
});

type Mode = 'Data' | 'Language' | 'Access' | 'Input' | 'Design';
const choose = async (panel: Page, modes: Mode[]) => {
  const group = panel.getByRole('group', { name: 'What to test' });
  await group.waitFor();
  for (const box of await group.getByRole('checkbox').all()) await box.setChecked(modes.includes((await box.getAttribute('name')) as Mode));
};
const runAll = async (app: Page, panel: Page, modes: Mode[] = ['Data']) => {
  await choose(panel, modes);
  await panel.getByRole('button', { name: 'Break this page' }).click();
  await app.bringToFront();
  await expect(panel.getByRole('region', { name: 'Report' })).toBeVisible({ timeout: 60_000 });
};

for (const path of ['/orders', '/orders?xhr=1']) {
  test(`finds every planted bug on ${path}`, async ({ panelFor }) => {
    const { app, panel } = await panelFor(path);
    await runAll(app, panel);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText('6 problems in 6 checks');
    for (const title of ['Empty: no message shown', 'Error: page goes blank', 'Slow: no loading indicator', 'Long text: text overflows', 'Logged out: page goes blank', 'No permission: page goes blank']) {
      await expect(panel.getByRole('heading', { name: title })).toBeVisible();
    }
  });
}

for (const path of ['/fixed', '/fixed?xhr=1', '/fixed?slowfile=1']) {
  test(`reports nothing on ${path}`, async ({ panelFor }) => {
    const { app, panel } = await panelFor(path);
    const all = path === '/fixed';
    await runAll(app, panel, all ? ['Data', 'Language', 'Access'] : ['Data']);
    await expect(panel.getByRole('heading', { level: 2 })).toHaveText(`0 problems in ${all ? 8 : 6} checks`);
    await expect(panel.locator('[data-status="passed"]')).toHaveCount(all ? 8 : 6);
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
  await choose(panel, ['Data']);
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

test('accepts a redirect to sign in, then returns to the page', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/session');
  await runAll(app, panel);
  await expect(panel.getByText('The page sent the user to /signin.')).toBeVisible();
  // The check after the redirect must run on the original page again.
  await expect(panel.getByRole('heading', { name: 'No permission' })).toBeVisible();
  await expect(panel.locator('li', { hasText: 'No permission' })).toHaveAttribute('data-status', 'passed');
  await expect(app).toHaveURL(`${site}/session`);
  await expect(app.getByText('Signed in as Asha Rao')).toBeVisible();
});

test('reports a page that reloads forever', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/loop');
  await runAll(app, panel);
  await expect(panel.getByRole('heading', { name: 'Logged out: page keeps reloading' })).toBeVisible();
  // The next check must still work, on the original address.
  await expect(panel.locator('li', { hasText: 'No permission' })).toHaveAttribute('data-status', 'passed');
  await expect(app).toHaveURL(`${site}/loop`);
  await expect(app.getByText('Signed in as Asha Rao')).toBeVisible();
});

test('never changes the real IndexedDB', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/db');
  await expect(app.getByText('Mina Park')).toBeVisible();
  const open = (mode: IDBTransactionMode) => app.evaluate((mode) => new Promise<string>((resolve) => {
    const opening = indexedDB.open('shop');
    opening.onsuccess = () => {
      const tx = opening.result.transaction(['login', 'orders'], mode);
      // Values that JSON cannot carry must survive the copy too.
      if (mode === 'readwrite') { tx.objectStore('login').put('Asha', 'user'); tx.objectStore('login').put(new Date(0), 'since'); }
      const all = [tx.objectStore('login').getAll(), tx.objectStore('orders').getAll()];
      tx.oncomplete = () => { opening.result.close(); resolve(JSON.stringify(all.map((r) => r.result))); };
    };
  }), mode);
  const before = await open('readwrite');
  await app.reload();
  await expect(app.getByText('Database user: Asha')).toBeVisible();

  await panel.getByRole('button', { name: 'Empty' }).click();
  await expect(app.getByText('No orders yet')).toBeVisible();
  // The copy keeps the login, so the page is still signed in.
  await expect(app.getByText('Database user: Asha')).toBeVisible();
  await panel.getByRole('button', { name: 'Reset' }).click();
  await expect(app.getByText('Mina Park')).toBeVisible();

  await runAll(app, panel);
  await expect(app.getByText('Database user: Asha')).toBeVisible();
  expect(await open('readonly')).toBe(before);
  await expect.poll(() => app.evaluate(async () => (await indexedDB.databases()).map((d) => d.name))).toEqual(['shop']);
});

test('finds the planted language bugs', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/lang');
  await runAll(app, panel, ['Language']);
  await expect(panel.getByRole('heading', { name: 'Longer translation: text overflows' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Right to left: some content did not flip' })).toBeVisible();
  await expect(panel.getByText('such as "Need help?"')).toBeVisible();
  await panel.bringToFront();
  await panel.screenshot({ path: 'test-results/panel-language.png', fullPage: true });
});

test('reports nothing on the fixed language page, and replays', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/lang-fixed');
  await runAll(app, panel, ['Data', 'Language']);
  // No API calls here, which must not stop the language checks.
  await expect(panel.getByText('Data checks were skipped.')).toBeVisible();
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('0 problems in 3 checks');
  await expect(app.locator('html')).not.toHaveAttribute('dir', 'rtl');
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Replay Right to left' }).click();
  await expect(app.locator('html')).toHaveAttribute('dir', 'rtl');
});

/** Runs only Input mode, and fails if anything at all is sent. */
const runInput = async (app: Page, panel: Page) => {
  const writes: string[] = [];
  app.on('request', (r) => { if (r.method() !== 'GET') writes.push(r.url()); });
  await runAll(app, panel, ['Input']);
  expect(writes).toEqual([]);
};

test('finds the planted form bugs and sends nothing', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/form');
  // Even a call the developer allowed must not get out.
  await panel.evaluate((origin) => chrome.storage.local.set({ [`allow:${origin}`]: [`POST ${origin}/api/messages`] }), site);
  await runInput(app, panel);
  for (const title of ['Empty form: empty form was sent', 'Unusual text: typed html becomes part of the page', 'Double submit: sent twice']) {
    await expect(panel.getByRole('heading', { name: title })).toBeVisible();
  }
  await expect(app.getByLabel('Message')).toHaveValue('');
  await panel.bringToFront();
  await panel.screenshot({ path: 'test-results/panel-input.png', fullPage: true });
});

test('reports nothing on the fixed form', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/form-fixed');
  await runInput(app, panel);
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('0 problems in 3 checks');
});

test('a classic form never leaves the page', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/form-classic');
  await runInput(app, panel);
  await expect(app).toHaveURL(`${site}/form-classic`);
  await expect(panel.getByText('This form sends by loading a new page')).toBeVisible();
});

test('finds the planted keyboard and label bugs', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/access');
  await runAll(app, panel, ['Access']);
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Details for Keyboard' }).click();
  await expect(panel.getByText('Tab does not leave <textarea>. Let')).toBeVisible();
  await expect(panel.getByText('1 clickable part cannot be reached with the keyboard: <div class="fake">. Use')).toBeVisible();
  await expect(panel.getByText('1 control of 4 look the same when focused: <button class="plain">. Add')).toBeVisible();
  await panel.getByRole('button', { name: 'Back to report' }).click();
  await panel.getByRole('button', { name: 'Details for Labels' }).click();
  await expect(panel.getByText('cannot say what these do: <button class="icon">. Add')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Images have no description' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Placeholder used as a label' })).toBeVisible();
  // The boxes are in the report's picture too.
  const red = await panel.evaluate(async () => {
    const run = Object.values(await chrome.storage.session.get(null)).find((v) => (v as { results?: unknown }).results) as { results: { state: string; screenshot: string }[] };
    const image = new Image();
    image.src = run.results.find((r) => r.state === 'keyboard')!.screenshot;
    await image.decode();
    const ctx = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const d = ctx.getImageData(0, 0, image.width, image.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! > 140 && d[i + 1]! < 80 && d[i + 2]! < 80) n++;
    return n;
  });
  expect(red).toBeGreaterThan(300);
  // A replay draws the path on the page.
  await panel.getByRole('button', { name: 'Back to report' }).click();
  await panel.getByRole('button', { name: 'Replay Keyboard' }).click();
  await expect(app.getByText('mouse only')).toBeVisible();
  await app.bringToFront();
  await app.screenshot({ path: 'test-results/page-keyboard.png' });
});

test('reports nothing on the fixed Access page', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/access-fixed');
  await runAll(app, panel, ['Access']);
  await expect(panel.getByRole('region', { name: 'Report' })).not.toContainText('Problem');
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('0 problems in 2 checks');
});

test('finds stray design values, then follows approved ones', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/design');
  await runAll(app, panel, ['Design']);
  await expect(panel.getByText('#787878 (like #777777)')).toBeVisible();
  await expect(panel.getByText('except: 13px (used 1×)')).toBeVisible();
  await expect(panel.getByText('14.4px (close to 14px)')).toBeVisible();
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('0 problems in 3 checks, 3 to look at');

  await panel.bringToFront();
  await panel.getByText('Your design system').click();
  await panel.getByRole('button', { name: 'Use colours from CSS variables' }).click();
  await expect(panel.getByRole('textbox', { name: 'Colours' })).toHaveValue('#1c2430, #f3f5f8, #777777, #ffffff');
  await panel.getByRole('textbox', { name: 'Spacing' }).fill('16px, 24px, 40px, 13px');
  await panel.screenshot({ path: 'test-results/panel-design.png', fullPage: true });
  await panel.getByRole('button', { name: 'Break this page' }).click();
  await app.bringToFront();
  await expect(panel.getByText('1 of 5 colours are not on your list: #787878 (closest #777777).')).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByText('Padding and gaps follow one scale.')).toBeVisible();
});

test('reports nothing on the consistent design page', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/design-fixed');
  await runAll(app, panel, ['Design']);
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('0 problems in 3 checks');
});

/** Saves the report as Playwright tests, runs them, and returns what happened to each. */
async function runExport(panel: Page, name: string) {
  const [file] = await Promise.all([panel.waitForEvent('download'), panel.getByRole('button', { name: 'Save as Playwright tests' }).click()]);
  const dir = resolve('tests', '.exported', name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/page.spec.ts`, await readFile(await file.path(), 'utf8'));
  await writeFile(`${dir}/playwright.config.ts`, 'export default { workers: 2, fullyParallel: true, outputDir: "./out", reporter: "json", use: { channel: "chromium" } };');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PW|PLAYWRIGHT|TEST_)/.test(key)) delete env[key];
  const out = await new Promise<string>((done) => execFile('npx', ['playwright', 'test', '-c', dir], { env, maxBuffer: 1e8 }, (_, stdout) => done(stdout)));
  const { suites } = JSON.parse(out) as { suites: { specs: { title: string; tests: { status: string }[] }[] }[] };
  return Object.fromEntries(suites.flatMap((s) => s.specs.map((x) => [x.title, x.tests[0]!.status])));
}

test('runs a hand-written scenario and AI ideas, and exports tests that agree', async ({ panelFor }) => {
  test.setTimeout(120_000);
  const { app, panel } = await panelFor('/fixed');
  await choose(panel, ['Data']);
  await panel.bringToFront();
  await panel.getByText('Your scenarios').click();
  await panel.getByRole('button', { name: 'New scenario' }).click();
  await expect(panel.getByLabel('Response')).toHaveValue(/Asha Rao/);
  await panel.getByLabel('Name', { exact: true }).fill('Too many requests');
  await panel.getByRole('combobox', { name: 'Status' }).selectOption('429');
  await panel.getByLabel('Response').fill('{ broken');
  await panel.getByRole('button', { name: 'Save scenario' }).click();
  await expect(panel.getByRole('alert')).toContainText('not valid JSON');
  await panel.getByLabel('Response').fill('{ "error": "Slow down" }');
  await panel.screenshot({ path: 'test-results/panel-scenario.png', fullPage: true });
  await panel.getByRole('button', { name: 'Save scenario' }).click();

  await panel.getByRole('button', { name: 'Get ideas from AI' }).click();
  await panel.getByText('Read the prompt').click();
  await expect(panel.locator('pre')).toContainText('"customer": "string"');
  await expect(panel.locator('pre')).not.toContainText('Asha');
  await panel.getByLabel('Paste the reply here').fill('Here are some [ideas]:\n```json\n[{"name":"Orders are missing","status":200,"delay":0,"body":{"total":3}}]\n```\nGood luck!');
  await panel.getByRole('button', { name: 'Add scenarios' }).click();
  await expect(panel.getByRole('button', { name: 'Show Orders are missing' })).toBeVisible();

  await panel.getByRole('button', { name: 'Show Too many requests' }).click();
  await expect(app.getByText('Test data is on: Too many requests')).toBeVisible();
  await app.getByRole('button', { name: 'Reset' }).click();
  await expect(app.getByText('Asha Rao')).toBeVisible();

  await runAll(app, panel);
  // The fixed page handles every failure, but still trusts the list to be there.
  await expect(panel.getByRole('heading', { name: /^Orders are missing: / })).toBeVisible();
  await expect(panel.locator('li[data-status="passed"]').filter({ hasText: 'Too many requests' })).toBeVisible();
  await panel.bringToFront();
  expect(await runExport(panel, 'fixed')).toEqual({
    Empty: 'expected', Error: 'expected', Slow: 'expected', 'Long text': 'expected', 'Logged out': 'expected', 'No permission': 'expected',
    'Too many requests': 'expected', 'Orders are missing': 'unexpected',
  });
});

test('exported tests fail where the page has problems', async ({ panelFor }) => {
  test.setTimeout(120_000);
  const { app, panel } = await panelFor('/orders');
  await runAll(app, panel);
  await panel.bringToFront();
  expect(await runExport(panel, 'orders')).toEqual({
    Empty: 'unexpected', Error: 'unexpected', Slow: 'unexpected', 'Long text': 'unexpected', 'Logged out': 'unexpected', 'No permission': 'unexpected',
  });
});

test('a page that freezes ends the run', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/freeze');
  await runAll(app, panel, ['Data']);
  await expect(panel.getByText('The page stopped responding.')).toBeVisible();
});

test('returns to the right page in apps that route with #', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/hash#/orders');
  await runAll(app, panel, ['Data', 'Access']);
  await expect(panel.getByText('The page sent the user to /hash#/signin.')).toBeVisible();
  // These run after the redirect, so they fail if the page stays on the sign-in route.
  await expect(panel.locator('li[data-status="passed"]').filter({ hasText: 'No permission' })).toBeVisible();
  await expect(app.getByRole('heading', { name: 'Hash orders' })).toBeVisible();
  expect(app.url()).toBe(`${site}/hash#/orders`);
});

test('waits for apps that retry before showing an error', async ({ panelFor }) => {
  const { app, panel } = await panelFor('/retry');
  await runAll(app, panel);
  for (const name of ['Error', 'Logged out', 'No permission']) {
    await expect(panel.locator('li[data-status="passed"]').filter({ has: panel.getByRole('heading', { name, exact: true }) })).toBeVisible();
  }
});
