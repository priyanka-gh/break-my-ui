import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { MODES, type ModeId } from '../shared/types.ts';
import type { View, ViewResult } from './view.ts';

const token = document.querySelector<HTMLMetaElement>('meta[name="token"]')!.content;
const STATUS_WORD = { problem: 'Problem', check: 'Check this', passed: 'Passed', skipped: 'Skipped' } as const;
const ABOUT: Record<ModeId, string> = {
  data: 'Empty, failing, slow and very long data',
  language: 'Longer text and right to left',
  access: 'Keyboard use and labels',
  input: 'Tries your forms without really sending them',
  design: 'Colours, spacing and type',
};

class Failed extends Error {
  needsLogin: boolean;
  constructor(message: string, needsLogin = false) { super(message); this.needsLogin = needsLogin; }
}
async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, body === undefined ? { headers: { 'x-token': token } } : { method: 'POST', headers: { 'x-token': token }, body: JSON.stringify(body) })
    .catch(() => { throw new Failed('BreakMyUI is not running any more. Start it again in Terminal, then reload this page.'); });
  const answer = await response.json();
  if (!response.ok) throw new Failed(answer.error.message, answer.error.needsLogin);
  return answer;
}
const link = (path: string, more: Record<string, string> = {}) => `/${path}?${new URLSearchParams({ token, ...more })}`;

const remembered = (() => {
  try {
    const { url, modes } = JSON.parse(localStorage.getItem('last') ?? '{}');
    return { url: String(url ?? ''), modes: Array.isArray(modes) ? MODES.map((m) => m.id).filter((id) => modes.includes(id)) : null };
  } catch {
    return { url: '', modes: null };
  }
})();

function App() {
  const [view, setView] = useState<View | null>(null);
  const [url, setUrl] = useState(remembered.url);
  const [modes, setModes] = useState<ModeId[]>(remembered.modes ?? ['data', 'language', 'access']);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<Failed | null>(null);
  const [busy, setBusy] = useState('');

  const refresh = useCallback(async () => setView(await call<View>('state')), []);
  const attempt = async (name: string, task: () => Promise<unknown>) => {
    setBusy(name);
    setFailure(null);
    try {
      await task();
      await refresh();
    } catch (error) {
      setFailure(error instanceof Failed ? error : new Failed(String(error)));
    }
    setBusy('');
  };

  const watching = view?.status === 'running' || !!view?.loginOpen;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let ended = false;
    const look = async () => {
      await refresh().catch((e) => { if (!ended) setFailure(e); });
      if (!ended && watching) timer = setTimeout(look, 600);
    };
    void look();
    return () => { ended = true; clearTimeout(timer); };
  }, [watching, refresh]);

  useEffect(() => {
    if (!url.trim()) return setSaved(false);
    const timer = setTimeout(() => { void call<{ saved: boolean }>('saved', { url }).then((r) => setSaved(r.saved), () => {}); }, 300);
    return () => clearTimeout(timer);
  }, [url, view?.loginOpen]);

  const running = view?.status === 'running';
  const start = (e: FormEvent) => {
    e.preventDefault();
    try { localStorage.setItem('last', JSON.stringify({ url, modes })); } catch { /* Only a convenience. */ }
    void attempt('run', () => call('run', { url, modes }));
  };
  const problem = failure ?? (view?.status === 'failed' ? view.error : null);

  return (
    <div className="layout">
      <aside>
        <h1>BreakMyUI</h1>
        <form onSubmit={start}>
          <label className="field">
            <span>Page to test</span>
            <input type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="localhost:3000/orders" value={url} onChange={(e) => setUrl(e.target.value)} disabled={running} required />
          </label>
          <fieldset disabled={running}>
            <legend>What to test</legend>
            {MODES.map((m) => (
              <label key={m.id} className="option">
                <input type="checkbox" checked={modes.includes(m.id)} onChange={(e) => setModes(MODES.map((x) => x.id).filter((id) => (id === m.id ? e.target.checked : modes.includes(id))))} />
                <span>{m.name}<small>{ABOUT[m.id]}</small></span>
              </label>
            ))}
          </fieldset>
          {running
            ? <button type="button" className="primary" disabled={busy === 'stop'} onClick={() => attempt('stop', () => call('stop', {}))}>Stop</button>
            : <button className="primary" disabled={!modes.length || !!busy}>Break this page</button>}
        </form>
        <section className="login" aria-label="Login">
          {view?.loginOpen ? (
            <>
              <p>Log in to {view.loginOpen.replace(/^https?:\/\//, '')} in the window that opened. Come back when you can see your page.</p>
              <div className="row">
                <button disabled={!!busy} onClick={() => attempt('login', () => call('loginDone', {}))}>I’m logged in</button>
                <button className="plain" disabled={!!busy} onClick={() => attempt('login', () => call('loginCancel', {}))}>Cancel</button>
              </div>
            </>
          ) : saved ? (
            <>
              <p>Using your saved login for this site.</p>
              <button className="plain" disabled={running || !!busy} onClick={() => attempt('login', async () => { await call('logout', { url }); setSaved(false); })}>Delete it</button>
            </>
          ) : (
            <>
              <p>Does this page need a login?</p>
              <button className="plain" disabled={running || !!busy || !url.trim()} onClick={() => attempt('login', () => call('login', { url }))}>{busy === 'login' ? 'Opening a window' : 'Log in once'}</button>
            </>
          )}
        </section>
      </aside>
      <main>
        {problem && (
          <div className="alert" role="alert">
            <p>{problem.message}</p>
            {problem.needsLogin && !view?.loginOpen && <button disabled={!!busy} onClick={() => attempt('login', () => call('login', { url }))}>Log in once</button>}
          </div>
        )}
        {view && <Results view={view} busy={busy} onShow={(id) => attempt(`show ${id}`, () => call('show', { id }))} />}
      </main>
    </div>
  );
}

function Results({ view, busy, onShow }: { view: View; busy: string; onShow: (id: string) => void }) {
  const { run, status } = view;
  if (status === 'failed') return null;
  if (status === 'idle') {
    return (
      <div className="intro">
        <h2>See how your page breaks</h2>
        <p>Start your app, enter the address of one of its pages, and click “Break this page”. Problems appear here with a picture of each one.</p>
      </div>
    );
  }
  const running = status === 'running';
  const found = run?.results.filter((r) => r.problems.length) ?? [];
  const rest = run?.results.filter((r) => !r.problems.length) ?? [];
  const title = running ? (run?.total ? `${run.step} of ${run.total} checks done` : 'Loading the normal page') : run?.nothing ? 'Nothing to test here' : status === 'stopped' ? 'You stopped this test' : run?.headline;
  return (
    <>
      <header>
        <h2 role="status">{title}</h2>
        {run && <p className="quiet">{run.url.replace(/^https?:\/\//, '')}</p>}
        {running && <progress {...(run?.total ? { value: run.step, max: run.total } : {})} aria-label="Test progress" />}
        {run?.message && <p>{run.message}</p>}
        {status === 'done' && !run?.nothing && (
          <div className="row">
            <a className="button" href={link('report')}>Save report</a>
            {run?.canExport && <a className="button" href={link('tests')}>Save as Playwright tests</a>}
          </div>
        )}
      </header>
      {run && found.map((r) => <Finding key={`${view.runId} ${r.id}`} view={view} result={r} busy={busy} onShow={onShow} />)}
      {rest.length > 0 && (
        <article>
          <h3>{found.length ? 'Everything else' : 'Checks'}</h3>
          <ul className="rest">
            {rest.map((r) => <li key={r.id}><b>{r.label}</b><span className={r.status}>{STATUS_WORD[r.status]}</span><span className="quiet">{r.note}</span></li>)}
          </ul>
        </article>
      )}
      {!running && !!run?.blocked.length && (
        <article>
          <h3>Calls that send data</h3>
          <p>These were blocked to protect your data: {run.blocked.map((b) => b.replace(/https?:\/\/[^/]+/, '')).join(', ')}.</p>
        </article>
      )}
    </>
  );
}

function Finding({ view, result: r, busy, onShow }: { view: View; result: ViewResult; busy: string; onShow: (id: string) => void }) {
  const [copied, setCopied] = useState('Copy fix prompt');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(r.prompt);
      setCopied('Copied');
    } catch {
      setCopied('Copy failed');
    }
    setTimeout(() => setCopied('Copy fix prompt'), 1500);
  };
  const run = String(view.runId);
  const opening = busy === `show ${r.id}`;
  return (
    <article>
      <div>
        <p className={`status ${r.status}`}>{STATUS_WORD[r.status]}</p>
        <h3>{r.label}</h3>
        <p className="quiet">{r.change}.</p>
      </div>
      {r.problems.map((p) => <div key={p.title}><h4>{p.title}{p.severity === 'check' && r.status === 'problem' && ' (check this)'}</h4><p>{p.detail} {p.expected}</p></div>)}
      {r.hasShot && (
        <div className="shots">
          {view.run!.hasNormal && <figure><img src={link('shot', { run })} alt="The page with its normal data" /><figcaption>Normal</figcaption></figure>}
          <figure><img src={link('shot', { run, id: r.id })} alt={`The page during the ${r.label} check`} /><figcaption>{r.label}</figcaption></figure>
        </div>
      )}
      <div className="row">
        <button onClick={copy} aria-label={copied === 'Copy fix prompt' ? `Copy fix prompt for ${r.label}` : copied}>{copied}</button>
        <button disabled={!!busy || view.status === 'running'} onClick={() => onShow(r.id)} aria-label={`Show me live: ${r.label}`}>{opening ? 'Opening a window' : 'Show me live'}</button>
      </div>
      {r.errors.length > 0 && <details><summary>Uncaught errors</summary><pre>{r.errors.join('\n')}</pre></details>}
      <details><summary>Read the fix prompt</summary><pre>{r.prompt}</pre></details>
    </article>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
