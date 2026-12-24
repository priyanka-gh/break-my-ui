import { FAILURES, stateInfo, type Run, type StateResult } from './types.ts';
import { LONG_WORD } from './mutate.ts';

/** Only Data checks work by changing responses, which is what Playwright can repeat. */
export const canExport = (r: StateResult) => stateInfo(r.state).mode === 'data' && r.status !== 'skipped';

const q = (value: unknown) => JSON.stringify(value);

const HELPERS = `
const LONG_WORD = ${q(LONG_WORD)};
const LOADING = /^(loading|downloading|fetching|updating|refreshing|retrieving|searching|please wait)\\b|\\b(loading|downloading|fetching|updating|refreshing|retrieving|searching)\\s*(\\.{2,}|…)?$/i;
const RAW_DETAILS = /^\\s*[{[]\\s*["{[].{60,}|"stack"\\s*:|\\bat \\S+ \\(?(https?|webpack|file):\\/\\//;
const ERROR = /error|fail|wrong|could ?n[o']t|couldn’t|unable|try again|retry|problem|unavailable|sorry|can[’']?t|cannot|offline/i;
const ONE_WORD = /^\\W*(error|failed|failure|oops|offline|unavailable|forbidden|unauthori[sz]ed|empty|none|nothing)\\b/i;
const SIGN_IN = /sign(ed)? ?(in|out)|log(ged)? ?(in|out)|session|expired|unauthori[sz]ed/i;
const NO_ACCESS = /permission|access|allowed|authori[sz]ed|forbidden|denied|admin/i;

type Json = any;
const routeOf = (address: string) => {
  const url = new URL(address);
  return url.pathname + (/^#!?\\//.test(url.hash) ? url.hash.split('?')[0] : '');
};
const plain = (line: string) => line.replace(/\\d+([.,]\\d+)*/g, '#').trim().toLowerCase();
const isLoading = (line: string) => line.length <= 40 && LOADING.test(line);
const linesOf = async (page: Page) => (await page.locator('body').innerText()).split(/[\\n\\t]+/).map((l) => l.trim()).filter(Boolean);

/** Opens the page, waits for these calls, then for the text to stop changing. Returns the text. */
async function open(page: Page, calls: string[]) {
  const answers = calls.map((call) => page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.origin + url.pathname === call && r.request().method() === 'GET';
  }, { timeout: 15_000 }));
  await Promise.all([page.goto(PAGE), ...answers]);
  let lines = await linesOf(page);
  for (let same = 0, tries = 0; same < 4 && tries < 40; tries++) {
    await page.waitForTimeout(200);
    const now = await linesOf(page);
    same = now.join() === lines.join() && !now.some(isLoading) ? same + 1 : 0;
    lines = now;
  }
  return lines;
}
/** Changes the reply to these GET calls. */
async function change(page: Page, calls: string[], reply: (route: Route) => Promise<void>) {
  await page.route((url) => calls.includes(url.origin + url.pathname), (route) => (route.request().method() === 'GET' ? reply(route) : route.fallback()));
}
async function edit(route: Route, how: (json: Json) => Json) {
  const response = await route.fetch();
  await route.fulfill({ response, json: how(await response.json()) });
}
const emptyLists = (v: Json): Json => {
  if (Array.isArray(v)) return [];
  if (!v || typeof v !== 'object') return v;
  const hasList = Object.values(v).some(Array.isArray);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hasList && typeof x === 'number' && /^(total|count|size|length|total_?(count|items|results)|item_?count)$/i.test(k) ? 0 : emptyLists(x)]));
};
const lengthen = (v: Json, keys: string[], key = ''): Json => {
  if (typeof v === 'string') return keys.includes(key) ? \`\${v} \${LONG_WORD} \${v} \`.padEnd(80, \`\${v} \`).trim() : v;
  if (Array.isArray(v)) return v.map((x) => lengthen(x, keys, key));
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lengthen(x, keys, k)])) : v;
};
/** Text a person would read as a message, that the normal page does not have. */
async function newMessages(page: Page, normal: string[]) {
  const known = new Set(normal.map(plain));
  return (await linesOf(page)).filter((l) => !known.has(plain(l)) && !isLoading(l) && (ONE_WORD.test(l) || l.split(/\\s+/).filter((w) => /\\p{L}/u.test(w)).length >= 2));
}
async function explains(page: Page, normal: string[], words: RegExp) {
  if (await page.locator('[role="alert"]:visible').filter({ hasText: /\\S/ }).count()) return true;
  return (await newMessages(page, normal)).some((l) => words.test(l));
}
async function showsLoading(page: Page, normal: string[]) {
  const lines = await linesOf(page);
  if (lines.some(isLoading)) return true;
  const shown = new Set(lines.map(plain));
  // A page that is already complete does not need to say that it is loading.
  if (normal.every((l) => isLoading(l) || shown.has(plain(l)))) return true;
  if (await page.locator('[aria-busy="true"], [role="progressbar"], progress, [class*="spinner" i], [class*="skeleton" i], [class*="loading" i], [class*="loader" i], [class*="shimmer" i]').filter({ visible: true }).count()) return true;
  return page.evaluate(() => document.getAnimations().some((a) => a.effect?.getTiming().iterations === Infinity));
}
/** Elements that long text runs out of. */
const overflowing = (page: Page) => page.evaluate((word) => {
  const found = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (!node.data.includes(word)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    let { left, right } = range.getBoundingClientRect();
    for (let el = node.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.display === 'inline' || style.display === 'contents') continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 2 || box.height <= 2) break;
      if (right > box.right + 2 || left < box.left - 2) {
        if (style.overflowX === 'visible') found.add(\`<\${el.localName} class="\${el.className}">\`);
        break;
      }
      if (style.position === 'absolute' || style.position === 'fixed') break;
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
    }
  }
  return [...found];
}, LONG_WORD);
/** Things that should hold whatever the response was. */
async function expectSoundPage(page: Page, errors: string[]) {
  const lines = await linesOf(page);
  expect(lines, 'the page should not go blank').not.toEqual([]);
  expect(lines.filter((l) => RAW_DETAILS.test(l)), 'no raw error details').toEqual([]);
  expect(errors, 'no uncaught errors').toEqual([]);
}
`;

function body(run: Run, r: StateResult): string[] {
  const calls = q(r.targets);
  const sound = '  await expectSoundPage(page, errors);';
  const failing = (status: number, text: string, words: string, extra = '') => [
    `  await change(page, ${calls}, (route) => route.fulfill({ status: ${status}, json: { error: ${q(text)} } }));`,
    '  await page.goto(PAGE);',
    `  await expect.poll(async () => ${extra}(await explains(page, normal, ${words})), { message: 'the page should explain the failure', timeout: 10_000 }).toBe(true);`,
    sound,
  ];
  const settled = [`  await open(page, ${calls});`];
  if (r.scenario) {
    const s = r.scenario;
    const reply = [
      `  await change(page, ${calls}, async (route) => {`,
      ...(s.delay ? [`    await new Promise((done) => setTimeout(done, ${s.delay * 1000}));`] : []),
      `    await route.fulfill({ status: ${s.status}, contentType: 'application/json', body: ${q(JSON.stringify(JSON.parse(s.body)))} });`,
      '  });',
    ];
    const explain = s.status >= 400 ? [`  await expect.poll(() => explains(page, normal, ERROR), { message: 'the page should explain the failure', timeout: 10_000 }).toBe(true);`] : [];
    return [...reply, ...settled, ...explain, sound];
  }
  switch (r.state) {
    case 'empty':
      return [`  await change(page, ${calls}, (route) => edit(route, emptyLists));`, '  await page.goto(PAGE);',
        "  await expect.poll(async () => (await newMessages(page, normal)).length, { message: 'a message should explain the empty list' }).toBeGreaterThan(0);", sound];
    case 'slow':
      return [`  await change(page, ${calls}, async (route) => {`, '    await new Promise((done) => setTimeout(done, 5000));', '    await route.continue();', '  });',
        "  await page.goto(PAGE, { waitUntil: 'domcontentloaded' });",
        "  await expect.poll(() => showsLoading(page, normal), { message: 'something should show that data is loading', timeout: 3000 }).toBe(true);",
        "  await page.unrouteAll({ behavior: 'ignoreErrors' });"];
    case 'long':
      return [`  await change(page, ${calls}, (route) => edit(route, (json) => lengthen(json, ${q(run.longKeys)})));`, ...settled,
        `  await expect(page.getByText(LONG_WORD).first()).toBeAttached();`,
        "  expect(await overflowing(page), 'long text should stay inside its container').toEqual([]);", sound];
    case 'loggedout':
      return failing(401, FAILURES.loggedout!.text, 'new RegExp(`${ERROR.source}|${SIGN_IN.source}`, "i")', 'routeOf(page.url()) !== routeOf(PAGE) || ');
    case 'forbidden':
      return failing(403, FAILURES.forbidden!.text, 'new RegExp(`${ERROR.source}|${NO_ACCESS.source}`, "i")');
    default:
      return failing(500, FAILURES.error!.text, 'ERROR');
  }
}

/** A test file that repeats the Data checks of a run. */
export function playwrightTests(run: Run): string {
  const results = run.results.filter(canExport);
  const several = run.targets.length > 1;
  const used = new Set<string>();
  const tests = results.map((r) => {
    let title = (r.name ?? stateInfo(r.state).name) + (several && r.targets.length === 1 ? `: ${new URL(r.targets[0]!).pathname}` : '');
    for (let n = 2, base = title; used.has(title); n++) title = `${base} (${n})`;
    used.add(title);
    // The rules could not be sure about these, so a person decides.
    const unsure = r.status === 'check';
    return [
      ...(unsure ? [`// BreakMyUI was not sure about this one: ${r.problems.map((p) => p.detail).join(' ').replace(/\s+/g, ' ')}`] : []),
      `test${unsure ? '.fixme' : ''}(${q(title)}, async ({ page }) => {`,
      `  const normal = await open(page, ${q(r.targets)});`,
      '  const errors: string[] = [];',
      "  page.on('pageerror', (error) => errors.push(error.message));",
      ...body(run, r),
      '});',
    ].join('\n');
  });
  return [
    `// Made by BreakMyUI from ${run.path}. Problems it found will fail here until they are fixed.`,
    '// The app must be running. If the page needs an account, set storageState in your Playwright config.',
    "import { expect, test, type Page, type Route } from '@playwright/test';",
    '',
    `const PAGE = ${q(run.url)};`,
    HELPERS,
    tests.join('\n\n'),
    '',
  ].join('\n');
}
