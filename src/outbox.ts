import type { Pending } from './syncQueue.ts';

const prefix = 'pte-outbox-v1:';
const table = 'operations';

// Synchronous handoff for existing editors. A reload between the click and
// IndexedDB commit recovers exactly the same operation ID from this journal.
export function createOutbox(storage: Storage, factory: IDBFactory) {
  let database: Promise<IDBDatabase> | undefined;
  function open() {
    return database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open('pte-outbox', 1);
      request.onupgradeneeded = () => request.result.createObjectStore(table, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch(error => { database = undefined; throw error; });
  }
  async function write(edit: (store: IDBObjectStore) => void) {
    const db = await open();
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(table, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      edit(tx.objectStore(table));
    });
  }
  async function transfer(rows: Pending[]) {
    if (!rows.length) return;
    await write(store => {
      for (const row of rows) {
        const read = store.getKey(row.id);
        read.onsuccess = () => {
          if (!read.result && storage.getItem(prefix + row.id)) store.add(row);
        };
      }
    });
    for (const row of rows) storage.removeItem(prefix + row.id);
  }
  return {
    stage(row: Pending) {
      const json = JSON.stringify(row);
      storage.setItem(prefix + row.id, json);
      return transfer([JSON.parse(json)]);
    },
    async all(): Promise<Pending[]> {
      const staged: Pending[] = [];
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
      for (const key of keys) {
        if (!key?.startsWith(prefix)) continue;
        const raw = storage.getItem(key);
        if (raw) staged.push(JSON.parse(raw));
      }
      await transfer(staged);
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction(table).objectStore(table).getAll();
        request.onsuccess = () => resolve(request.result.sort((a: Pending, b: Pending) => a.created - b.created));
        request.onerror = () => reject(request.error);
      });
    },
    async update(row: Pending) {
      const saved = JSON.parse(JSON.stringify(row));
      await write(store => {
        const request = store.getKey(row.id);
        request.onsuccess = () => { if (request.result) store.put(saved); };
      });
    },
    async remove(ids: string[]) {
      if (!ids.length) return;
      for (const id of ids) storage.removeItem(prefix + id);
      await write(store => { for (const id of ids) store.delete(id); });
    },
  };
}
