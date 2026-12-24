import { chromium, errors, type Browser, type BrowserContext, type BrowserContextOptions } from 'playwright-core';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** A message for the person running the command, with no stack trace. */
export class Stop extends Error {
  needsLogin: boolean;
  constructor(message: string, needsLogin = false) { super(message); this.needsLogin = needsLogin; }
}

export class TooSlow extends Error {}

export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TooSlow()), ms); });
  work.catch(() => {});
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Playwright waits for these steps without a limit of its own. */
export const openPage = (context: BrowserContext) => answer(context.newPage());
export const openContext = (browser: Browser, options: BrowserContextOptions) => answer(browser.newContext(options));
const answer = <T>(work: Promise<T>) => within(30_000, work).catch((error) => { throw error instanceof TooSlow ? new Stop('The browser stopped responding. Run the command again.') : error; });

/** A stuck browser may never confirm that it has closed. It is killed when this program ends. */
export const close = (it: Browser | BrowserContext) => within(5000, it.close()).catch(() => {});

export async function launch(headless = true): Promise<Browser> {
  // Now and then Chrome starts but never answers, so make sure it does before using it.
  for (let attempt = 0; attempt < 3; attempt++) {
    const browser = await start(headless);
    if (!browser) continue;
    try {
      await within(10_000, browser.newContext().then((c) => c.close()));
      return browser;
    } catch {
      await close(browser);
    }
  }
  throw new Stop('The browser started but did not respond. Close some programs, then run the command again.');
}

/** Returns null when a browser started but did not get ready in time. */
async function start(headless: boolean): Promise<Browser | null> {
  // For automated tests, which should not open windows.
  headless ||= !!process.env.BREAKMYUI_HEADLESS;
  // Prefer a browser that is already installed, so nothing has to be downloaded.
  const reasons: string[] = [];
  for (const channel of ['chrome', 'msedge', undefined]) {
    try {
      return await chromium.launch({ channel, headless, timeout: 20_000 });
    } catch (error) {
      if (error instanceof errors.TimeoutError) return null;
      reasons.push(String((error as Error).message));
    }
  }
  const other = reasons.find((r) => !/not found|doesn't exist|is not supported/i.test(r));
  throw new Stop(other ? `The browser did not start. ${other.split('\n')[0]}` : 'No browser found. Install Google Chrome, or run: npx playwright-core install chromium');
}

type State = Exclude<BrowserContextOptions['storageState'], string | undefined>;
export interface Login { origin: string; state: State; session: Record<string, string> }

const folder = () => join(process.env.BREAKMYUI_HOME ?? join(homedir(), '.breakmyui'), 'logins');
const fileFor = (origin: string) => join(folder(), `${origin.replace(/[^\w.-]+/g, '_')}.json`);

export async function readLogin(origin: string): Promise<Login | null> {
  let text: string;
  try {
    text = await readFile(fileFor(origin), 'utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(text) as Login;
  } catch {
    throw new Stop(`The saved login for ${origin} is damaged. Run: breakmyui logout ${origin}`);
  }
}

export async function saveLogin(context: BrowserContext, origin: string, session: Record<string, string>) {
  const login: Login = { origin, state: await context.storageState({ indexedDB: true }) as State, session };
  await mkdir(folder(), { recursive: true, mode: 0o700 });
  // It can be used to act as this person, so nobody else may read it.
  await writeFile(fileFor(origin), JSON.stringify(login), { mode: 0o600 });
  await chmod(fileFor(origin), 0o600);
  return fileFor(origin);
}

/** Returns false when there was nothing to delete. */
export async function forgetLogin(origin: string) {
  try {
    await rm(fileFor(origin));
    return true;
  } catch {
    return false;
  }
}

const isLocal = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\]|.*\.(localhost|local|test))$/.test(host);

export const contextOptions = (origin: string, login: Login | null): BrowserContextOptions => ({
  viewport: { width: 1280, height: 800 },
  storageState: login?.state,
  // Local servers often use a certificate they made themselves.
  ignoreHTTPSErrors: isLocal(new URL(origin).hostname),
});
