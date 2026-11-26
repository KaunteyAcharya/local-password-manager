import type { EntryBlob, Header, PendingBlob } from './schema';

type Name = 'meta' | 'entries' | 'pending';
export interface Change { header?: Header; put?: EntryBlob[]; del?: string[] }

/** Every change lands in one strict-durability IndexedDB transaction, so a crash leaves the old or the new vault, never a mix. */
export class Store {
  private db?: Promise<IDBDatabase>;
  constructor(private name = 'localvault') {}

  private open() {
    return this.db ??= new Promise((res, rej) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('meta'); r.result.createObjectStore('entries', { keyPath: 'id' }); r.result.createObjectStore('pending', { keyPath: 'id' }); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  private async tx<T>(names: Name[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
    const db = await this.open();
    return new Promise((res, rej) => {
      const t = db.transaction(names, mode, { durability: 'strict' });
      const q = fn(t);
      t.oncomplete = () => res(q ? q.result : (undefined as T));
      t.onerror = t.onabort = () => rej(t.error ?? new Error('Storage transaction failed'));
    });
  }
  header = () => this.tx<Header | undefined>(['meta'], 'readonly', t => t.objectStore('meta').get('header'));
  entries = () => this.tx<EntryBlob[]>(['entries'], 'readonly', t => t.objectStore('entries').getAll());
  pending = () => this.tx<PendingBlob[]>(['pending'], 'readonly', t => t.objectStore('pending').getAll());
  addPending = (p: PendingBlob) => this.tx<void>(['pending'], 'readwrite', t => void t.objectStore('pending').put(p));
  delPending = (ids: string[]) => this.tx<void>(['pending'], 'readwrite', t => ids.forEach(i => t.objectStore('pending').delete(i)));
  commit = (c: Change) => this.tx<void>(['meta', 'entries'], 'readwrite', t => {
    c.put?.forEach(b => t.objectStore('entries').put(b));
    c.del?.forEach(i => t.objectStore('entries').delete(i));
    if (c.header) t.objectStore('meta').put(c.header, 'header');
  });
}
