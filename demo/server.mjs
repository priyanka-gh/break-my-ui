import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const port = Number(process.env.PORT ?? 4173);
const { outputFiles } = await build({
  entryPoints: [new URL('./app.tsx', import.meta.url).pathname],
  bundle: true, write: false, format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
});
const script = outputFiles[0].text;
const css = await readFile(new URL('./demo.css', import.meta.url), 'utf8');

const orders = [
  { id: 1041, customer: 'Asha Rao', item: 'Desk lamp', status: 'Shipped', total: 48, placedAt: '2026-12-18' },
  { id: 1042, customer: 'Leo Martin', item: 'Oak shelf', status: 'Packed', total: 120, placedAt: '2026-12-19' },
  { id: 1043, customer: 'Mina Park', item: 'Wool rug', status: 'Shipped', total: 210, placedAt: '2026-12-20' },
  { id: 1044, customer: 'Sam Okoye', item: 'Clay vase', status: 'New', total: 35, placedAt: '2026-12-21' },
  { id: 1045, customer: 'Ines Silva', item: 'Bar stool', status: 'New', total: 89, placedAt: '2026-12-22' },
];
let visits = 0;

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Orders demo</title><link rel="stylesheet" href="/demo.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>`;
const types = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json' };

createServer((req, res) => {
  const send = (type, body, status = 200) => res.writeHead(status, { 'content-type': types[type], 'cache-control': 'no-store' }).end(body);
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname === '/api/orders') return void setTimeout(() => send('json', JSON.stringify({ orders, total: orders.length })), 150);
  if (pathname === '/api/me') return send('json', JSON.stringify({ name: 'Asha Rao', team: 'Lighting' }));
  if (pathname === '/api/visits') {
    if (req.method === 'POST') visits++;
    return send('json', JSON.stringify({ visits }));
  }
  // Like a font or image on a slow outside server.
  if (pathname === '/slow.png') return void setTimeout(() => send('html', '', 404), 20_000);
  if (pathname === '/app.js') return send('js', script);
  if (pathname === '/demo.css') return send('css', css);
  if (['/', '/orders', '/fixed', '/saved', '/session', '/signin', '/members', '/loop', '/db', '/lang', '/lang-fixed', '/form', '/form-fixed', '/form-classic', '/access', '/access-fixed', '/design', '/design-fixed', '/freeze', '/hash', '/retry', '/static'].includes(pathname)) return send('html', page);
  send('html', 'Not found', 404);
}).listen(port, 'localhost', () => {
  console.log(`Broken page: http://localhost:${port}/orders`);
  console.log(`Fixed page:  http://localhost:${port}/fixed`);
});
