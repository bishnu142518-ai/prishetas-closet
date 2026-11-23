/* ============================================================
   db.js — local persistence (IndexedDB)
   The app is offline-first: everything lives here, and the
   cloud (Supabase) is an optional mirror on top.
   ============================================================ */

const DB_NAME = "prishetas-closet";
const DB_VERSION = 1;
export const STORES = ["items", "outfits", "history", "photos", "meta"];

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: name === "meta" ? "key" : "id" });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  // small helper: turn an IDBRequest into a promise
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function all(store) {
  const db = await openDB();
  return wrap(db.transaction(store, "readonly").objectStore(store).getAll());
}

export async function get(store, id) {
  const db = await openDB();
  return wrap(db.transaction(store, "readonly").objectStore(store).get(id));
}

export async function put(store, value) {
  const db = await openDB();
  const t = db.transaction(store, "readwrite");
  t.objectStore(store).put(value);
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve(value);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function putMany(store, values) {
  if (!values.length) return;
  const db = await openDB();
  const t = db.transaction(store, "readwrite");
  const os = t.objectStore(store);
  for (const v of values) os.put(v);
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function remove(store, id) {
  const db = await openDB();
  const t = db.transaction(store, "readwrite");
  t.objectStore(store).delete(id);
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/* photos live in their own store so the wardrobe list stays light */
export const getPhoto = (itemId) => get("photos", itemId);
export async function setPhoto(itemId, dataUrl) {
  return put("photos", { id: itemId, dataUrl });
}
export const delPhoto = (itemId) => remove("photos", itemId);

/* key/value meta (settings, cloud config, session) */
export async function getMeta(key, fallback = null) {
  const row = await get("meta", key);
  return row ? row.value : fallback;
}
export const setMeta = (key, value) => put("meta", { key, value });

export async function clearAll() {
  const db = await openDB();
  const t = db.transaction(STORES, "readwrite");
  for (const name of STORES) t.objectStore(name).clear();
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
