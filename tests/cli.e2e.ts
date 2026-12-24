import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

test.use({ channel: 'chromium' });

const site = 'http://localhost:4198';
const cli = resolve('dist-cli/cli.js');

interface Out { code: number; out: string; err: string; json: { url: string; summary: string; notes: string; blockedWrites: string[]; results: { check: string; status: string; note: string; fixPrompt?: string; problems: { title: string }[] }[] } }

/** Runs the real command in a folder of its own. */
async function run(dir: string, ...args: string[]): Promise<Out> {
  await mkdir(dir, { recursive: true });
  return new Promise((done) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env: { ...process.env, BREAKMYUI_HOME: join(dir, 'home') } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => done({ code: code!, out, err, json: args.includes('--json') && out ? JSON.parse(out) : null }));
  });
}
const titles = (r: Out) => Object.fromEntries(r.json.results.map((x) => [x.check, x.problems[0]?.title ?? x.status]));

test.afterAll(async () => {
  // Nothing any of these runs did may have reached the server.
  expect(await (await fetch(`${site}/api/visits`)).json()).toEqual({ visits: 0 });
});

test('finds every planted bug and writes a report', async ({ page }, info) => {
  const dir = info.outputPath('run');
  const r = await run(dir, 'localhost:4198/orders', '--json', '--save-tests', 'tests/orders.spec.ts');
  expect(r.code).toBe(1);
  expect(r.json.summary).toBe('6 problems in 8 checks');
  expect(titles(r)).toMatchObject({ Empty: 'No message shown', Error: 'Page goes blank', Slow: 'No loading indicator', 'Long text': 'Text overflows', 'Logged out': 'Page goes blank', 'No permission': 'Page goes blank' });
  expect(r.json.results[0]!.fixPrompt).toContain('/orders');
  expect(r.json.blockedWrites).toEqual([`POST ${site}/api/visits`]);
  expect(await readFile(join(dir, 'tests/orders.spec.ts'), 'utf8')).toContain('@playwright/test');
  expect(await readFile(join(dir, 'breakmyui-report/.gitignore'), 'utf8')).toBe('*\n');

  await page.goto(`file://${join(dir, 'breakmyui-report/index.html')}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('6 problems in 8 checks');
  await expect(page.getByRole('img')).toHaveCount(12);
  await page.getByRole('button', { name: 'Copy fix prompt' }).first().click();
  await expect(page.getByRole('button', { name: /^(Copied|Selected below)/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/cli-report.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('reports nothing on the fixed page', async ({}, info) => {
  const r = await run(info.outputPath('run'), `${site}/fixed`, '--modes', 'data,language');
  expect(r.code).toBe(0);
  expect(r.out).toContain('0 problems in 8 checks');
  expect(r.out).toContain('Report: file://');
});

test('a frozen page does not stop the other checks', async ({}, info) => {
  const r = await run(info.outputPath('run'), `${site}/freeze`, '--modes', 'data', '--timeout', '15', '--json');
  expect(r.code).toBe(1);
  expect(titles(r)).toMatchObject({ Empty: 'Page stops responding' });
  expect(r.json.results.length).toBe(6);
  expect(r.json.results.filter((x) => x.problems[0]?.title === 'Page stops responding')).toHaveLength(1);
});

test('handles redirects, reload loops and # routes', async ({}, info) => {
  const [session, loop, hash] = await Promise.all([
    run(info.outputPath('session'), `${site}/session`, '--modes', 'data', '--json'),
    run(info.outputPath('loop'), `${site}/loop`, '--modes', 'data', '--json'),
    run(info.outputPath('hash'), `${site}/hash#/orders`, '--modes', 'data', '--json'),
  ]);
  expect(session.json.results.find((x) => x.check === 'Logged out')!.note).toBe('The page sent the user to /signin.');
  expect(titles(session)['No permission']).toBe('passed');
  expect(titles(loop)['Logged out']).toBe('Page keeps reloading');
  expect(titles(loop)['No permission']).toBe('passed');
  expect(hash.json.results.find((x) => x.check === 'Logged out')!.note).toBe('The page sent the user to /hash#/signin.');
});

test('waits for retries, and can change one call only', async ({}, info) => {
  const [retry, one] = await Promise.all([
    run(info.outputPath('retry'), `${site}/retry`, '--modes', 'data', '--json'),
    run(info.outputPath('one'), `${site}/saved`, '--modes', 'data', '--call', '/api/orders', '--json'),
  ]);
  expect(titles(retry)).toMatchObject({ Error: 'passed', 'Logged out': 'passed', 'No permission': 'passed' });
  expect(one.json.results.every((x) => !x.check.includes('('))).toBe(true);
});

test('finds the other planted bugs and sends nothing', async ({}, info) => {
  const [form, access, design] = await Promise.all([
    run(info.outputPath('form'), `${site}/form`, '--modes', 'input', '--allow', 'POST /api/messages', '--json'),
    run(info.outputPath('access'), `${site}/access`, '--modes', 'access', '--json'),
    run(info.outputPath('design'), `${site}/design`, '--modes', 'design', '--json'),
  ]);
  expect(titles(form)).toEqual({ 'Empty form': 'Empty form was sent', 'Unusual text': 'Typed HTML becomes part of the page', 'Double submit': 'Sent twice' });
  expect(access.json.results.map((x) => x.status)).toEqual(['problem', 'problem']);
  // Things to look at are not failures.
  expect(design.code).toBe(0);
  expect(design.json.summary).toBe('0 problems in 3 checks, 3 to look at');
});

test('uses a saved login, and asks for one when it is needed', async ({}, info) => {
  const dir = info.outputPath('run');
  const without = await run(dir, `${site}/members`, '--modes', 'data');
  expect(without.code).toBe(2);
  expect(without.err).toContain(`npx breakmyui login ${site}/members`);

  const file = join(dir, 'home/logins/http_localhost_4198.json');
  await mkdir(join(dir, 'home/logins'), { recursive: true });
  const cookie = { name: 'user', value: 'asha', domain: 'localhost', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
  await writeFile(file, JSON.stringify({ origin: site, state: { cookies: [cookie], origins: [] }, session: { tab: 'open' } }));
  const r = await run(dir, `${site}/members`, '--modes', 'data', '--json');
  expect(r.json.summary).toBe('0 problems in 6 checks');

  expect((await run(dir, 'logout', site)).out).toContain('Deleted');
  expect(existsSync(file)).toBe(false);
});

test('explains what is wrong with a command', async ({}, info) => {
  const dir = info.outputPath('run');
  const cases: [string[], number, RegExp][] = [
    [['http://localhost:4197/'], 2, /Is your server running\?/],
    [[`${site}/static`, '--modes', 'data'], 2, /made no JSON GET calls/],
    [[site, '--modes', 'dta'], 2, /Got: dta/],
    [[site, '--nope'], 2, /--nope/],
    [[site, site], 2, /one page at a time/],
    [[`${site}/orders`, '--call', '/api/other'], 2, /did not call .*\/api\/other/],
    [['ftp://x'], 2, /not a web address/],
    [['--help'], 0, /npx breakmyui <address>/],
  ];
  await Promise.all(cases.map(async ([args, code, text]) => {
    const r = await run(dir, ...args);
    expect(r.out + r.err, args.join(' ')).toMatch(text);
    expect(r.code, args.join(' ')).toBe(code);
    expect(r.err).not.toMatch(/\n\s+at /);
  }));
  expect(existsSync(join(dir, 'breakmyui-report'))).toBe(false);
  expect((await stat(cli)).size).toBeGreaterThan(0);
});
