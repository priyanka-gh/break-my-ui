import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Browser } from 'playwright-core';
import { canExport, playwrightTests } from '../shared/playwright.ts';
import { fixPrompt } from '../shared/prompt.ts';
import { MODES, stateInfo, type ModeId, type Run } from '../shared/types.ts';
import type { View } from '../ui/view.ts';
import { address } from './address.ts';
import { close, launch, readLogin, Stop } from './browser.ts';
import { forgetLogin, startLogin } from './login.ts';
import { headline, html, labelOf, sorted } from './report.ts';
import { runPage, showLive } from './run.ts';

const MAX_BODY = 10_000;

/** The page that opens when no address is given. Only this computer can reach it. */
export async function startServer({ port, parallel, limitMs }: { port?: number; parallel: number; limitMs: number }) {
  // Other websites can send requests to this computer too. They cannot read this token.
  const token = randomUUID();
  const [script, css] = await Promise.all(['ui.js', 'ui.css'].map((f) => readFile(new URL(f, import.meta.url), 'utf8')));

  let run: Run | null = null;
  let runId = 0;
  let status: View['status'] = 'idle';
  let error: View['error'] = null;
  let browser: Browser | null = null;
  let stopped = false;
  let login: Awaited<ReturnType<typeof startLogin>> | null = null;
  let live: Browser | null = null;

  const fail = (e: unknown) => {
    if (!(e instanceof Stop)) console.error(e);
    return { message: e instanceof Stop ? e.message : `Something went wrong. ${String((e as Error)?.message ?? e).split('\n')[0]}`, needsLogin: e instanceof Stop && e.needsLogin };
  };

  async function start(url: string, modes: ModeId[]) {
    status = 'running';
    error = null;
    run = null;
    stopped = false;
    runId++;
    try {
      const saved = await readLogin(new URL(url).origin);
      browser = await launch();
      if (stopped) return;
      run = await runPage(browser, { url, modes, calls: [], allow: [], login: saved, parallel, limitMs, howToPick: 'the --call option can test another', onProgress: (r) => { run = r; } });
      status = 'done';
    } catch (e) {
      if (!stopped) {
        error = fail(e);
        status = 'failed';
      }
    } finally {
      if (stopped) status = 'stopped';
      const old = browser;
      browser = null;
      if (old) await close(old);
    }
  }

  const view = async (): Promise<View> => ({
    status, error, runId, loginOpen: login?.origin ?? null,
    run: run && {
      url: run.url, step: run.step, total: run.total, message: run.message, headline: headline(run), nothing: run.status === 'nocalls', canExport: run.results.some(canExport), blocked: run.blocked, hasNormal: !!run.baselineShot,
      results: sorted(run).map((r) => ({
        id: r.id, label: labelOf(run!, r), change: stateInfo(r.state).change, status: r.status, problems: r.problems, errors: r.errors, note: r.note, hasShot: !!r.screenshot, prompt: r.problems.length ? fixPrompt(run!, r) : '',
      })),
    },
  });

  const actions: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = {
    async run(body) {
      if (status === 'running') throw new Stop('A test is already running.');
      const modes = MODES.map((m) => m.id).filter((id) => Array.isArray(body.modes) && body.modes.includes(id));
      if (!modes.length) throw new Stop('Choose at least one thing to test.');
      void start(address(String(body.url ?? '')), modes);
    },
    async stop() {
      if (status !== 'running') return;
      stopped = true;
      if (browser) await close(browser);
    },
    async show(body) {
      const result = run?.results.find((r) => r.id === body.id);
      if (!run || !result) throw new Stop('That result is from an older test. Run it again.');
      const old = live;
      live = null;
      if (old) await close(old);
      const next = await launch(false);
      live = next;
      try {
        await showLive(next, run, result, await readLogin(run.origin), () => void close(next));
      } catch (e) {
        await close(next);
        throw e;
      }
    },
    async login(body) {
      await login?.close();
      login = null;
      const mine = await startLogin(address(String(body.url ?? '')));
      login = mine;
      void mine.closed.then(async () => { if (login === mine) login = null; await mine.close(); });
    },
    async loginDone() {
      if (!login) throw new Stop('The login was not saved, because the window was closed. Keep it open until you have confirmed.');
      const mine = login;
      await mine.save();
      login = null;
      if (error?.needsLogin) {
        error = null;
        status = 'idle';
      }
      await mine.close();
    },
    async loginCancel() {
      const mine = login;
      login = null;
      await mine?.close();
    },
    async logout(body) {
      return { deleted: await forgetLogin(new URL(address(String(body.url ?? ''))).origin) };
    },
    async saved(body) {
      try {
        return { saved: !!(await readLogin(new URL(address(String(body.url ?? ''))).origin)) };
      } catch {
        return { saved: false };
      }
    },
  };

  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="token" content="${token}"><title>BreakMyUI</title><link rel="icon" href="data:,"><link rel="stylesheet" href="/ui.css"></head><body><div id="root"></div><script src="/ui.js"></script></body></html>`;

  const server = createServer((req, res) => {
    const send = (code: number, type: string, body: string | Buffer, more = {}) => res.writeHead(code, {
      'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', ...more,
    }).end(body);
    const json = (code: number, value: unknown) => send(code, 'application/json', JSON.stringify(value ?? {}));
    const handle = async () => {
      const own = (server.address() as AddressInfo).port;
      // A website can point its own name at this computer, so check which name was used.
      if (![`127.0.0.1:${own}`, `localhost:${own}`].includes(req.headers.host ?? '')) return send(403, 'text/plain', 'Not allowed');
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET') {
        if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', page);
        if (url.pathname === '/ui.js') return send(200, 'text/javascript; charset=utf-8', script!);
        if (url.pathname === '/ui.css') return send(200, 'text/css; charset=utf-8', css!);
      }
      if ((req.headers['x-token'] ?? url.searchParams.get('token')) !== token) return json(403, { error: { message: 'This page is from an earlier start of BreakMyUI. Reload it.' } });
      if (req.method === 'GET') {
        if (url.pathname === '/api/state') return json(200, await view());
        if (run && url.pathname === '/shot') {
          const id = url.searchParams.get('id');
          const shot = id === null ? run.baselineShot : run.results.find((r) => r.id === id)?.screenshot;
          if (shot) return send(200, 'image/jpeg', Buffer.from(shot.split(',')[1]!, 'base64'));
        }
        const name = run && (run.path.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'home');
        const file = (extension: string) => ({ 'content-disposition': `attachment; filename="${name}.breakmyui.${extension}"` });
        if (run && url.pathname === '/report') return send(200, 'text/html; charset=utf-8', html(run), file('html'));
        if (run && url.pathname === '/tests') return send(200, 'text/plain; charset=utf-8', playwrightTests(run), file('spec.ts'));
      }
      const action = url.pathname.startsWith('/api/') && Object.hasOwn(actions, url.pathname.slice(5)) ? actions[url.pathname.slice(5)] : undefined;
      if (req.method !== 'POST' || !action) return send(404, 'text/plain', 'Not found');
      try {
        json(200, await action(JSON.parse((await read(req)) || '{}')));
      } catch (e) {
        json(400, { error: fail(e) });
      }
    };
    handle().catch((e) => { console.error(e); if (!res.headersSent) json(500, { error: { message: 'Something went wrong.' } }); });
  });

  const listen = (at: number) => new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(at, '127.0.0.1', () => { server.off('error', reject); done(); });
  });
  try {
    // The usual port keeps the last address remembered between starts.
    await listen(port ?? 4747);
  } catch (e) {
    if (port || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw new Stop(`Could not use port ${port ?? 4747}. Choose another with --port.`);
    await listen(0);
  }
  return `http://localhost:${(server.address() as AddressInfo).port}/`;
}

async function read(req: IncomingMessage) {
  let text = '';
  for await (const part of req) {
    text += part;
    if (text.length > MAX_BODY) throw new Stop('That request is too large.');
  }
  return text;
}

export function openInBrowser(url: string) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] as const : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] as const : ['xdg-open', [url]] as const;
  // The address is printed too, so it does not matter if this fails.
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
