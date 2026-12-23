import { useEffect, useState } from 'react';
import { checkDraft, ideasPrompt, MAX_DELAY, readIdeas, STATUSES, type Draft } from '../shared/scenarios.ts';
import { scenariosKey, type Call, type Scenario } from '../shared/types.ts';

const pathOf = (key: string) => new URL(key).pathname;

export function Scenarios({ origin, path, tabId, calls, canShow, onShow }: {
  origin: string;
  path: string;
  tabId: number;
  calls: Call[];
  canShow: boolean;
  onShow: (s: Scenario) => void;
}) {
  const key = scenariosKey(origin);
  const [all, setAll] = useState<Scenario[]>([]);
  const [editing, setEditing] = useState<Scenario | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => { void chrome.storage.local.get(key).then((s) => setAll((s[key] as Scenario[]) ?? [])); }, [key]);

  // Read again first, because another panel may have saved something.
  const save = async (change: (list: Scenario[]) => Scenario[]) => {
    const next = change(((await chrome.storage.local.get(key))[key] as Scenario[]) ?? []);
    await chrome.storage.local.set({ [key]: next });
    setAll(next);
  };
  const bodyOf = async (call: string) => {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: (k: string) => window.__breakMyUI?.body(k) ?? '', args: [call] });
    return (frame?.result as string) || '{}';
  };
  const create = async () => {
    const call = calls[0]!.key;
    setAsking(false);
    setEditing({ id: crypto.randomUUID(), path, call, name: '', status: 200, delay: 0, body: await bodyOf(call) });
  };
  const here = all.filter((s) => s.path === path);

  return (
    <details>
      <summary>Your scenarios{here.length > 0 && ` (${here.length})`}</summary>
      <div className="rules">
        {!editing && !here.length && <p>Write your own response for a call. Saved scenarios run with the other Data checks.</p>}
        {!editing && here.length > 0 && (
          <ul className="results">
            {here.map((s) => (
              <li key={s.id}>
                <h3>{s.name}</h3>
                <p>{pathOf(s.call)}, status {s.status}{s.delay > 0 && `, after ${s.delay} s`}</p>
                <div className="chips">
                  {canShow && <button className="small" onClick={() => onShow(s)} aria-label={`Show ${s.name}`}>Show</button>}
                  <button className="small" onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>Edit</button>
                  <button className="small" onClick={() => save((list) => list.filter((x) => x.id !== s.id))} aria-label={`Delete ${s.name}`}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {editing ? (
          <Editor key={editing.id} start={editing} calls={calls} bodyOf={bodyOf} onCancel={() => setEditing(null)}
            onSave={async (s) => { await save((list) => (list.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s])); setEditing(null); }} />
        ) : asking ? (
          <Ideas calls={calls} path={path} onCancel={() => setAsking(false)}
            onAdd={async (call, drafts) => { await save((list) => [...list, ...drafts.map((d) => ({ ...d, id: crypto.randomUUID(), path, call }))]); setAsking(false); }} />
        ) : (
          <div className="chips">
            <button className="small" disabled={!canShow} onClick={create}>New scenario</button>
            <button className="small" onClick={() => setAsking(true)}>Get ideas from AI</button>
          </div>
        )}
      </div>
    </details>
  );
}

function CallPicker({ calls, value, onChange }: { calls: Call[]; value: string; onChange: (key: string) => void }) {
  const keys = [...new Set([value, ...calls.map((c) => c.key)])];
  return (
    <label className="field">
      <span>API call</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>{keys.map((k) => <option key={k} value={k}>GET {pathOf(k)}</option>)}</select>
    </label>
  );
}

function Editor({ start, calls, bodyOf, onSave, onCancel }: {
  start: Scenario;
  calls: Call[];
  bodyOf: (call: string) => Promise<string>;
  onSave: (s: Scenario) => void;
  onCancel: () => void;
}) {
  const [s, setS] = useState(start);
  const [wrong, setWrong] = useState('');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = checkDraft(s);
    setWrong(problem);
    if (!problem) onSave({ ...s, name: s.name.trim() });
  };
  return (
    <form className="rules" onSubmit={submit} noValidate>
      <label className="field"><span>Name</span><input autoFocus value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></label>
      <CallPicker calls={calls} value={s.call} onChange={async (call) => setS({ ...s, call, body: await bodyOf(call) })} />
      <div className="pair">
        <label className="field"><span>Status</span>
          <select value={s.status} onChange={(e) => setS({ ...s, status: Number(e.target.value) })}>{STATUSES.map((x) => <option key={x}>{x}</option>)}</select>
        </label>
        <label className="field"><span>Delay (seconds)</span>
          <input type="number" min={0} max={MAX_DELAY} step="any" value={s.delay} onChange={(e) => setS({ ...s, delay: Number(e.target.value) })} />
        </label>
      </div>
      <label className="field"><span>Response</span><textarea className="code" rows={12} spellCheck={false} value={s.body} onChange={(e) => setS({ ...s, body: e.target.value })} /></label>
      {wrong && <p className="alert" role="alert">{wrong}</p>}
      <p>Saved in this browser only.</p>
      <div className="chips"><button>Save scenario</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

function Ideas({ calls, path, onAdd, onCancel }: { calls: Call[]; path: string; onAdd: (call: string, drafts: Draft[]) => void; onCancel: () => void }) {
  const [call, setCall] = useState(calls[0]!.key);
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [wrong, setWrong] = useState('');
  const prompt = ideasPrompt(calls.find((c) => c.key === call) ?? calls[0]!, path);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setNote('Copied. Paste it into Claude or another assistant.');
    } catch {
      setNote('Copying failed. Open the prompt below and copy it by hand.');
    }
  };
  const add = () => {
    try {
      onAdd(call, readIdeas(reply));
    } catch (error) {
      setWrong(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <div className="rules">
      <CallPicker calls={calls} value={call} onChange={setCall} />
      <p>1. Copy the prompt. It contains field names and types, not your data.</p>
      <button className="small" onClick={copy}>Copy prompt</button>
      {note && <p role="status">{note}</p>}
      <details><summary>Read the prompt</summary><pre>{prompt}</pre></details>
      <label className="field"><span>2. Paste the reply here</span><textarea className="code" rows={6} spellCheck={false} value={reply} onChange={(e) => setReply(e.target.value)} /></label>
      {wrong && <p className="alert" role="alert">{wrong}</p>}
      <div className="chips"><button disabled={!reply.trim()} onClick={add}>Add scenarios</button><button onClick={onCancel}>Cancel</button></div>
    </div>
  );
}
