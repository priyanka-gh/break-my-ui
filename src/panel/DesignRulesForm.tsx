import { useEffect, useState } from 'react';
import { NO_RULES, type DesignRules } from '../shared/design.ts';
import { designKey } from '../shared/types.ts';

const FIELDS: { id: keyof DesignRules; label: string; hint: string }[] = [
  { id: 'colours', label: 'Colours', hint: '#17201c, #ffffff' },
  { id: 'spacing', label: 'Spacing', hint: '4px, 8px, 1rem' },
  { id: 'fonts', label: 'Fonts', hint: 'Inter, Georgia' },
  { id: 'sizes', label: 'Text sizes', hint: '13px, 16px, 1.5rem' },
];

export function DesignRulesForm({ origin, tabId }: { origin: string; tabId: number }) {
  const [rules, setRules] = useState<DesignRules>(NO_RULES);
  const [note, setNote] = useState('');
  const key = designKey(origin);
  useEffect(() => { void chrome.storage.local.get(key).then((s) => setRules({ ...NO_RULES, ...(s[key] as DesignRules) })); }, [key]);
  const save = (next: DesignRules) => {
    setRules(next);
    void chrome.storage.local.set({ [key]: next });
  };
  const readPage = async () => {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: () => window.__breakMyUI?.colourVariables() ?? [] });
    const colours = (frame?.result ?? []) as string[];
    if (colours.length) save({ ...rules, colours: colours.join(', ') });
    setNote(colours.length ? `Added ${colours.length} colours.` : 'This page has no colour variables that can be read.');
  };
  return (
    <details>
      <summary>Your design system</summary>
      <div className="rules">
        <p>Leave a field empty to look only for likely mistakes.</p>
        {FIELDS.map((f) => (
          <label key={f.id} className="field">
            <span>{f.label}</span>
            <input value={rules[f.id]} placeholder={f.hint} onChange={(e) => save({ ...rules, [f.id]: e.target.value })} />
          </label>
        ))}
        <button className="small" onClick={readPage}>Use colours from CSS variables</button>
        {note && <p role="status">{note}</p>}
      </div>
    </details>
  );
}
