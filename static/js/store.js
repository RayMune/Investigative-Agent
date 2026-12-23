const DB = 'ija';
const VER = 1;
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, VER);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('chunks')) d.createObjectStore('chunks');
        if (!d.objectStoreNames.contains('texts')) d.createObjectStore('texts');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

export const idbGet = (store, key) => tx(store, 'readonly', s => s.get(key));
export const idbPut = (store, key, val) => tx(store, 'readwrite', s => s.put(val, key));
export const idbDel = (store, key) => tx(store, 'readwrite', s => s.delete(key));

export async function idbDelPrefix(store, prefix) {
  const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  return tx(store, 'readwrite', s => s.delete(range));
}
