import { useCallback, useEffect, useState } from 'react';
import { routeOf, runKey, type Message, type PageConfig, type Run, type Snapshot } from '../shared/types.ts';

export type Page =
  | { kind: 'loading' }
  | { kind: 'unknown' }
  | { kind: 'unsupported' }
  | { kind: 'locked'; host: string; pattern: string }
  | { kind: 'reload' }
  | { kind: 'ready'; origin: string; path: string; snap: Snapshot; config: PageConfig | null };

const pinned = Number(new URLSearchParams(location.search).get('tabId')) || null;

async function readPage(tabId: number): Promise<Page> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url) return { kind: 'unknown' };
  const url = new URL(tab.url);
  if (!/^https?:$/.test(url.protocol)) return { kind: 'unsupported' };
  const pattern = `${url.protocol}//${url.hostname}/*`;
  if (!(await chrome.permissions.contains({ origins: [pattern] }))) return { kind: 'locked', host: url.hostname, pattern };
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const page = window.__breakMyUI;
        return page ? { snap: page.peek(), config: page.config, url: location.href } : null;
      },
    });
    if (!frame?.result) return { kind: 'reload' };
    const { snap, config, url: at } = frame.result;
    return { kind: 'ready', snap, config, origin: new URL(at).origin, path: routeOf(new URL(at)) };
  } catch {
    return { kind: 'unsupported' };
  }
}

export async function send(message: Message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (!reply?.ok) throw new Error(reply?.error ?? 'BreakMyUI did not respond.');
}

export function useTab() {
  const [tabId, setTabId] = useState<number | null>(pinned);
  const [page, setPage] = useState<Page>({ kind: 'loading' });
  const [run, setRun] = useState<Run | null>(null);

  const refresh = useCallback(async () => {
    if (tabId === null) return;
    setPage(await readPage(tabId).catch((): Page => ({ kind: 'unknown' })));
  }, [tabId]);

  useEffect(() => {
    if (pinned) return;
    const find = async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      setTabId(tab?.id ?? null);
    };
    void find();
    chrome.tabs.onActivated.addListener(find);
    return () => chrome.tabs.onActivated.removeListener(find);
  }, []);

  useEffect(() => {
    if (tabId === null) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    setRun(null);
    setPage({ kind: 'loading' });
    void refresh();
    void chrome.storage.session.get(runKey(tabId)).then((saved) => { if (live) setRun((saved[runKey(tabId)] as Run) ?? null); });

    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const change = changes[runKey(tabId)];
      if (area === 'session' && change) setRun((change.newValue as Run) ?? null);
    };
    const onUpdated = (id: number, info: { status?: string; url?: string }) => {
      if (id !== tabId || (info.status !== 'complete' && !info.url)) return;
      void refresh();
      // Calls often finish just after the page does.
      clearTimeout(timer);
      timer = setTimeout(refresh, 1200);
    };
    chrome.storage.onChanged.addListener(onStorage);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      live = false;
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(onStorage);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, [tabId, refresh]);

  return { tabId, page, run, refresh };
}
