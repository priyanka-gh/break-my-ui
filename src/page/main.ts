import { emptyLists, hasItems, lengthen, LONG_WORD, shapeOf, visibleTextKeys } from '../shared/mutate.ts';
import { isLoadingLine } from '../shared/evaluate.ts';
import { askForOtherLanguage, findOverflow, flipPage, lengthenPage, pageText } from './language.ts';
import { findForms, typedHtmlRan, useForms } from './forms.ts';
import { checkKeyboard, checkNames, watchClicks } from './access.ts';
import { checkColours, checkSpacing, checkType, colourVariables } from './design.ts';
import { copyDatabases, dropCopies, useCopies } from './databases.ts';
import { CONFIG_KEY, DROP_KEY, FAILURES, routeOf, stateInfo, type Call, type Findings, type Flip, type FormResult, type Overflow, type PageConfig, type Snapshot, type StateId } from '../shared/types.ts';

declare global {
  interface Window {
    __breakMyUI?: { token: string; config: PageConfig | null; peek(): Snapshot; settle(): Promise<Snapshot>; copyDatabases(token: string): Promise<string[]>; colourVariables(): string[]; body(key: string): string };
  }
}

const SLOW_MS = 5000;
const SLOW_LOOK_MS = 1500;
/** A form's request stays unanswered while the form is being judged. */
const HOLD_MS = 10_000;
const DEV_TOOLING = /\/(@vite|@react-refresh|@id|@fs|_next|__[^/]*|sockjs-node)(\/|$)|hot-update\.json$/;

function install() {
  let config: PageConfig | null = null;
  try {
    config = JSON.parse(sessionStorage.getItem(CONFIG_KEY) ?? 'null');
  } catch {
    // Storage is blocked or damaged: only observe.
  }

  if (config?.state === 'keyboard') watchClicks();
  try {
    if (config && !config.isolated) useCopies(config.token);
    if (config?.state === 'language') askForOtherLanguage();
    const drop = sessionStorage.getItem(DROP_KEY);
    sessionStorage.removeItem(DROP_KEY);
    void dropCopies(drop).catch(() => {});
  } catch {
    // Storage is blocked, so the app cannot save anything either.
  }

  const calls = new Map<string, Call>();
  const bodies = new Map<string, unknown>();
  const errors: string[] = [];
  const blocked = new Set<string>();
  let hits = 0;
  let pending = 0;
  let firstHitAt = 0;
  let lastHitAt = 0;
  let lastChange = performance.now();

  const seen = new Set<string>();
  const touch = () => { lastChange = performance.now(); };
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  // ---- Requests ----

  const parse = (raw: string) => {
    const url = new URL(raw, document.baseURI);
    return { key: url.origin + url.pathname, ignore: !/^https?:$/.test(url.protocol) || DEV_TOOLING.test(url.pathname) };
  };
  const isWrite = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method);
  // From the moment a form is touched, nothing may be sent, not even allowed calls.
  let usingForms = false;
  const sent: { key: string; native: boolean }[] = [];
  const mustBlock = (method: string, key: string) => {
    if (!config || !isWrite(method)) return false;
    if (usingForms) {
      sent.push({ key: `${method} ${key}`, native: false });
      return true;
    }
    if (config.allowWrites.includes(`${method} ${key}`)) return false;
    blocked.add(`${method} ${key}`);
    return true;
  };
  const stateFor = (method: string, key: string) => {
    if (!config || config.state === 'baseline' || method !== 'GET' || !config.targets.includes(key)) return null;
    hits++;
    lastHitAt = performance.now();
    firstHitAt ||= lastHitAt;
    return config.state;
  };
  const change = (json: unknown) => {
    if (config?.state === 'empty') return emptyLists(json);
    if (config?.state === 'long') return lengthen(json, new Set(config.longKeys));
    return json;
  };
  const record = (method: string, key: string, status: number, json: unknown) => {
    if (method !== 'GET') return;
    calls.set(key, { key, method, status, hasItems: hasItems(json), shape: shapeOf(json) });
    bodies.set(key, json);
  };
  const start = () => { pending++; touch(); };
  const finish = () => { pending--; touch(); };

  const failure = config && config.state !== 'baseline' ? FAILURES[config.state] : undefined;
  const FAILED = JSON.stringify({ error: failure?.text, message: 'Simulated by BreakMyUI' });
  const BLOCKED = JSON.stringify({ error: 'Blocked by BreakMyUI while test data is on' });

  const written = config?.scenario;

  const realFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
    const request = input instanceof Request ? input : null;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    let info: ReturnType<typeof parse>;
    try {
      info = parse(request ? request.url : String(input));
    } catch {
      return realFetch.call(window, input, init);
    }
    if (info.ignore) return realFetch.call(window, input, init);

    const { key } = info;
    seen.add(key);
    const fake = (status: number, statusText: string, body: string) =>
      new Response(body, { status, statusText, headers: { 'content-type': 'application/json' } });
    start();
    try {
      if (mustBlock(method, key)) {
        if (usingForms) await wait(HOLD_MS);
        return fake(403, 'Forbidden', BLOCKED);
      }
      const state = stateFor(method, key);
      if (state && failure) return fake(failure.status, failure.text, FAILED);
      if (state === 'scenario' && written) {
        await wait(written.delay * 1000);
        return fake(written.status, '', written.body);
      }
      if (state === 'slow') {
        const signal = init?.signal ?? request?.signal;
        await new Promise<void>((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason);
          const timer = setTimeout(resolve, SLOW_MS);
          signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
      }
      const response = await realFetch.call(window, input, init);
      if (method !== 'GET' || !/json/i.test(response.headers.get('content-type') ?? '')) return response;
      let json: unknown;
      try {
        json = await response.clone().json();
      } catch {
        return response;
      }
      record(method, key, response.status, json);
      if (!response.ok || (state !== 'empty' && state !== 'long')) return response;
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      const changed = new Response(JSON.stringify(change(json)), { status: response.status, statusText: response.statusText, headers });
      Object.defineProperty(changed, 'url', { value: response.url });
      return changed;
    } finally {
      finish();
    }
  };

  const xhr = XMLHttpRequest.prototype;
  const realOpen = xhr.open;
  const realSend = xhr.send;
  const realText = Object.getOwnPropertyDescriptor(xhr, 'responseText')!.get!;
  const realResponse = Object.getOwnPropertyDescriptor(xhr, 'response')!.get!;
  const opened = new WeakMap<XMLHttpRequest, { method: string; key: string; async: boolean } | null>();

  xhr.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
    try {
      const info = parse(String(url));
      opened.set(this, info.ignore ? null : { method: method.toUpperCase(), key: info.key, async: rest[0] !== false });
    } catch {
      opened.set(this, null);
    }
    // Remove anything a previous use of this object overrode.
    for (const p of ['readyState', 'status', 'statusText', 'responseText', 'response', 'getAllResponseHeaders', 'getResponseHeader']) delete (this as any)[p];
    return (realOpen as any).call(this, method, url, ...rest);
  };

  const override = (target: XMLHttpRequest, values: Record<string, () => unknown>) => {
    for (const [name, get] of Object.entries(values)) Object.defineProperty(target, name, { configurable: true, get });
  };
  const fakeXhr = (target: XMLHttpRequest, status: number, statusText: string, body: string) => {
    override(target, {
      readyState: () => 4,
      status: () => status,
      statusText: () => statusText,
      responseText: () => body,
      response: () => (target.responseType === 'json' ? JSON.parse(body) : body),
      getAllResponseHeaders: () => () => 'content-type: application/json\r\n',
      getResponseHeader: () => (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
    });
    for (const type of ['readystatechange', 'load', 'loadend']) {
      target.dispatchEvent(type === 'readystatechange' ? new Event(type) : new ProgressEvent(type));
    }
  };

  xhr.send = function (this: XMLHttpRequest, body?: any) {
    const info = opened.get(this);
    if (!info) return realSend.call(this, body);
    const { method, key } = info;
    seen.add(key);
    const later = (run: () => void) => (info.async ? void setTimeout(run) : run());

    if (mustBlock(method, key)) {
      const answer = () => fakeXhr(this, 403, 'Forbidden', BLOCKED);
      return usingForms && info.async ? void setTimeout(answer, HOLD_MS) : later(answer);
    }
    const state = stateFor(method, key);
    start();
    if (state && failure) return later(() => { fakeXhr(this, failure.status, failure.text, FAILED); finish(); });
    if (state === 'scenario' && written) {
      const answer = () => { fakeXhr(this, written.status, '', written.body); finish(); };
      return info.async ? void setTimeout(answer, written.delay * 1000) : answer();
    }

    let ended = false;
    const end = () => { if (!ended) { ended = true; finish(); } };
    const json = () => {
      const raw = realResponse.call(this);
      return this.responseType === 'json' ? raw : JSON.parse(realText.call(this));
    };
    const readable = () => this.responseType === '' || this.responseType === 'text' || this.responseType === 'json';
    this.addEventListener('loadend', () => {
      try {
        if (readable() && this.status && /json/i.test(this.getResponseHeader('content-type') ?? '')) record(method, key, this.status, json());
      } catch {
        // Not JSON after all.
      }
      end();
    }, { once: true });

    if (state === 'empty' || state === 'long') {
      const changed = () => {
        if (this.readyState !== 4 || this.status < 200 || this.status >= 300) return null;
        try {
          return { value: change(json()) };
        } catch {
          return null;
        }
      };
      if (readable() && this.responseType !== 'json') {
        override(this, { responseText: () => { const c = changed(); return c ? JSON.stringify(c.value) : realText.call(this); } });
      }
      if (readable()) {
        override(this, {
          response: () => {
            const c = changed();
            if (!c) return realResponse.call(this);
            return this.responseType === 'json' ? c.value : JSON.stringify(c.value);
          },
        });
      }
    }
    if (state === 'slow' && info.async) {
      setTimeout(() => {
        // The app may have aborted or reused the request while it was held.
        if (opened.get(this) === info && this.readyState === 1) realSend.call(this, body);
        else end();
      }, SLOW_MS);
      return;
    }
    return realSend.call(this, body);
  };

  const realBeacon = navigator.sendBeacon;
  navigator.sendBeacon = function (url: string | URL, data?: BodyInit | null) {
    try {
      if (mustBlock('POST', parse(String(url)).key)) return true;
    } catch {
      // Let the browser report a bad address.
    }
    return realBeacon.call(navigator, url, data);
  };

  const alerts: string[] = [];
  /** Closes the ways out that are not fetch, XHR or sendBeacon. */
  function lockPage() {
    usingForms = true;
    const native = (form: HTMLFormElement, submitter?: HTMLElement | null) => {
      const method = (submitter?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toUpperCase();
      const url = new URL(submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? '', document.baseURI);
      sent.push({ key: `${method} ${url.origin}${url.pathname}`, native: true });
    };
    // On window and last in line, so the app's own handlers have already run.
    window.addEventListener('submit', (e) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      native(e.target as HTMLFormElement, e.submitter);
    });
    // Reached even when the app stops the event from travelling up.
    window.addEventListener('submit', (e) => {
      const stop = e.stopPropagation.bind(e);
      const stopNow = e.stopImmediatePropagation.bind(e);
      const prevent = e.preventDefault.bind(e);
      let handled = false;
      e.preventDefault = () => { handled = true; prevent(); };
      const cancel = () => {
        if (e.defaultPrevented) return;
        prevent();
        // The app may still cancel it itself a line later, which means a script handles it.
        setTimeout(() => { if (!handled) native(e.target as HTMLFormElement, e.submitter); });
      };
      e.stopPropagation = () => { stop(); cancel(); };
      e.stopImmediatePropagation = () => { stopNow(); cancel(); };
    }, true);
    HTMLFormElement.prototype.submit = function () { native(this); };
    WebSocket.prototype.send = function () { sent.push({ key: `MESSAGE ${this.url}`, native: false }); };
    window.open = () => null;
    window.alert = (message?: unknown) => { alerts.push(String(message)); };
    window.confirm = () => true;
    window.prompt = () => null;
  }

  // ---- Watching the page ----

  window.addEventListener('error', (e) => {
    if (!(e instanceof ErrorEvent) || !e.message) return;
    const file = e.filename && URL.canParse(e.filename) ? new URL(e.filename).pathname : '';
    errors.push(e.message.slice(0, 300) + (file ? ` (${file}:${e.lineno})` : ''));
  });
  window.addEventListener('unhandledrejection', (e) => {
    errors.push(`Unhandled promise rejection: ${String((e.reason as Error)?.message ?? e.reason)}`.slice(0, 300));
  });
  new MutationObserver(touch).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });

  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const describe = (el: Element) => {
    if (el.id) return `<${el.localName} id="${el.id}">`;
    const cls = [...el.classList].slice(0, 2).join(' ');
    return cls ? `<${el.localName} class="${cls}">` : `<${el.localName}>`;
  };
  // Developer panels are not part of the page a user sees.
  const DEVTOOLS = '.tsqd-parent-container, .TanStackRouterDevtools, nextjs-portal, vite-error-overlay, div:has(> .devtools-selector-pin-box)';
  const inDevtools = (el: Element) => !!el.closest(DEVTOOLS);
  const linesOf = (el: HTMLElement | null) => (el?.innerText ?? '').split(/[\n\t]+/).map((l) => l.trim()).filter(Boolean);
  const readLines = () => {
    const lines = linesOf(document.body);
    for (const panel of document.querySelectorAll<HTMLElement>(DEVTOOLS)) {
      for (const line of linesOf(panel)) {
        const at = lines.lastIndexOf(line);
        if (at >= 0) lines.splice(at, 1);
      }
    }
    return lines;
  };

  function countIndicators(lines: string[]) {
    if (!document.body) return 0;
    const found = new Set<Element>();
    const selector = '[aria-busy="true"],[role="progressbar"],progress,' + ['spinner', 'skeleton', 'loading', 'loader', 'shimmer'].map((n) => `[class*="${n}" i]`).join(',');
    for (const el of document.body.querySelectorAll(selector)) if (visible(el) && !inDevtools(el)) found.add(el);
    for (const a of document.getAnimations()) {
      const effect = a.effect as KeyframeEffect | null;
      if (effect?.target && effect.getTiming().iterations === Infinity && document.body.contains(effect.target) && visible(effect.target) && !inDevtools(effect.target)) found.add(effect.target);
    }
    return found.size + lines.filter(isLoadingLine).length;
  }

  const textWith = (word: string) => {
    const found: Text[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if ((walker.currentNode as Text).data.includes(word)) found.push(walker.currentNode as Text);
    return found;
  };
  const listOverflow = (found: Map<Element, Overflow['kind']>, known?: Map<Element, Overflow['kind']>): Overflow[] => {
    const unique = new Map<string, Overflow>();
    for (const [el, kind] of found) if (!known?.has(el)) unique.set(describe(el), { kind, element: describe(el) });
    return [...unique.values()];
  };

  /** True for text that came from an API response, which nobody translates. */
  function dataTest() {
    const values = new Set<string>();
    const collect = (v: unknown): void => {
      if (values.size > 2000) return;
      if (typeof v === 'string') { if (v.trim().length > 1) values.add(v.trim().toLowerCase()); }
      else if (v && typeof v === 'object') Object.values(v).forEach(collect);
    };
    bodies.forEach(collect);
    const longer = [...values].filter((v) => v.length > 3);
    return (text: string) => {
      const plain = text.trim().toLowerCase();
      return values.has(plain) || longer.some((v) => plain.includes(v));
    };
  }

  const usesForms = !!config && config.state !== 'baseline' && stateInfo(config.state).mode === 'input';
  const inspects = !!config && config.state !== 'baseline' && ['access', 'design'].includes(stateInfo(config.state).mode);
  let findings: Findings | null = null;
  let flip: Flip | null = null;
  let strained: Overflow[] = [];
  let formResults: FormResult[] = [];

  /** Applies the language states, which change the finished page rather than its data. */
  async function transform() {
    if (!document.body) return;
    const own = () => pageText(dataTest(), visible, inDevtools);
    if (config?.state === 'rtl') {
      const nodes = own();
      const before = findOverflow(nodes, visible);
      flip = await flipPage(nodes, describe, wait);
      if (!flip?.already) strained = listOverflow(findOverflow(nodes, visible), before);
    }
    if (config?.state === 'keyboard') findings = await checkKeyboard({ visible, ignored: inDevtools, describe });
    if (config?.state === 'names') findings = checkNames({ visible, ignored: inDevtools, describe });
    if (config?.state === 'colours') findings = checkColours({ visible, ignored: inDevtools }, config.design);
    if (config?.state === 'spacing') findings = checkSpacing({ visible, ignored: inDevtools }, config.design);
    if (config?.state === 'type') findings = checkType({ visible, ignored: inDevtools }, config.design);
    if (usesForms) {
      lockPage();
      formResults = await useForms(config!.state as StateId, { visible, ignored: inDevtools, describe, lines: readLines, wait, sent, alerts });
      strained = listOverflow(findOverflow(textWith(LONG_WORD), visible));
    }
    if (config?.state === 'translated') {
      const nodes = own();
      const before = findOverflow(nodes, visible, true);
      lengthenPage(nodes);
      await wait(400);
      strained = listOverflow(findOverflow(nodes, visible, true), before);
      // Keep up with the app while someone looks around during a replay.
      let timer: ReturnType<typeof setTimeout> | undefined;
      new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => lengthenPage(own()), 100);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    }
  }

  function widest(width: number) {
    let found: Element | null = null;
    let edge = 0;
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      // Only what sticks out at the end of a line makes a page scroll.
      const past = getComputedStyle(document.documentElement).direction === 'rtl' ? -r.left : r.right - width;
      if (past > edge + 1 && visible(el) && !inDevtools(el)) { edge = past; found = el; }
    }
    return found ? describe(found) : '';
  }

  function spilling() {
    if (!document.body) return [];
    if (config?.state === 'long') return listOverflow(findOverflow(textWith(LONG_WORD), visible));
    // A scenario can hold any text, so compare all of it with the normal page.
    if (config?.state === 'baseline' || config?.state === 'scenario') return listOverflow(findOverflow(textWith('').filter((t) => t.data.trim() && t.parentElement && !inDevtools(t.parentElement)), visible));
    return strained;
  }

  function peek(): Snapshot {
    const lines = readLines();
    const text = lines.join('\n');
    const isData = dataTest();
    const root = document.scrollingElement;
    const sideways = !!root && root.scrollWidth > root.clientWidth + 1;
    const alertVisible = [...document.querySelectorAll<HTMLElement>('[role="alert"]')].some((el) => visible(el) && el.innerText.trim());
    return {
      path: routeOf(location),
      lines,
      uiLines: lines.filter((l) => /\p{L}{2}/u.test(l) && !isData(l)),
      flip,
      forms: document.body ? findForms(visible, inDevtools).length : 0,
      formResults,
      typedHtmlRan: typedHtmlRan(),
      findings,
      indicators: countIndicators(lines),
      alertVisible,
      scrollsSideways: sideways,
      widest: sideways ? widest(root!.clientWidth) : '',
      sinceHit: lastHitAt ? performance.now() - lastHitAt : 0,
      overflow: spilling(),
      errors: [...new Set(errors)],
      calls: [...calls.values()],
      longKeys: [...new Set([...bodies.values()].flatMap((b) => visibleTextKeys(b, text)))],
      blocked: [...blocked],
      hits,
    };
  }

  async function quiet() {
    const limit = performance.now() + 12_000;
    while (performance.now() < limit) {
      await wait(100);
      const now = performance.now();
      if (config?.state === 'slow') {
        if (firstHitAt ? now - firstHitAt >= SLOW_LOOK_MS : document.readyState !== 'loading' && pending === 0 && now - lastChange > 3000) break;
        continue;
      }
      // Apps can pause between starting up and making their first call.
      const waiting = config?.targets.some((key) => !seen.has(key));
      // A slow font or image can hold up "complete" long after the page is usable.
      const needed = waiting ? 3000 : document.readyState === 'complete' ? 700 : 2000;
      if (document.readyState === 'loading' || pending > 0 || now - lastChange < needed) continue;
      // Data libraries often retry failed calls while still showing a spinner.
      if (config && failure && countIndicators(readLines()) > config.baseIndicators) continue;
      break;
    }
  }

  // Runs by itself, so that replays change the page too.
  const changed = inspects || usesForms || config?.state === 'rtl' || config?.state === 'translated' ? quiet().then(transform) : null;

  /** Waits until the page has reacted, then describes it. */
  async function settle(): Promise<Snapshot> {
    await (changed ?? quiet());
    // Give the last change time to be painted, so that it is in the screenshot. A hidden tab never paints.
    if (changed) await Promise.race([new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))), wait(300)]);
    if (changed) await wait(50);
    return peek();
  }

  // ---- Banner ----

  function showBanner() {
    if (!config || config.isolated || config.state === 'baseline') return;
    // Outside <body>, so it is never read as part of the page.
    const host = document.createElement('breakmyui-banner');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = new CSSStyleSheet();
    style.replaceSync(`
      div { position: fixed; z-index: 2147483647; left: 50%; bottom: 16px; transform: translateX(-50%); display: flex; gap: 16px; align-items: center;
        max-width: calc(100vw - 32px); box-sizing: border-box; padding: 8px 8px 8px 16px; border-radius: 8px; background: #17201c; color: #fff; font: 13px/1.4 system-ui, sans-serif; }
      button { font: inherit; font-weight: 600; color: #17201c; background: #fff; border: 0; border-radius: 5px; padding: 5px 12px; cursor: pointer; }
      button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }`);
    shadow.adoptedStyleSheets = [style];
    const bar = document.createElement('div');
    bar.setAttribute('role', 'status');
    const label = document.createElement('span');
    label.textContent = `Test data is on: ${config.scenario?.name ?? stateInfo(config.state).name}`;
    const reset = document.createElement('button');
    reset.textContent = 'Reset';
    reset.addEventListener('click', () => {
      sessionStorage.removeItem(CONFIG_KEY);
      sessionStorage.setItem(DROP_KEY, config!.token);
      location.reload();
    });
    bar.append(label, reset);
    shadow.append(bar);
    document.documentElement.append(host);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showBanner, { once: true });
  else showBanner();

  Object.defineProperty(window, '__breakMyUI', { value: { token: config?.token ?? '', config, peek, settle, copyDatabases, colourVariables, body: (key: string) => (bodies.has(key) ? JSON.stringify(bodies.get(key), null, 2) : '') } });
}

if (!window.__breakMyUI) install();
