import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { parseArgs, styleText } from 'node:util';
import { canExport, playwrightTests } from '../shared/playwright.ts';
import { MODES, type ModeId, type Run } from '../shared/types.ts';
import { close, contextOptions, forgetLogin, launch, openContext, openPage, readLogin, saveLogin, Stop } from './browser.ts';
import { headline, html, labelOf, sorted, STATUS_WORD, summary } from './report.ts';
import { runPage } from './run.ts';

declare const VERSION: string;

const HELP = `breakmyui ${VERSION}
Shows how a page breaks when its data is empty, failing, slow or very long.

  npx breakmyui <address>           Test a page, for example localhost:3000/orders
  npx breakmyui login <address>     Log in once, for pages that need it
  npx breakmyui logout <address>    Delete the saved login

Options
  --modes <list>        What to test: data, language, access, input, design, or all
                        (default: data,language,access)
  --call <path>         Change only this API call. Can be repeated
  --allow "POST /path"  Let this call send data. Everything else is blocked. Can be repeated
  --out <folder>        Where to put the report (default: breakmyui-report)
  --save-tests <file>   Also save the Data checks as a Playwright test file
  --json                Print the results as JSON, for scripts and AI tools
  --parallel <number>   Checks to run at the same time
  --timeout <seconds>   When to treat a page as frozen (default: 75)
  -h, --help            Show this help
  -v, --version         Show the version

Exits with 0 when no problems were found, 1 when there were, and 2 when the page could not be tested.`;

const color = (style: Parameters<typeof styleText>[0], text: string) => styleText(style, text, { stream: process.stdout });
const COLORS = { problem: 'red', check: 'yellow', passed: 'green', skipped: 'dim' } as const;

function address(text: string | undefined) {
  if (!text) throw new Stop('Which page? For example: npx breakmyui localhost:3000/orders');
  const local = /^(localhost|127\.|\[::1\]|[^/]*:\d+)/.test(text);
  const full = /^https?:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`;
  if (/^\w+:\/\//.test(text) && !/^https?:/i.test(text) || !URL.canParse(full)) throw new Stop(`This is not a web address: ${text}`);
  return new URL(full).href;
}

function number(text: string | undefined, fallback: number, name: string) {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Stop(`${name} needs a whole number above 0.`);
  return value;
}

function modesFrom(text: string | undefined): ModeId[] {
  if (text === undefined) return ['data', 'language', 'access'];
  const names = text.toLowerCase().split(',').map((n) => n.trim()).filter(Boolean);
  if (names.includes('all')) return MODES.map((m) => m.id);
  const wrong = names.find((n) => !MODES.some((m) => m.id === n));
  if (wrong || !names.length) throw new Stop(`--modes takes ${MODES.map((m) => m.id).join(', ')} or all.${wrong ? ` Got: ${wrong}` : ''}`);
  return MODES.map((m) => m.id).filter((id) => names.includes(id));
}

async function login(url: string) {
  const { origin } = new URL(url);
  const browser = await launch(false);
  try {
    const context = await openContext(browser, { ...contextOptions(origin, await readLogin(origin)), viewport: null });
    const page = await openPage(context);
    await page.goto(url, { waitUntil: 'commit' }).catch(() => { throw new Stop(`Could not open ${url}. Is your server running?`); });
    console.log('Log in in the window that opened. When you can see your page, come back here and press Enter.');
    const input = createInterface({ input: process.stdin });
    const answered = await Promise.race([
      new Promise<boolean>((done) => { input.once('line', () => done(true)); input.once('close', () => done(false)); }),
      new Promise<boolean>((done) => { page.once('close', () => done(false)); browser.once('disconnected', () => done(false)); }),
    ]);
    input.close();
    if (!answered) throw new Stop('The login was not saved. Keep the window open, and press Enter here when you are logged in.');
    if (new URL(page.url()).origin !== origin) throw new Stop(`The login was not saved, because the window is on ${new URL(page.url()).origin}. Finish logging in until you are back on ${origin}.`);
    const session = await page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)!])));
    const file = await saveLogin(context, origin, session);
    console.log(`Saved to ${file}\nThis file works like a password, so do not share it. To delete it: npx breakmyui logout ${origin}`);
  } finally {
    await close(browser);
  }
}

function print(run: Run) {
  console.log(`\n${color('bold', headline(run))}  ${color('dim', run.url)}\n`);
  if (run.message) console.log(`${run.message}\n`);
  for (const r of sorted(run)) {
    console.log(`${color(COLORS[r.status], STATUS_WORD[r.status].padEnd(10))}  ${labelOf(run, r)}${r.problems.length ? '' : color('dim', `  ${r.note}`)}`);
    for (const p of r.problems) console.log(`            ${p.title}. ${p.detail}\n            ${color('dim', p.expected)}`);
  }
}

async function test(url: string, values: Record<string, unknown>) {
  const v = values as { modes?: string; call?: string[]; allow?: string[]; out?: string; 'save-tests'?: string; json?: boolean; parallel?: string; timeout?: string };
  const modes = modesFrom(v.modes);
  const parallel = number(v.parallel, Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))), '--parallel');
  const limitMs = number(v.timeout, 75, '--timeout') * 1000;
  const saved = await readLogin(new URL(url).origin);
  const live = process.stderr.isTTY && !v.json;
  const say = (text: string) => { if (live) process.stderr.write(`\r\x1b[K${text}`); };
  if (saved && !v.json) console.log(`Using your saved login for ${saved.origin}.`);

  say('Loading the normal page');
  const browser = await launch();
  let run: Run;
  try {
    run = await runPage(browser, { url, modes, calls: v.call ?? [], allow: v.allow ?? [], login: saved, parallel, limitMs, onProgress: (r) => say(`${r.step} of ${r.total} checks done`) });
  } finally {
    say('');
    await close(browser);
  }
  if (run.status === 'nocalls') {
    if (v.json) console.log(JSON.stringify(summary(run), null, 2));
    else console.error(run.message);
    return 2;
  }

  const out = resolve(v.out ?? 'breakmyui-report');
  await mkdir(out, { recursive: true });
  await writeFile(join(out, 'index.html'), html(run));
  await writeFile(join(out, 'results.json'), JSON.stringify(summary(run), null, 2));
  // Reports hold screenshots of real data, so the default folder is kept out of git.
  if (!v.out) await writeFile(join(out, '.gitignore'), '*\n');
  if (v.json) console.log(JSON.stringify(summary(run), null, 2));
  else {
    print(run);
    console.log(`\nReport: ${pathToFileURL(join(out, 'index.html')).href}`);
  }
  if (v['save-tests']) {
    const file = resolve(v['save-tests']);
    if (run.results.some(canExport)) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, playwrightTests(run));
      console.error(`Tests: ${file}`);
    } else console.error('No test file was saved, because no Data checks ran.');
  }
  return run.results.some((r) => r.status === 'problem') ? 1 : 0;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      modes: { type: 'string' }, call: { type: 'string', multiple: true }, allow: { type: 'string', multiple: true }, out: { type: 'string' },
      'save-tests': { type: 'string' }, json: { type: 'boolean' }, parallel: { type: 'string' }, timeout: { type: 'string' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return void console.log(VERSION);
  if (values.help || !positionals.length) return void console.log(HELP);
  const [first, second] = positionals;
  const command = first === 'login' || first === 'logout' ? first : null;
  if (positionals.length > (command ? 2 : 1)) throw new Stop('Test one page at a time.');
  const url = address(command ? second : first);
  if (command === 'login') return login(url);
  if (command === 'logout') return void console.log((await forgetLogin(new URL(url).origin)) ? 'Deleted the saved login.' : 'There was no saved login for this site.');
  process.exitCode = await test(url, values);
}

main().then(() => process.exit(), (error) => {
  const known = error instanceof Stop || String(error?.code).startsWith('ERR_PARSE_ARGS');
  console.error(known ? error.message : error);
  process.exit(2);
});
