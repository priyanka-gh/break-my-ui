import { evaluate, keepsReloading, skipReason } from './shared/evaluate.ts';
import { NO_RULES, type DesignRules } from './shared/design.ts';
import {
  allowKey, CONFIG_KEY, designKey, DROP_KEY, FAILURES, routeOf, runKey, savedKey, scenariosKey, stateInfo, STATES,
  type Message, type ModeId, type PageConfig, type Run, type Scenario, type Snapshot, type SavedStorage, type StateId, type StateResult,
} from './shared/types.ts';

class Stopped extends Error {}
class KeepsReloading extends Error {}
class Frozen extends Error {
  constructor() { super('The page stopped responding. Close this tab, open the page again and make sure it still works normally.'); }
}

declare const PAGE_LIMIT_MS: number;

const newToken = () => `${Date.now()}-${crypto.randomUUID()}`;

/** Longer than the longest usual pause between retries, which is 4 seconds. */
const RETRY_GAP_MS = 5000;

/** Keeps runs on pages with many calls to a sensible length. */
const MAX_CALLS = 5;

const active = new Map<number, { stopped: boolean }>();
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// If Chrome shut this worker down mid-run, the saved run would look stuck forever.
const ready = (async () => {
  const stored = await chrome.storage.session.get(null);
  for (const [key, value] of Object.entries(stored)) {
    const run = value as Run;
    if (key.startsWith('run:') && run.status === 'running') {
      await chrome.storage.session.set({ [key]: { ...run, status: 'failed', message: 'The run was interrupted. Reset the page and try again.' } });
    }
  }
})();

async function inPage<A extends unknown[], R>(tabId: number, func: (...args: A) => R, ...args: A): Promise<Awaited<R>> {
  let timer: ReturnType<typeof setTimeout>;
  // A page stuck in an endless loop never answers.
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Frozen()), PAGE_LIMIT_MS); });
  const answer = chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', injectImmediately: true, func, args });
  const [frame] = await Promise.race([answer, limit]).finally(() => clearTimeout(timer));
  return frame!.result as Awaited<R>;
}

const saved = new Map<number, SavedStorage>();

/** Copies the app's storage once, before any test data can reach it. */
async function saveStorage(tabId: number) {
  if (await getSaved(tabId)) return;
  const copy = await inPage(tabId, (own: string[]): SavedStorage => {
    const read = (store: Storage) => Object.fromEntries(Object.keys(store).filter((k) => !own.includes(k)).map((k) => [k, store.getItem(k)!]));
    return { origin: location.origin, url: location.href, local: read(localStorage), session: read(sessionStorage) };
  }, [CONFIG_KEY, DROP_KEY]);
  saved.set(tabId, copy);
  // Also survives this worker being shut down. Held in memory by Chrome, never on disk.
  await chrome.storage.session.set({ [savedKey(tabId)]: copy }).catch(() => {});
}

async function getSaved(tabId: number): Promise<SavedStorage | undefined> {
  return saved.get(tabId) ?? ((await chrome.storage.session.get(savedKey(tabId)))[savedKey(tabId)] as SavedStorage | undefined);
}

async function forgetSaved(tabId: number) {
  saved.delete(tabId);
  await chrome.storage.session.remove(savedKey(tabId));
}

/** Repeats a step that a navigating page can cut off. Only for steps that are safe to repeat. */
async function persist<T>(step: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (attempt === 8 || error instanceof Frozen) throw error;
      await wait(250);
    }
  }
}

/** Ends a reload loop by giving the page normal responses again, still on copied data. */
async function calm(tabId: number, config: PageConfig) {
  const normal = JSON.stringify({ ...config, state: 'baseline' });
  for (let i = 0; i < 40; i++) {
    const state = await inPage(tabId, (key: string, value: string) => {
      sessionStorage.setItem(key, value);
      return window.__breakMyUI?.config?.state;
    }, CONFIG_KEY, normal).catch(() => undefined);
    if (state === 'baseline') break;
    await wait(100);
  }
  await settle(tabId);
}

/** Puts the app's storage back, sets the config and reloads, all in one step. */
async function restart(tabId: number, config: PageConfig | null) {
  const copy = (await getSaved(tabId)) ?? null;
  await persist(() => inPage(tabId, (configKey: string, dropKey: string, value: string | null, original: SavedStorage | null) => {
    if (original && original.origin === location.origin) {
      const restore = (store: Storage, items: Record<string, string>) => {
        for (const key of Object.keys(store)) if (!(key in items)) store.removeItem(key);
        for (const [key, item] of Object.entries(items)) if (store.getItem(key) !== item) store.setItem(key, item);
      };
      restore(localStorage, original.local);
      restore(sessionStorage, original.session);
    }
    if (value === null) sessionStorage.removeItem(configKey);
    else sessionStorage.setItem(configKey, value);
    const finished = window.__breakMyUI?.token;
    if (finished) sessionStorage.setItem(dropKey, finished);
    // The page is about to go: stop it saving test data on its way out.
    Storage.prototype.setItem = Storage.prototype.removeItem = Storage.prototype.clear = () => {};
    // A test may have redirected, so always go back to the page being tested.
    // Setting the address first also covers apps that keep their route after a #.
    if (original && original.origin === location.origin && original.url !== location.href) History.prototype.replaceState.call(history, null, '', original.url);
    location.reload();
  }, CONFIG_KEY, DROP_KEY, config && JSON.stringify(config), copy));
}

/**
 * Reloads with a config and resolves once that exact load has started.
 * Returns the names of databases that were too large to copy.
 */
async function load(tabId: number, config: PageConfig): Promise<string[]> {
  const empty = (await persist(() => inPage(tabId, (token: string) => window.__breakMyUI!.copyDatabases(token), config.token))) ?? [];
  await restart(tabId, config);
  for (let i = 0; i < 100; i++) {
    await wait(100);
    const token = await inPage(tabId, () => window.__breakMyUI?.token).catch(() => undefined);
    if (token === config.token) return empty;
  }
  throw new Error('The page did not reload in time. Is your local server running?');
}

async function settle(tabId: number): Promise<Snapshot> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const snap = await inPage(tabId, () => window.__breakMyUI!.settle());
      if (snap) return snap;
    } catch (error) {
      if (error instanceof Frozen) throw error;
      // The page navigated while we were watching it: look at where it landed.
    }
    await wait(500);
  }
  throw new KeepsReloading('This page keeps reloading or redirecting, so it could not be checked.');
}

async function screenshot(tabId: number): Promise<string | undefined> {
  try {
    const tab = await chrome.tabs.get(tabId);
    // Capture photographs whichever tab is in front, so never do it for another one.
    if (!tab.active) return undefined;
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 });
  } catch {
    return undefined;
  }
}

const allowedWrites = async (origin: string): Promise<string[]> => {
  const key = allowKey(origin);
  return ((await chrome.storage.local.get(key))[key] as string[] | undefined) ?? [];
};

const designRules = async (origin: string): Promise<DesignRules> => {
  const key = designKey(origin);
  return { ...NO_RULES, ...((await chrome.storage.local.get(key))[key] as DesignRules | undefined) };
};

const scenariosFor = async (origin: string, path: string): Promise<Scenario[]> => {
  const key = scenariosKey(origin);
  return (((await chrome.storage.local.get(key))[key] as Scenario[] | undefined) ?? []).filter((s) => s.path === path);
};

async function runChecks(tabId: number, modes: ModeId[], only?: string[]) {
  if (active.has(tabId)) return;
  const control = { stopped: false };
  active.set(tabId, control);

  const run: Run = {
    status: 'running', origin: '', path: '', url: '', step: 0, total: STATES.length, current: 'Loading the normal page', message: '',
    screenshotsMissing: false, calls: [], targets: [], longKeys: [], baseIndicators: 0, results: [], blocked: [],
  };
  const save = () => chrome.storage.session.set({ [runKey(tabId)]: run });
  const guard = () => { if (control.stopped) throw new Stopped(); };

  let frozen = false;
  try {
    const url = await inPage(tabId, () => location.href);
    Object.assign(run, { origin: new URL(url).origin, path: routeOf(new URL(url)), url });
    await save();
    const allowWrites = await allowedWrites(run.origin);
    const design = await designRules(run.origin);
    const config = (state: PageConfig['state'], targets: string[]): PageConfig => ({
      token: newToken(), state, targets, longKeys: run.longKeys, allowWrites, design, baseIndicators: run.baseIndicators,
    });

    await saveStorage(tabId);
    const expected = await inPage(tabId, () => window.__breakMyUI!.peek().calls.map((c) => c.key)).catch(() => []);
    const tooLarge = await load(tabId, config('baseline', expected));
    const base = await settle(tabId);
    guard();
    run.blocked = base.blocked;
    const working = base.calls.filter((c) => c.status >= 200 && c.status < 300);
    run.calls = working;
    run.targets = working.map((c) => c.key).filter((k) => !only || only.includes(k));
    run.longKeys = base.longKeys;
    run.baseIndicators = base.indicators;
    const notes: string[] = [];
    if (!run.targets.length && modes.includes('data')) {
      const reason = base.calls.length
        ? 'The API calls on this page are already failing. Get the normal page working, then try again.'
        : 'This page made no JSON GET calls from the browser. Data loaded on the server or through GraphQL is not supported yet.';
      if (modes.every((m) => m === 'data')) {
        run.status = 'nocalls';
        run.message = reason;
        return;
      }
      notes.push(`Data checks were skipped. ${reason}`);
    }
    run.baselineShot = await screenshot(tabId);
    run.screenshotsMissing = !run.baselineShot;

    // One call at a time, or the first failure on the page hides all the others.
    const plan: { state: StateId; name: string; targets: string[]; scenario?: Scenario }[] = [];
    for (const { id: state, name, mode } of STATES) {
      if (!modes.includes(mode)) continue;
      if (state === 'scenario') {
        for (const s of await scenariosFor(run.origin, run.path)) if (run.targets.includes(s.call)) plan.push({ state, name: s.name, targets: [s.call], scenario: s });
        continue;
      }
      if (mode === 'input' && !base.forms) continue;
      if (mode !== 'data') {
        plan.push({ state, name, targets: [] });
        continue;
      }
      if (!run.targets.length) continue;
      const each = state === 'empty' ? working.filter((c) => c.hasItems && run.targets.includes(c.key)).map((c) => c.key) : run.targets;
      if (state === 'long' || state === 'loggedout' || each.length < 2) plan.push({ state, name, targets: each.length ? each : run.targets });
      else plan.push(...each.slice(0, MAX_CALLS).map((key) => ({ state, name, targets: [key] })));
    }
    run.total = plan.length;
    if (tooLarge.length) notes.push(`These databases were too large to copy, so the app started with them empty: ${tooLarge.join(', ')}.`);
    if (modes.includes('input') && !base.forms) notes.push('Input checks were skipped, because no form was visible when the page loaded.');
    if (modes.includes('data') && run.targets.length > MAX_CALLS) notes.push( `This page makes ${run.targets.length} calls. Only the first ${MAX_CALLS} were tested one by one; pick a call above to test another.`);
    run.message = notes.join(' ');

    for (const { state, name, targets, scenario } of plan) {
      guard();
      run.step++;
      run.current = targets.length === 1 && run.targets.length > 1 ? `${name}, ${new URL(targets[0]!).pathname}` : name;
      await save();
      const id = `${state} ${scenario?.id ?? targets.join(' ')}`;
      const own = scenario && { name, scenario };
      const reason = skipReason(state, base, targets);
      if (reason) {
        run.results.push({ id, state, ...own, targets, status: 'skipped', problems: [], errors: [], note: reason });
        continue;
      }
      const current = { ...config(state, targets), scenario };
      await load(tabId, current);
      let snap = await settle(tabId).catch((error) => {
        if (error instanceof KeepsReloading) return null;
        throw error;
      });
      guard();
      if (!snap) {
        run.results.push({ id, ...own, targets, ...keepsReloading(state) });
        await calm(tabId, current);
        continue;
      }
      const failing = scenario ? scenario.status >= 400 : !!FAILURES[state];
      let verdict = evaluate(state, base, snap, failing);
      // Data libraries often retry a failed call for several seconds before they
      // tell the user, and may then show the message only briefly.
      for (let i = 0; i < 30 && failing && verdict.status !== 'passed' && snap.hits && snap.sinceHit < RETRY_GAP_MS; i++) {
        await wait(400);
        guard();
        snap = await inPage(tabId, () => window.__breakMyUI!.peek()).catch(() => settle(tabId));
        verdict = evaluate(state, base, snap, failing);
      }
      const result: StateResult = { id, ...own, targets, ...verdict, screenshot: await screenshot(tabId) };
      run.results.push(result);
      // What a form tried to send is a finding, not a call to consider allowing.
      run.blocked = [...new Set([...run.blocked, ...snap.blocked])];
      await save();
    }
    run.status = 'done';
  } catch (error) {
    frozen = error instanceof Frozen;
    run.status = error instanceof Stopped ? 'stopped' : 'failed';
    run.message = error instanceof Stopped ? 'You stopped this run.' : error instanceof Error ? error.message : String(error);
  } finally {
    // A frozen page cannot be reset, and trying would only wait again.
    if (!frozen) await reset(tabId).catch(() => {
      run.message = `${run.message} The page could not be put back to normal. Click Reset on the page before you use it.`.trim();
    });
    await save();
    active.delete(tabId);
  }
}

async function reset(tabId: number) {
  await restart(tabId, null);
  await forgetSaved(tabId);
}

async function apply(tabId: number, state: StateId, targets: string[], longKeys: string[], baseIndicators: number, scenario?: Scenario) {
  if (active.has(tabId)) return;
  const origin = await inPage(tabId, () => location.origin);
  await saveStorage(tabId);
  await load(tabId, { token: newToken(), state, targets, longKeys, baseIndicators, scenario, allowWrites: await allowedWrites(origin), design: await designRules(origin) });
}

async function register(pattern: string) {
  const id = `site:${pattern}`;
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (existing.length) return;
  await chrome.scripting.registerContentScripts([{ id, matches: [pattern], js: ['page.js'], runAt: 'document_start', world: 'MAIN' }]);
}

async function handle(message: Message) {
  await ready;
  switch (message.type) {
    case 'run': return runChecks(message.tabId, message.modes, message.targets);
    case 'stop': {
      const control = active.get(message.tabId);
      if (control) control.stopped = true;
      return;
    }
    case 'apply': return apply(message.tabId, message.state, message.targets, message.longKeys, message.baseIndicators, message.scenario);
    case 'reset': return active.has(message.tabId) ? undefined : reset(message.tabId);
    case 'register': return register(message.pattern);
  }
}

chrome.runtime.onMessage.addListener((message: Message, _sender, reply) => {
  handle(message).then(
    () => reply({ ok: true }),
    (error) => reply({ ok: false, error: `${message.type === 'apply' ? `Could not show ${stateInfo(message.state).name}. ` : ''}${error?.message ?? error}` }),
  );
  return true;
});

// Opening from the icon click (rather than automatically) is what grants
// activeTab, which Chrome requires for screenshots.
chrome.action.onClicked.addListener((tab) => {
  void chrome.sidePanel.open({ windowId: tab.windowId });
});

// The banner's own Reset button cannot reach the saved storage, so finish the job here.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'complete') return;
  await ready;
  if (active.has(tabId)) return;
  const copy = await getSaved(tabId);
  if (!copy) return;
  const place = await inPage(tabId, () => ({ origin: location.origin, testing: !!window.__breakMyUI?.config })).catch(() => null);
  if (place && place.origin === copy.origin && !place.testing && !active.has(tabId)) await reset(tabId).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(runKey(tabId));
  void forgetSaved(tabId);
});
