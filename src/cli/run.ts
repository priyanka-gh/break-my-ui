import type { Browser, BrowserContext, Page } from 'playwright-core';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NO_RULES } from '../shared/design.ts';
import { keepsReloading, skipReason } from '../shared/evaluate.ts';
import { judge, noCallsReason, planChecks, readBaseline, type Check } from '../shared/plan.ts';
import { CONFIG_KEY, FAILURES, routeOf, type ModeId, type PageConfig, type Run, type Snapshot, type StateResult } from '../shared/types.ts';
import { close, contextOptions, openContext, openPage, Stop, TooSlow, within, type Login } from './browser.ts';

class KeepsReloading extends Error {}

export interface Options {
  url: string;
  modes: ModeId[];
  /** Paths or full addresses of the calls to change. Empty means all. */
  calls: string[];
  /** Write calls to let through, as "POST /path". */
  allow: string[];
  login: Login | null;
  parallel: number;
  limitMs: number;
  /** How to test a call that was left out. */
  howToPick?: string;
  onProgress: (run: Run) => void;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const SIGN_IN_PAGE = /(log|sign)[-_]?in\b|\/auth\b|\/sso\b/i;

export async function runPage(browser: Browser, options: Options): Promise<Run> {
  const { modes, login, limitMs } = options;
  const script = await readFile(new URL('./page.js', import.meta.url), 'utf8');
  const asked = new URL(options.url);
  const run: Run = {
    status: 'running', origin: asked.origin, path: routeOf(asked), url: options.url, step: 0, total: 0, current: 'Loading the normal page', message: '',
    screenshotsMissing: false, calls: [], targets: [], longKeys: [], baseIndicators: 0, results: [], blocked: [],
  };
  const allowWrites = options.allow.map((entry) => {
    const [method = '', path = ''] = entry.trim().split(/\s+/);
    const url = URL.canParse(path, asked.origin) && path ? new URL(path, asked.origin) : null;
    if (!url || !/^[a-z]+$/i.test(method)) throw new Stop(`--allow needs a method and a path, such as --allow "POST /api/graphql". Got: ${entry}`);
    return `${method.toUpperCase()} ${url.origin}${url.pathname}`;
  });
  const config = (state: PageConfig['state'], targets: string[]): PageConfig => ({
    token: `${Date.now()}-${randomUUID()}`, state, targets, longKeys: run.longKeys, allowWrites, design: NO_RULES, baseIndicators: run.baseIndicators, isolated: true,
  });

  /** Opens the page in a session of its own, which is thrown away afterwards. */
  async function visit<T>(settings: PageConfig, work: (page: Page, snap: Snapshot) => Promise<T>): Promise<T> {
    const context = await openContext(browser, contextOptions(asked.origin, login));
    try {
      await prepare(context, settings, run.origin, script, login);
      const page = await openPage(context);
      await open(page, run.url);
      return await work(page, await settle(page, limitMs));
    } finally {
      await close(context);
    }
  }

  // The first visit finds the calls to wait for, and gives a development server time to build the page.
  const first = await visit(config('baseline', []), async (page, snap) => {
    for (let i = 0; i < 2 && !snap.calls.length; i++) {
      await wait(1500);
      snap = await settle(page, limitMs);
    }
    return { snap, url: page.url() };
  }).catch(explain);
  const landed = new URL(first.url);
  const moved = landed.origin !== asked.origin || routeOf(landed) !== routeOf(asked);
  if (moved && !SIGN_IN_PAGE.test(asked.href) && (SIGN_IN_PAGE.test(landed.origin + routeOf(landed)) || landed.hostname.replace(/^www\./, '') !== asked.hostname.replace(/^www\./, ''))) {
    throw new Stop(`The page sent the browser to ${landed.origin}${routeOf(landed)}. ${login ? 'Your saved login may have expired. Log in again' : 'If it needs you to be logged in, log in first'}.`, true);
  }
  Object.assign(run, { origin: landed.origin, path: routeOf(landed), url: first.url });

  const base = await visit(config('baseline', first.snap.calls.map((c) => c.key)), async (page, snap) => {
    run.baselineShot = await screenshot(page);
    return snap;
  }).catch(explain);
  const wanted = options.calls.map((c) => { const u = new URL(c, run.origin); return u.origin + u.pathname; });
  const unknown = wanted.find((key) => !base.calls.some((c) => c.key === key));
  if (unknown) throw new Stop(`The page did not call ${unknown}. It called:\n${base.calls.map((c) => `  ${new URL(c.key).pathname}`).join('\n') || '  nothing'}`);
  readBaseline(run, base, wanted.length ? (key) => wanted.includes(key) : undefined);
  if (!run.targets.length && modes.every((m) => m === 'data')) {
    run.status = 'nocalls';
    run.message = noCallsReason(base);
    return run;
  }
  const { plan, notes } = planChecks(run, base, modes, [], options.howToPick ?? 'use --call to test another');
  if (moved) notes.unshift(`The page moved to ${run.path}, so that is what was tested.`);
  if (base.calls.some((c) => c.status === 401) && !login) notes.push(`Some calls were refused because nobody is logged in. To log in: npx breakmyui login ${options.url}`);
  run.message = notes.join(' ');
  run.total = plan.length;
  options.onProgress(run);

  async function check({ state, name, targets }: Check): Promise<StateResult> {
    const about = { id: `${state} ${targets.join(' ')}`, state, name, targets };
    const reason = skipReason(state, base, targets);
    if (reason) return { ...about, status: 'skipped', problems: [], errors: [], note: reason };
    try {
      return await visit(config(state, targets), async (page, snap) => {
        const { verdict, snap: last } = await judge(state, base, snap, !!FAILURES[state], () =>
          within(limitMs, page.evaluate(() => window.__breakMyUI!.peek())).catch((error) => { if (error instanceof TooSlow) throw error; return settle(page, limitMs); }));
        run.blocked = [...new Set([...run.blocked, ...last.blocked])];
        return { ...about, ...verdict, screenshot: await screenshot(page) };
      });
    } catch (error) {
      if (error instanceof KeepsReloading) return { ...about, ...keepsReloading(state) };
      if (error instanceof TooSlow) {
        return { ...about, status: 'problem', errors: [], note: '', problems: [{ severity: 'problem', title: 'Page stops responding', detail: `The page did not answer for ${Math.round(limitMs / 1000)} seconds.`, expected: 'Look for a loop that never ends when it gets this data.' }] };
      }
      if (error instanceof Stop) throw error;
      if (!browser.isConnected()) throw new Stop('The browser closed before the checks were finished.');
      return { ...about, status: 'skipped', problems: [], errors: [], note: `This check could not finish. ${String((error as Error).message).split('\n')[0]}` };
    }
  }

  // Every check has its own session, so they cannot affect each other.
  const results: StateResult[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(options.parallel, plan.length) }, async () => {
    while (next < plan.length) {
      const at = next++;
      results[at] = await check(plan[at]!);
      run.step++;
      run.results = results.filter(Boolean);
      options.onProgress(run);
    }
  }));
  run.results = results;
  run.screenshotsMissing = !run.baselineShot;
  run.status = 'done';
  return run;
}

/** Opens one result in a window, for a person to look at. */
export async function showLive(browser: Browser, run: Run, result: StateResult, login: Login | null, onClose: () => void) {
  const script = await readFile(new URL('./page.js', import.meta.url), 'utf8');
  const context = await openContext(browser, { ...contextOptions(run.origin, login), viewport: null });
  const settings: PageConfig = {
    token: `${Date.now()}-${randomUUID()}`, state: result.state, targets: result.targets, longKeys: run.longKeys, allowWrites: [], design: NO_RULES, baseIndicators: run.baseIndicators, isolated: true,
  };
  await prepare(context, settings, run.origin, script, login);
  const page = await openPage(context);
  page.once('close', onClose);
  await open(page, run.url);
  await page.bringToFront();
}

function explain(error: unknown): never {
  if (error instanceof TooSlow) throw new Stop('The page stopped responding before any test data was used.');
  if (error instanceof KeepsReloading) throw new Stop('The normal page keeps reloading or redirecting, so it could not be checked.');
  throw error;
}

async function prepare(context: BrowserContext, settings: PageConfig, origin: string, script: string, login: Login | null) {
  await context.addInitScript(({ key, value, origin, session }) => {
    if (window !== window.top || location.origin !== origin) return;
    try {
      // Only once: an app that logs itself out must stay logged out.
      if (session && !window.name.includes('breakmyui')) {
        window.name += 'breakmyui';
        for (const [name, item] of Object.entries(session)) sessionStorage.setItem(name, item);
      }
      sessionStorage.setItem(key, value);
    } catch {
      // Storage is blocked, so the page is only watched.
    }
  }, { key: CONFIG_KEY, value: JSON.stringify(settings), origin, session: login?.origin === origin ? login.session : null });
  await context.addInitScript({ content: `if (window === window.top) {\n${script}\n}` });
}

async function open(page: Page, url: string) {
  try {
    const response = await page.goto(url, { waitUntil: 'commit', timeout: 60_000 });
    if (response && response.status() >= 500) throw new Stop(`${url} returned an error (${response.status()}). Get the normal page working, then try again.`);
  } catch (error) {
    if (error instanceof Stop) throw error;
    const text = String((error as Error).message);
    if (/ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS/.test(text)) throw new Stop(`Could not open ${url}. Is your server running?`);
    // A page that redirects at once cuts off its own first load.
    if (/ERR_ABORTED|interrupted by another navigation/.test(text)) return;
    throw new Stop(`Could not open ${url}. ${text.split('\n')[0]!.replace(/^page\.goto: /, '')}`);
  }
}

async function settle(page: Page, limitMs: number): Promise<Snapshot> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const snap = await within(limitMs, page.evaluate(() => window.__breakMyUI!.settle()));
      if (snap) return snap;
    } catch (error) {
      if (error instanceof TooSlow || page.isClosed()) throw error;
      // The page navigated while we were watching it: look at where it landed.
    }
    await wait(500);
  }
  throw new KeepsReloading();
}

async function screenshot(page: Page): Promise<string | undefined> {
  try {
    return `data:image/jpeg;base64,${(await page.screenshot({ type: 'jpeg', quality: 65, timeout: 10_000 })).toString('base64')}`;
  } catch {
    return undefined;
  }
}
