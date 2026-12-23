/**
 * While test data is on, the app works on temporary copies of its IndexedDB
 * databases. The real ones are only ever read.
 */
const MARK = '__breakmyui:';
const MAX_RECORDS = 20_000;
const COPY_MS = 5000;
const STALE_MS = 60 * 60 * 1000;

const proto = IDBFactory.prototype;
const real = { open: proto.open, remove: proto.deleteDatabase, list: proto.databases };
const realName = Object.getOwnPropertyDescriptor(IDBDatabase.prototype, 'name')!.get!;

const prefixFor = (token: string) => `${MARK}${token}:`;
const done = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const finished = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = tx.onerror = () => reject(tx.error);
});
const listAll = () => real.list.call(indexedDB);

/** Sends the app to the copies made for this token. */
export function useCopies(token: string) {
  const prefix = prefixFor(token);
  proto.open = function (name: string, version?: number) {
    return version === undefined ? real.open.call(this, prefix + name) : real.open.call(this, prefix + name, version);
  };
  proto.deleteDatabase = function (name: string) {
    return real.remove.call(this, prefix + name);
  };
  proto.databases = async function () {
    return (await real.list.call(this)).filter((d) => d.name?.startsWith(prefix)).map((d) => ({ ...d, name: d.name!.slice(prefix.length) }));
  };
  Object.defineProperty(IDBDatabase.prototype, 'name', {
    configurable: true, enumerable: true,
    get(this: IDBDatabase) {
      const name = realName.call(this) as string;
      return name.startsWith(prefix) ? name.slice(prefix.length) : name;
    },
  });
}

async function copyOne(name: string, target: string) {
  const opening = real.open.call(indexedDB, name);
  // Only happens if the database has just been deleted: do not bring it back.
  opening.onupgradeneeded = () => opening.transaction!.abort();
  const from = await done(opening);
  let to: IDBDatabase | undefined;
  try {
    const stores = [...from.objectStoreNames];
    const making = real.open.call(indexedDB, target, from.version);
    const read = stores.length ? from.transaction(stores, 'readonly') : null;
    const schema = stores.map((s) => {
      const store = read!.objectStore(s);
      return {
        name: s, keyPath: store.keyPath, autoIncrement: store.autoIncrement, count: done(store.count()),
        indexes: [...store.indexNames].map((i) => { const { name, keyPath, unique, multiEntry } = store.index(i); return { name, keyPath, unique, multiEntry }; }),
      };
    });
    making.onupgradeneeded = () => {
      for (const s of schema) {
        const store = making.result.createObjectStore(s.name, { keyPath: s.keyPath, autoIncrement: s.autoIncrement });
        for (const i of s.indexes) store.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
      }
    };
    const counts = await Promise.all(schema.map((s) => s.count));
    to = await done(making);
    if (counts.reduce((a, b) => a + b, 0) > MAX_RECORDS) throw new Error('Too large to copy');
    for (const s of schema) {
      const source = from.transaction(s.name, 'readonly').objectStore(s.name);
      const [values, keys] = await Promise.all([done(source.getAll()), done(source.getAllKeys())]);
      const tx = to.transaction(s.name, 'readwrite');
      const store = tx.objectStore(s.name);
      values.forEach((value, i) => (s.keyPath === null ? store.put(value, keys[i]) : store.put(value)));
      await finished(tx);
    }
  } finally {
    from.close();
    to?.close();
  }
}

/** Copies every database. Returns the names of any that will start empty instead. */
export async function copyDatabases(token: string): Promise<string[]> {
  const prefix = prefixFor(token);
  const names = (await listAll()).map((d) => d.name!).filter((n) => n && !n.startsWith(MARK));
  const empty: string[] = [];
  await Promise.all(names.map(async (name) => {
    const copy = copyOne(name, prefix + name);
    copy.catch(() => {});
    try {
      await Promise.race([copy, new Promise((_, reject) => setTimeout(() => reject(new Error('Too slow to copy')), COPY_MS))]);
    } catch {
      real.remove.call(indexedDB, prefix + name);
      empty.push(name);
    }
  }));
  return empty;
}

/** Deletes the copies for one finished test, and any left by a tab that was closed. */
export async function dropCopies(token: string | null) {
  for (const { name } of await listAll()) {
    if (!name?.startsWith(MARK)) continue;
    const made = Number(name.slice(MARK.length).split('-')[0]);
    if ((token && name.startsWith(prefixFor(token))) || Date.now() - made > STALE_MS) real.remove.call(indexedDB, name);
  }
}
