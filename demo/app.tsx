import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

interface Order { id: number; customer: string; item: string; status: string; total: number }
interface Reply { orders: Order[]; total: number }

const useXhr = new URLSearchParams(location.search).has('xhr');

function getOrders(): Promise<{ ok: boolean; body: Reply }> {
  if (!useXhr) return fetch('/api/orders').then(async (r) => ({ ok: r.ok, body: await r.json() }));
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/orders');
    xhr.onload = () => resolve({ ok: xhr.status < 400, body: JSON.parse(xhr.responseText) });
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.send();
  });
}

const Rows = ({ orders }: { orders: Order[] }) => (
  <table>
    <thead><tr><th>Order</th><th>Customer</th><th>Item</th><th>Status</th><th>Total</th></tr></thead>
    <tbody>
      {orders.map((o) => (
        <tr key={o.id}><td>#{o.id}</td><td className="customer">{o.customer}</td><td>{o.item}</td><td>{o.status}</td><td>${o.total}</td></tr>
      ))}
    </tbody>
  </table>
);

/** Four planted bugs, one per state. */
function BrokenOrders() {
  const [data, setData] = useState<Reply | null>(null);
  useEffect(() => {
    // Bug (Error): never checks whether the call worked, so rendering crashes.
    void getOrders().then(({ body }) => setData(body));
  }, []);
  // Bug (Slow): shows only the heading while waiting.
  if (!data) return <><h1>Orders</h1></>;
  return (
    <>
      <h1>Orders</h1>
      <p>{data.total} orders</p>
      {/* Bug (Empty): a table header with no rows. Bug (Long text): cells never wrap; see .broken in demo.css. */}
      <div className="card broken"><Rows orders={data.orders} /></div>
    </>
  );
}

function FixedOrders() {
  const [data, setData] = useState<Reply | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    getOrders().then(({ ok, body }) => (ok ? setData(body) : setFailed(true)), () => setFailed(true));
  };
  useEffect(load, []);
  return (
    <>
      <h1>Orders</h1>
      {location.search.includes('slowfile') && <img src="/slow.png" alt="" />}
      {failed ? (
        <div role="alert"><p>We couldn't load your orders.</p><button onClick={load}>Try again</button></div>
      ) : !data ? (
        <p role="status">Loading orders…</p>
      ) : data.orders.length === 0 ? (
        <p>No orders yet. New orders will appear here.</p>
      ) : (
        <><p>{data.total} orders</p><div className="card"><Rows orders={data.orders} /></div></>
      )}
    </>
  );
}

/** Two calls, and a copy of the orders kept in localStorage. Fails badly on each call separately. */
function SavedOrders() {
  const [me, setMe] = useState<{ name: string } | null>(null);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    void fetch('/api/me').then(async (r) => (r.ok ? setMe(await r.json()) : setFailure(JSON.stringify({ message: 'Request failed with status 500', stack: 'Error: Request failed at getUser (http://localhost/app.js:1:1)' }))));
  }, []);
  if (failure) return <>{failure}</>;
  return me ? <><p>Signed in as {me.name}</p><SavedList /></> : <p>Loading…</p>;
}
function SavedList() {
  const [orders, setOrders] = useState<Order[]>(() => JSON.parse(localStorage.getItem('orders') ?? '[]'));
  useEffect(() => {
    void getOrders().then(({ ok, body }) => {
      if (!ok) return;
      setOrders(body.orders);
      localStorage.setItem('orders', JSON.stringify(body.orders));
    });
  }, []);
  return <><h1>Orders</h1>{orders.length ? <Rows orders={orders} /> : <p>No orders yet. New orders will appear here.</p>}</>;
}

/** Handles an expired session well (/session) or by reloading forever (/loop). */
function Session({ onExpired }: { onExpired: () => void }) {
  const [text, setText] = useState('Loading…');
  useEffect(() => {
    void fetch('/api/me').then(async (r) => {
      if (r.status === 401) onExpired();
      else setText(r.ok ? `Signed in as ${(await r.json()).name}` : 'Something went wrong. Please try again.');
    });
  }, []);
  return <p>{text}</p>;
}

/** Keeps its orders and a login token in IndexedDB. */
function DatabaseOrders() {
  const [view, setView] = useState<{ user: string; orders: Order[] } | null>(null);
  useEffect(() => {
    const opening = indexedDB.open('shop', 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore('orders', { keyPath: 'id' });
      opening.result.createObjectStore('login');
    };
    opening.onsuccess = async () => {
      const db = opening.result;
      const login = db.transaction('login').objectStore('login').get('user');
      const user = await new Promise<string>((r) => { login.onsuccess = () => r(login.result ?? 'nobody'); });
      const { ok, body } = await getOrders();
      if (!ok) return setView({ user, orders: [] });
      const store = db.transaction('orders', 'readwrite').objectStore('orders');
      store.clear();
      body.orders.forEach((o) => store.put(o));
      setView({ user, orders: body.orders });
    };
  }, []);
  if (!view) return <p>Loading…</p>;
  return <><p>Database user: {view.user}</p>{view.orders.length ? <Rows orders={view.orders} /> : <p>No orders yet. New orders will appear here.</p>}</>;
}

const WORDS = {
  en: { title: 'Settings', save: 'Save changes', intro: 'Choose how we contact you.', help: 'Need help?' },
  de: { title: 'Einstellungen', save: 'Änderungen speichern', intro: 'Wählen Sie, wie wir Sie kontaktieren.', help: 'Brauchen Sie Hilfe?' },
};
function Settings({ broken }: { broken?: boolean }) {
  const t = navigator.language.startsWith('de') ? WORDS.de : WORDS.en;
  return (
    <div className={broken ? 'lang-broken' : 'lang-fixed'}>
      <div className="toolbar"><strong>{t.title}</strong><button>{t.save}</button></div>
      <p>{t.intro}</p>
      {/* Bug: this text never went into the translations. */}
      <p>{broken ? 'Need help?' : t.help}</p>
      {/* English words in one line keep their order when the page flips, which is correct. */}
      {!broken && <p><span>{t.title}</span> <b>{t.intro}</b> <a href="#help">{t.help}</a><span className="only-heard">{t.save}</span></p>}
    </div>
  );
}

/** The broken one never checks its fields, sends twice and renders typed HTML. */
function MessageForm({ broken }: { broken?: boolean }) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (!broken && !text.trim()) return setProblem('Please write a message first.');
    setProblem('');
    setBusy(true);
    const r = await fetch('/api/messages', { method: 'POST', body: JSON.stringify({ text }) });
    setBusy(false);
    if (!r.ok) setProblem('Your message could not be sent.');
  };
  return (
    <form className="message" onSubmit={submit}>
      <h1>Contact us</h1>
      <label>Message <textarea value={text} onChange={(e) => setText(e.target.value)} /></label>
      <button disabled={!broken && busy}>Send</button>
      {problem && <p role="alert">{problem}</p>}
      {broken ? <p dangerouslySetInnerHTML={{ __html: text }} /> : <p className="preview">{text}</p>}
    </form>
  );
}
/** Sends by loading a new page, and hides the event from anything listening above it. */
const ClassicForm = () => (
  <form method="post" action="/api/messages" ref={(f) => { f?.addEventListener('submit', (e) => e.stopPropagation()); }}>
    <h1>Classic form</h1><label>Name <input name="name" /></label><button>Send</button>
  </form>
);

const PHOTO = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='60'%3E%3Crect width='80' height='60' fill='%23c9d6cf'/%3E%3C/svg%3E";
/** Shows focus with a script, as Material UI does. */
function ScriptedFocus() {
  const [focused, setFocused] = useState(false);
  return <button className="scripted" onFocus={(e) => { if (e.target.matches(':focus-visible')) setTimeout(setFocused, 40, true); }} onBlur={() => setFocused(false)}>Crop{focused && <i className="ring" />}</button>;
}

/** The broken one has a bug for every Access check. */
const Toolbar = ({ broken }: { broken?: boolean }) => (
  <div className={broken ? 'access-broken' : 'access-fixed'}>
    <h1>Photo</h1>
    <img src={PHOTO} alt={broken ? undefined : 'A pale green square'} />
    <p><button className="plain">Rotate</button> <button className="icon" aria-label={broken ? undefined : 'Delete'}><svg width="16" height="16" aria-hidden="true"><path d="M2 2l12 12M14 2L2 14" stroke="currentColor" /></svg></button></p>
    {broken ? <div className="fake" onClick={() => {}}>Share</div> : <><button onClick={() => {}}>Share</button> <ScriptedFocus /></>}
    <p><label>Notes <textarea onKeyDown={(e) => { if (broken && e.key === 'Tab') e.preventDefault(); }} /></label></p>
    <p>{broken ? <input placeholder="Search photos" /> : <label>Search photos <input /></label>}</p>
  </div>
);

/** The broken one has a stray value for every Design check. */
const Cards = ({ broken }: { broken?: boolean }) => (
  <div className={broken ? 'cards broken-design' : 'cards'}>
    <h1>Plans</h1>
    {['Basic', 'Team', 'Company'].map((name) => <div key={name} className="plan"><strong>{name}</strong><p>Billed every month.</p></div>)}
  </div>
);

// A write on page load, to prove that BreakMyUI blocks it during a run.
if (!['/static', '/lang', '/lang-fixed', '/form', '/form-fixed', '/form-classic', '/access', '/access-fixed', '/design', '/design-fixed'].includes(location.pathname)) void fetch('/api/visits', { method: 'POST' });

/** Keeps its route after the #, like many older apps. */
function HashApp() {
  const [route, setRoute] = useState(location.hash);
  const [text, setText] = useState('Loading...');
  useEffect(() => {
    const follow = () => setRoute(location.hash);
    addEventListener('hashchange', follow);
    if (!location.hash) location.hash = '#/orders';
    void fetch('/api/orders').then(async (r) => {
      if (r.status === 401) location.hash = '#/signin';
      else if (!r.ok) setText('Could not load orders. Try again.');
      else setText(`Orders for ${(await r.json()).orders.map((o: { customer: string }) => o.customer).join(', ') || 'nobody yet'}`);
    });
    return () => removeEventListener('hashchange', follow);
  }, []);
  return route === '#/signin' ? <h1>Sign in</h1> : <><h1>Hash orders</h1><p>{text}</p></>;
}

/** Retries quietly, then shows a message that soon goes away again. */
function RetryingOrders() {
  const [names, setNames] = useState<string[]>([]);
  const [toast, setToast] = useState('');
  useEffect(() => {
    const load = async (attempt: number) => {
      const r = await fetch('/api/orders');
      if (r.ok) return setNames((await r.json()).orders.map((o: { customer: string }) => o.customer));
      if (attempt < 2) return void setTimeout(load, 1500 * (attempt + 1), attempt + 1);
      setToast('Error :(');
      setTimeout(setToast, 2500, '');
    };
    void load(0);
  }, []);
  return <><h1>Retrying orders</h1>{toast && <p>{toast}</p>}<ul>{names.map((n) => <li key={n}>{n}</li>)}</ul></>;
}

/** Never finishes when there are no orders. */
function FreezingOrders() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    void fetch('/api/orders').then((r) => r.json()).then(({ orders }) => {
      while (orders && !orders.length);
      setCount(orders?.length ?? 0);
    });
  }, []);
  return <h1>Orders: {count}</h1>;
}

/** Needs both a cookie and something kept only in this tab. */
const signedIn = () => document.cookie.includes('user=asha') && sessionStorage.getItem('tab') === 'open';
function Members() {
  if (!signedIn()) { location.href = '/signin'; return null; }
  return <FixedOrders />;
}
function SignIn() {
  const enter = () => { document.cookie = 'user=asha; path=/'; sessionStorage.setItem('tab', 'open'); location.href = '/members'; };
  return <><h1>Please sign in</h1><button onClick={enter}>Sign in</button></>;
}

const pages: Record<string, React.ReactNode> = { '/members': <Members />, '/freeze': <FreezingOrders />, '/hash': <HashApp />, '/retry': <RetryingOrders />, '/fixed': <FixedOrders />, '/saved': <SavedOrders />,
  '/session': <Session onExpired={() => { location.href = '/signin'; }} />, '/signin': <SignIn />,
  '/loop': <Session onExpired={() => { location.href = '/loop?again'; }} />, '/db': <DatabaseOrders />,
  '/lang': <Settings broken />, '/lang-fixed': <Settings />,
  '/form': <MessageForm broken />, '/form-fixed': <MessageForm />, '/form-classic': <ClassicForm />,
  '/access': <Toolbar broken />, '/access-fixed': <Toolbar />,
  '/design': <Cards broken />, '/design-fixed': <Cards />, '/static': <h1>No API calls here</h1> };
createRoot(document.getElementById('root')!).render(pages[location.pathname] ?? <BrokenOrders />);
