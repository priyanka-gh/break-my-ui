import { build, context } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const test = process.argv.includes('--test');
const out = test ? 'dist-test' : 'dist';

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp('extension', out, { recursive: true });
await cp('src/panel/panel.css', `${out}/panel.css`);

if (test) {
  // Screenshots normally need a click on the toolbar icon (activeTab), which
  // automated tests cannot do. Only the test build gets this wider permission.
  const manifest = JSON.parse(await readFile(`${out}/manifest.json`, 'utf8'));
  manifest.host_permissions = ['<all_urls>'];
  await writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
}

const options = {
  entryPoints: { page: 'src/page/main.ts', background: 'src/background.ts', panel: 'src/panel/main.tsx' },
  outdir: out,
  bundle: true,
  format: 'iife',
  target: 'chrome116',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', PAGE_LIMIT_MS: test ? '20000' : '75000' },
  logLevel: 'info',
};

if (process.argv.includes('--watch')) await (await context(options)).watch();
else await build(options);
