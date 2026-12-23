import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DesignRulesForm } from './DesignRulesForm.tsx';
import { Scenarios } from './Scenarios.tsx';
import { canExport, playwrightTests } from '../shared/playwright.ts';
import { fixPrompt } from '../shared/prompt.ts';
import { allowKey, MODES, stateInfo, STATES, type ModeId, type Run, type Scenario, type StateId, type StateResult } from '../shared/types.ts';
import { send, useTab, type Page } from './useTab.ts';

const STATUS_WORD = { problem: 'Problem', check: 'Check this', passed: 'Passed', skipped: 'Skipped' } as const;
const ORDER = { problem: 0, check: 1, passed: 2, skipped: 3 } as const;
const shortCall = (key: string) => new URL(key).pathname;
const nameOf = (r: StateResult) => r.name ?? stateInfo(r.state).name;
/** The call a result is about, when the page makes several. */
const named = (run: Run, r: StateResult) => (run.targets.length > 1 && r.targets.length === 1 ? shortCall(r.targets[0]!) : '');

export function App() {
  const { tabId, page, run, refresh } = useTab();
  const [failure, setFailure] = useState('');
  const [modes, setModes] = useState<ModeId[]>(['data', 'language', 'access']);
  const [open, setOpen] = useState<string | null>(null);

  const attempt = async (task: () => Promise<unknown>) => {
    setFailure('');
    try {
      await task();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    }
  };

  useEffect(() => { if (run?.status === 'running') setOpen(null); }, [run?.status]);

  if (tabId === null || page.kind === 'loading') return <Shell>{null}</Shell>;

  if (run?.status === 'running') {
    return (
      <Shell place={run.origin + run.path}>
        <Running run={run} onStop={() => attempt(() => send({ type: 'stop', tabId }))} />
      </Shell>
    );
  }
  if (page.kind !== 'ready') return <Shell><Blocked page={page} tabId={tabId} attempt={attempt} refresh={refresh} />{failure && <Alert>{failure}</Alert>}</Shell>;

  const report = run && run.origin === page.origin && run.path === page.path ? run : null;
  const config = page.config && page.config.state !== 'baseline' ? page.config : null;
  const start = (targets?: string[]) => attempt(() => send({ type: 'run', tabId, modes, targets }));
  const reset = () => attempt(() => send({ type: 'reset', tabId }));
  const show = (state: StateId, from: { targets: string[]; longKeys: string[]; baseIndicators: number }, scenario?: Scenario) =>
    attempt(() => send({ type: 'apply', tabId, state, targets: from.targets, longKeys: from.longKeys, baseIndicators: from.baseIndicators, scenario }));
  const replay = (r: StateResult) => { if (report) void show(r.state, { ...report, targets: r.targets }, r.scenario); };
  const detail = report?.results.find((r) => r.id === open);

  return (
    <Shell place={page.origin + page.path}>
      {config && (
        <div className="notice" role="status">
          <span>Test data is on: {config.scenario?.name ?? stateInfo(config.state as StateId).name}</span>
          <button className="small" onClick={reset}>Reset</button>
        </div>
      )}
      {failure && <Alert>{failure}</Alert>}
      {report && detail ? (
        <Detail run={report} result={detail} onBack={() => setOpen(null)} onReplay={() => replay(detail)} />
      ) : (
        <>
          <Start key={page.origin + page.path} page={page} tabId={tabId} canTry={!config} modes={modes} onModes={setModes} onRun={start} onTry={(state, targets, scenario) => show(state, { targets, longKeys: page.snap.longKeys, baseIndicators: page.snap.indicators }, scenario)} />
          {report && <Report run={report} onOpen={setOpen} onReplay={replay} />}
        </>
      )}
    </Shell>
  );
}

function Shell({ place, children }: { place?: string; children: ReactNode }) {
  return (
    <main>
      <header>
        <h1>BreakMyUI</h1>
        {place && <p className="place" title={place}>{place.replace(/^https?:\/\//, '')}</p>}
      </header>
      {children}
    </main>
  );
}

const Alert = ({ children }: { children: ReactNode }) => <p className="alert" role="alert">{children}</p>;

function Blocked({ page, tabId, attempt, refresh }: { page: Page; tabId: number; attempt: (t: () => Promise<unknown>) => void; refresh: () => Promise<void> }) {
  if (page.kind === 'locked') {
    const allow = () => attempt(async () => {
      if (!(await chrome.permissions.request({ origins: [page.pattern] }))) return;
      await send({ type: 'register', pattern: page.pattern });
      await chrome.tabs.reload(tabId);
      await refresh();
    });
    return (
      <section>
        <h2>Allow {page.host}?</h2>
        <p>BreakMyUI only works on local sites until you allow another one. It will be able to read and change this site's responses in your browser.</p>
        <button className="primary" onClick={allow}>Allow this site</button>
      </section>
    );
  }
  if (page.kind === 'reload') {
    return (
      <section>
        <h2>Reload this page</h2>
        <p>It was opened before BreakMyUI was ready.</p>
        <button className="primary" onClick={() => attempt(() => chrome.tabs.reload(tabId))}>Reload page</button>
      </section>
    );
  }
  return (
    <section>
      <h2>Open a page to test</h2>
      <p>{page.kind === 'unknown' ? 'Go to your app, then click the BreakMyUI icon in the toolbar.' : 'This kind of page cannot be tested. Open your app in this tab.'}</p>
    </section>
  );
}

function Start({ page, tabId, canTry, modes, onModes, onRun, onTry }: {
  page: Extract<Page, { kind: 'ready' }>;
  tabId: number;
  canTry: boolean;
  modes: ModeId[];
  onModes: (modes: ModeId[]) => void;
  onRun: (targets?: string[]) => void;
  onTry: (state: StateId, targets: string[], scenario?: Scenario) => void;
}) {
  const [target, setTarget] = useState('');
  const calls = page.snap.calls;
  const chosen = calls.some((c) => c.key === target) ? target : '';
  const states = STATES.filter((s) => s.id !== 'scenario' && modes.includes(s.mode) && (s.mode !== 'data' || calls.length > 0) && (s.mode !== 'input' || page.snap.forms > 0));
  return (
    <section>
      <button className="primary" disabled={!modes.length} onClick={() => onRun(chosen ? [chosen] : undefined)}>Break this page</button>
      <div className="modes" role="group" aria-label="What to test">
        {MODES.map((m) => (
          <label key={m.id} className="check">
            <input type="checkbox" name={m.name} checked={modes.includes(m.id)} onChange={(e) => onModes(MODES.map((x) => x.id).filter((id) => (id === m.id ? e.target.checked : modes.includes(id))))} />
            {m.name}
          </label>
        ))}
      </div>
      {modes.includes('input') && <p>Input fills in forms and presses their buttons. Everything they try to send is blocked.</p>}
      {modes.includes('design') && <DesignRulesForm key={page.origin} origin={page.origin} tabId={tabId} />}
      {calls.length > 0 && modes.includes('data') && (
        <label className="field">
          <span>API calls to change</span>
          <select value={chosen} onChange={(e) => setTarget(e.target.value)}>
            <option value="">All {calls.length === 1 ? '(1 call)' : `${calls.length} calls`}</option>
            {calls.map((c) => <option key={c.key} value={c.key}>{c.method} {shortCall(c.key)}</option>)}
          </select>
        </label>
      )}
      {calls.length > 0 && modes.includes('data') && <Scenarios key={page.path} origin={page.origin} path={page.path} tabId={tabId} calls={calls} canShow={canTry} onShow={(s) => onTry('scenario', [s.call], s)} />}
      {states.length > 0 && canTry && (
        <div className="field" role="group" aria-label="Look at one state">
          <span>Or look at one state</span>
          <div className="chips">
            {states.map((s) => (
              <button key={s.id} className="small" onClick={() => onTry(s.id, s.mode !== 'data' ? [] : chosen ? [chosen] : calls.map((c) => c.key))}>{s.name}</button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function Running({ run, onStop }: { run: Run; onStop: () => void }) {
  return (
    <section>
      <p className="step" role="status">{run.step ? `${run.step} of ${run.total}: ${run.current}` : run.current}</p>
      <progress value={run.step} max={run.total + 1} aria-label="Run progress" />
      <p>Keep this tab in front so screenshots can be taken.</p>
      <button onClick={onStop}>Stop</button>
    </section>
  );
}

function Report({ run, onOpen, onReplay }: { run: Run; onOpen: (id: string) => void; onReplay: (r: StateResult) => void }) {
  const results = [...run.results].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  const checked = results.filter((r) => r.status !== 'skipped').length;
  const count = (status: StateResult['status']) => results.filter((r) => r.status === status).reduce((n, r) => n + r.problems.length, 0);
  const problems = count('problem');
  const unsure = count('check');
  const title = `${problems} ${problems === 1 ? 'problem' : 'problems'} in ${checked} ${checked === 1 ? 'check' : 'checks'}${unsure ? `, ${unsure} to look at` : ''}`;

  if (run.status === 'nocalls') return <section><h2>Nothing to test here</h2><p>{run.message}</p></section>;
  return (
    <section aria-label="Report">
      {run.message && <p role="status">{run.message}</p>}
      {results.length > 0 && <h2>{title}</h2>}
      <ul className="results">
        {results.map((r) => (
          <li key={r.id} data-status={r.status}>
            <p className="status">{STATUS_WORD[r.status]}</p>
            <h3>{nameOf(r)}{r.problems[0] ? `: ${r.problems[0].title[0]!.toLowerCase() + r.problems[0].title.slice(1)}` : ''}</h3>
            {named(run, r) && <p>{named(run, r)}</p>}
            <p>{r.problems[0]?.detail ?? r.note}</p>
            {r.status !== 'skipped' && (
              <div className="chips">
                {r.problems.length > 0 && <button className="small" onClick={() => onOpen(r.id)} aria-label={`Details for ${nameOf(r)} ${named(run, r)}`.trim()}>Details</button>}
                <button className="small" onClick={() => onReplay(r)} aria-label={`Replay ${nameOf(r)} ${named(run, r)}`.trim()}>Replay</button>
                {r.problems.length > 0 && <CopyPrompt run={run} result={r} />}
              </div>
            )}
          </li>
        ))}
      </ul>
      {run.screenshotsMissing && results.length > 0 && <p>No screenshots this time. Click the BreakMyUI toolbar icon on this page, then run again.</p>}
      {results.some(canExport) && <Export run={run} />}
      <BlockedWrites run={run} />
    </section>
  );
}

function Export({ run }: { run: Run }) {
  const download = () => {
    const url = URL.createObjectURL(new Blob([playwrightTests(run)], { type: 'text/plain' }));
    const name = run.path.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'home';
    Object.assign(document.createElement('a'), { href: url, download: `${name}.breakmyui.spec.ts` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <div className="field">
      <button onClick={download}>Save as Playwright tests</button>
      <p>Turns the Data checks into a test file for your project. Your scenarios are included as you wrote them.</p>
    </div>
  );
}

function CopyPrompt({ run, result }: { run: Run; result: StateResult }) {
  const [label, setLabel] = useState('Copy fix prompt');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fixPrompt(run, result));
      setLabel('Copied');
    } catch {
      setLabel('Copy failed');
    }
    setTimeout(() => setLabel('Copy fix prompt'), 1500);
  };
  return <button className="small" onClick={copy}>{label}</button>;
}

function Detail({ run, result, onBack, onReplay }: { run: Run; result: StateResult; onBack: () => void; onReplay: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section className="detail">
      <button className="back" onClick={onBack}>Back to report</button>
      <h2 ref={heading} tabIndex={-1}>{nameOf(result)}</h2>
      <p>{stateInfo(result.state).change}.{named(run, result) && ` Call: ${named(run, result)}`}</p>
      {result.problems.map((p) => (
        <div key={p.title}>
          <h3>{p.title}{p.severity === 'check' && ' (check this)'}</h3>
          <p>{p.detail} {p.expected}</p>
        </div>
      ))}
      <div className="chips">
        <button onClick={onReplay}>Replay</button>
        <CopyPrompt run={run} result={result} />
      </div>
      {result.screenshot && run.baselineShot && (
        <div className="shots">
          <figure><img src={run.baselineShot} alt="The page with its normal data" /><figcaption>Normal</figcaption></figure>
          <figure><img src={result.screenshot} alt={`The page in the ${nameOf(result)} state`} /><figcaption>{nameOf(result)}</figcaption></figure>
        </div>
      )}
      {result.errors.length > 0 && <><h3>Uncaught errors</h3>{result.errors.map((e) => <pre key={e}>{e}</pre>)}</>}
      <details>
        <summary>Read the fix prompt</summary>
        <pre>{fixPrompt(run, result)}</pre>
      </details>
    </section>
  );
}

function BlockedWrites({ run }: { run: Run }) {
  const [allowed, setAllowed] = useState<string[]>([]);
  const key = allowKey(run.origin);
  useEffect(() => { void chrome.storage.local.get(key).then((s) => setAllowed((s[key] as string[]) ?? [])); }, [key]);
  const save = async (next: string[]) => {
    await chrome.storage.local.set({ [key]: next });
    setAllowed(next);
  };
  const all = [...new Set([...run.blocked, ...allowed])];
  if (!all.length) return null;
  return (
    <fieldset>
      <legend>Calls that send data</legend>
      <p>These were blocked to protect your data. Allow one only if the page cannot load without it.</p>
      {all.map((w) => {
        const [method, url] = w.split(' ') as [string, string];
        return (
          <label key={w} className="check">
            <input type="checkbox" checked={allowed.includes(w)} onChange={(e) => save(e.target.checked ? [...allowed, w] : allowed.filter((a) => a !== w))} />
            Allow {method} {shortCall(url)}
          </label>
        );
      })}
    </fieldset>
  );
}
