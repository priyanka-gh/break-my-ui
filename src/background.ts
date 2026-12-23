import { evaluate, skipReason } from './shared/evaluate.ts';
import {
  allowKey, CONFIG_KEY, runKey, savedKey, stateInfo, STATES,
  type Message, type PageConfig, type Run, type Snapshot, type SavedStorage, type StateId, type StateResult,
} from './shared/types.ts';

class Stopped extends Error {}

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
  const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', injectImmediately: true, func, args });
  return frame!.result as Awaited<R>;
}

const saved = new Map<number, SavedStorage>();

/** Copies the app's storage once, before any test data can reach it. */
async function saveStorage(tabId: number) {
  if (await getSaved(tabId)) return;
  const copy = await inPage(tabId, (configKey: string): SavedStorage => {
    const read = (store: Storage) => Object.fromEntries(Object.keys(store).filter((k) => k !== configKey).map((k) => [k, store.getItem(k)!]));
    return { origin: location.origin, local: read(localStorage), session: read(sessionStorage) };
  }, CONFIG_KEY);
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

/** Puts the app's storage back, sets the config and reloads, all in one step. */
async function restart(tabId: number, config: PageConfig | null) {
  const copy = (await getSaved(tabId)) ?? null;
  await inPage(tabId, (configKey: string, value: string | null, original: SavedStorage | null) => {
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
    // The page is about to go: stop it saving test data on its way out.
    Storage.prototype.setItem = Storage.prototype.removeItem = Storage.prototype.clear = () => {};
    location.reload();
  }, CONFIG_KEY, config && JSON.stringify(config), copy);
}

/** Reloads with a config and resolves once that exact load has started. */
async function load(tabId: number, config: PageConfig) {
  await restart(tabId, config);
  for (let i = 0; i < 100; i++) {
    await wait(100);
    const token = await inPage(tabId, () => window.__breakMyUI?.token).catch(() => undefined);
    if (token === config.token) return;
  }
  throw new Error('The page did not reload in time. Is your local server running?');
}

async function settle(tabId: number): Promise<Snapshot> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const snap = await inPage(tabId, () => window.__breakMyUI!.settle());
      if (snap) return snap;
    } catch {
      // The page navigated while we were watching it: look at where it landed.
    }
    await wait(500);
  }
  throw new Error('The page kept navigating away, so it could not be checked.');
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

async function runChecks(tabId: number, only?: string[]) {
  if (active.has(tabId)) return;
  const control = { stopped: false };
  active.set(tabId, control);

  const run: Run = {
    status: 'running', origin: '', path: '', step: 0, total: STATES.length, current: 'Loading the normal page', message: '',
    screenshotsMissing: false, calls: [], targets: [], longKeys: [], baseIndicators: 0, results: [], blocked: [],
  };
  const save = () => chrome.storage.session.set({ [runKey(tabId)]: run });
  const guard = () => { if (control.stopped) throw new Stopped(); };

  try {
    const place = await inPage(tabId, () => ({ origin: location.origin, path: location.pathname }));
    Object.assign(run, place);
    await save();
    const allowWrites = await allowedWrites(run.origin);
    const config = (state: PageConfig['state'], targets: string[]): PageConfig => ({
      token: crypto.randomUUID(), state, targets, longKeys: run.longKeys, allowWrites, baseIndicators: run.baseIndicators,
    });

    await saveStorage(tabId);
    await load(tabId, config('baseline', []));
    const base = await settle(tabId);
    guard();
    run.blocked = base.blocked;
    const working = base.calls.filter((c) => c.status >= 200 && c.status < 300);
    run.calls = working;
    run.targets = working.map((c) => c.key).filter((k) => !only || only.includes(k));
    run.longKeys = base.longKeys;
    run.baseIndicators = base.indicators;
    if (!run.targets.length) {
      run.status = 'nocalls';
      run.message = base.calls.length
        ? 'The API calls on this page are already failing. Get the normal page working, then try again.'
        : 'This page made no JSON GET calls from the browser. Data loaded on the server or through GraphQL is not supported yet.';
      return;
    }
    run.baselineShot = await screenshot(tabId);
    run.screenshotsMissing = !run.baselineShot;

    // One call at a time, or the first failure on the page hides all the others.
    const plan: { state: StateId; name: string; targets: string[] }[] = [];
    for (const { id: state, name } of STATES) {
      const each = state === 'empty' ? working.filter((c) => c.hasItems && run.targets.includes(c.key)).map((c) => c.key) : run.targets;
      if (state === 'long' || each.length < 2) plan.push({ state, name, targets: each.length ? each : run.targets });
      else plan.push(...each.slice(0, MAX_CALLS).map((key) => ({ state, name, targets: [key] })));
    }
    run.total = plan.length;
    if (run.targets.length > MAX_CALLS) run.message = `This page makes ${run.targets.length} calls. Only the first ${MAX_CALLS} were tested one by one; pick a call above to test another.`;

    for (const { state, name, targets } of plan) {
      guard();
      run.step++;
      run.current = targets.length === 1 && run.targets.length > 1 ? `${name}, ${new URL(targets[0]!).pathname}` : name;
      await save();
      const id = `${state} ${targets.join(' ')}`;
      const reason = skipReason(state, base, targets);
      if (reason) {
        run.results.push({ id, state, targets, status: 'skipped', problems: [], errors: [], note: reason });
        continue;
      }
      await load(tabId, config(state, targets));
      const snap = await settle(tabId);
      guard();
      const result: StateResult = { id, targets, ...evaluate(state, base, snap), screenshot: await screenshot(tabId) };
      run.results.push(result);
      run.blocked = [...new Set([...run.blocked, ...snap.blocked])];
      await save();
    }
    run.status = 'done';
  } catch (error) {
    run.status = error instanceof Stopped ? 'stopped' : 'failed';
    run.message = error instanceof Stopped ? 'You stopped this run.' : error instanceof Error ? error.message : String(error);
  } finally {
    await reset(tabId).catch(() => {});
    await save();
    active.delete(tabId);
  }
}

async function reset(tabId: number) {
  await restart(tabId, null);
  await forgetSaved(tabId);
}

async function apply(tabId: number, state: StateId, targets: string[], longKeys: string[], baseIndicators: number) {
  if (active.has(tabId)) return;
  const origin = await inPage(tabId, () => location.origin);
  await saveStorage(tabId);
  await load(tabId, { token: crypto.randomUUID(), state, targets, longKeys, baseIndicators, allowWrites: await allowedWrites(origin) });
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
    case 'run': return runChecks(message.tabId, message.targets);
    case 'stop': {
      const control = active.get(message.tabId);
      if (control) control.stopped = true;
      return;
    }
    case 'apply': return apply(message.tabId, message.state, message.targets, message.longKeys, message.baseIndicators);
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
