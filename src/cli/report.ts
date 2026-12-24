import { fixPrompt } from '../shared/prompt.ts';
import { stateInfo, type Run, type StateResult } from '../shared/types.ts';

const ORDER = { problem: 0, check: 1, passed: 2, skipped: 3 } as const;
export const STATUS_WORD = { problem: 'Problem', check: 'Check this', passed: 'Passed', skipped: 'Skipped' } as const;

export const sorted = (run: Run) => [...run.results].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
const nameOf = (r: StateResult) => r.name ?? stateInfo(r.state).name;
/** Includes the call when the page makes several. */
export const labelOf = (run: Run, r: StateResult) => nameOf(r) + (run.targets.length > 1 && r.targets.length === 1 ? ` (${new URL(r.targets[0]!).pathname})` : '');
const count = (run: Run, status: StateResult['status']) => run.results.filter((r) => r.status === status).reduce((n, r) => n + r.problems.length, 0);

export function headline(run: Run) {
  const checked = run.results.filter((r) => r.status !== 'skipped').length;
  const problems = count(run, 'problem');
  const unsure = count(run, 'check');
  return `${problems} ${problems === 1 ? 'problem' : 'problems'} in ${checked} ${checked === 1 ? 'check' : 'checks'}${unsure ? `, ${unsure} to look at` : ''}`;
}

/** For scripts and AI tools. Leaves out the pictures. */
export const summary = (run: Run) => ({
  url: run.url,
  status: run.status,
  summary: run.status === 'nocalls' ? run.message : headline(run),
  notes: run.status === 'nocalls' ? '' : run.message,
  blockedWrites: run.blocked,
  results: sorted(run).map((r) => ({
    check: labelOf(run, r), status: r.status, whatWasTested: stateInfo(r.state).change, calls: r.targets, problems: r.problems, errors: r.errors, note: r.note,
    ...(r.problems.length ? { fixPrompt: fixPrompt(run, r) } : {}),
  })),
});

const esc = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function html(run: Run) {
  const findings = sorted(run).filter((r) => r.problems.length);
  const rest = sorted(run).filter((r) => !r.problems.length);
  const place = run.url.replace(/^https?:\/\//, '');
  const picture = (src: string | undefined, caption: string, alt: string) => (src ? `<figure><a href="${src}" target="_blank"><img src="${src}" alt="${esc(alt)}"></a><figcaption>${esc(caption)}</figcaption></figure>` : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${esc(`${headline(run)}: ${place}`)}</title>
<style>
:root { color-scheme: light dark; --paper: light-dark(#fbfcfb, #151a18); --ink: light-dark(#17201c, #e8eeeb); --quiet: light-dark(#56625c, #a0ada7); --line: light-dark(#d5dcd8, #35403b); --wash: light-dark(#eef2f0, #1f2623); --problem: light-dark(#b3261e, #ff9a8f); --check: light-dark(#8a5300, #f2bd6b); --passed: light-dark(#1d6b45, #7fd1a5); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 15px/1.55 system-ui, sans-serif; }
main { max-width: 1080px; margin: 0 auto; padding: 48px 24px 96px; }
h1 { font-size: 30px; line-height: 1.2; margin: 0 0 6px; }
h2 { font-size: 20px; line-height: 1.3; margin: 0; }
h3 { font-size: 15px; margin: 0 0 2px; }
p { margin: 0; max-width: 70ch; overflow-wrap: anywhere; }
.quiet { color: var(--quiet); }
.notes { margin-top: 16px; }
article { border-top: 1px solid var(--line); padding: 32px 0; display: grid; gap: 16px; }
main > article:first-of-type { margin-top: 32px; }
.status { font-weight: 600; }
.problem { color: var(--problem); } .check { color: var(--check); } .passed { color: var(--passed); } .skipped { color: var(--quiet); }
.shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 16px; }
figure { margin: 0; } img { display: block; width: 100%; border: 1px solid var(--line); border-radius: 6px; }
figcaption { color: var(--quiet); margin-top: 6px; font-size: 13px; }
pre { margin: 12px 0 0; padding: 14px; background: var(--wash); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.5 ui-monospace, monospace; }
button { font: inherit; font-weight: 600; color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: 6px; padding: 7px 14px; cursor: pointer; }
button:hover { background: var(--wash); }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
summary { cursor: pointer; } code { white-space: nowrap; }
table { width: 100%; border-collapse: collapse; margin-top: 12px; }
th, td { text-align: left; vertical-align: top; padding: 10px 16px 10px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
th { font-weight: 600; }
</style>
</head>
<body>
<main>
<h1>${esc(headline(run))}</h1>
<p class="quiet">${esc(place)}</p>
${run.message ? `<p class="notes">${esc(run.message)}</p>` : ''}
${findings.map((r) => `<article>
<div><p class="status ${r.status}">${STATUS_WORD[r.status]}</p><h2>${esc(labelOf(run, r))}</h2><p class="quiet">${esc(stateInfo(r.state).change)}.</p></div>
${r.problems.map((p) => `<div><h3>${esc(p.title)}${p.severity === 'check' && r.status === 'problem' ? ' (check this)' : ''}</h3><p>${esc(p.detail)} ${esc(p.expected)}</p></div>`).join('\n')}
<div class="shots">${picture(run.baselineShot, 'Normal', 'The page with its normal data')}${picture(r.screenshot, nameOf(r), `The page during the ${nameOf(r)} check`)}</div>
${r.errors.length ? `<div><h3>Uncaught errors</h3><pre>${esc(r.errors.join('\n'))}</pre></div>` : ''}
<div><button type="button">Copy fix prompt</button></div>
<details><summary>Read the fix prompt</summary><pre class="prompt">${esc(fixPrompt(run, r))}</pre></details>
</article>`).join('\n')}
${rest.length ? `<article><h2>${findings.length ? 'Everything else' : 'All checks'}</h2><table><tbody>${rest.map((r) => `<tr><th scope="row">${esc(labelOf(run, r))}</th><td class="${r.status}">${STATUS_WORD[r.status]}</td><td class="quiet">${esc(r.note)}</td></tr>`).join('')}</tbody></table></article>` : ''}
${run.blocked.length ? `<article><h2>Calls that send data</h2><p>These were blocked to protect your data. If the page cannot load without one, allow it with <code>--allow</code>.</p><pre>${esc(run.blocked.map((w) => { const [method, url] = w.split(' '); return `--allow "${method} ${new URL(url!).origin === run.origin ? new URL(url!).pathname : url}"`; }).join('\n'))}</pre></article>` : ''}
</main>
<script>
for (const button of document.querySelectorAll('button')) button.addEventListener('click', async () => {
  const details = button.closest('article').querySelector('details');
  const text = details.querySelector('.prompt');
  try {
    await navigator.clipboard.writeText(text.textContent);
    button.textContent = 'Copied';
  } catch {
    details.open = true;
    getSelection().selectAllChildren(text);
    button.textContent = 'Selected below, copy it from there';
  }
  setTimeout(() => { button.textContent = 'Copy fix prompt'; }, 2500);
});
</script>
</body>
</html>
`;
}
