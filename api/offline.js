import {
  uuid,
  sanitizeText,
  encryptLocalPayload,
  decryptLocalPayload
} from "./security.js";

const DB_NAME = "myq_core_offline_v2";
const DB_VERSION = 1;
const STORE_DRAFTS = "drafts";
const STORE_OUTBOX = "outbox";
const FALLBACK_KEY = "myq_core_offline_fallback_v2";

let dbPromise = null;
let syncInProgress = false;

function emitOfflineChange(detail = {}) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("myq:offline-change", { detail }));
  }
}

export function isOnline() {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

function readFallbackStore() {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      drafts: Array.isArray(parsed?.drafts) ? parsed.drafts : [],
      outbox: Array.isArray(parsed?.outbox) ? parsed.outbox : []
    };
  } catch {
    return { drafts: [], outbox: [] };
  }
}

function writeFallbackStore(data) {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(data));
  } catch {
    void 0;
  }
}

function openOfflineDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
          const ds = db.createObjectStore(STORE_DRAFTS, { keyPath: "id" });
          ds.createIndex("ownerUid", "ownerUid", { unique: false });
          ds.createIndex("module", "module", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          const os = db.createObjectStore(STORE_OUTBOX, { keyPath: "id" });
          os.createIndex("ownerUid", "ownerUid", { unique: false });
          os.createIndex("createdAt", "createdAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbPut(storeName, item) {
  const db = await openOfflineDb();
  if (!db) {
    const fb = readFallbackStore();
    const list = fb[storeName] || [];
    const idx = list.findIndex((x) => x.id === item.id);
    if (idx >= 0) list[idx] = item;
    else list.push(item);
    fb[storeName] = list;
    writeFallbackStore(fb);
    return item;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(item);
    tx.oncomplete = () => resolve(item);
    tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed"));
  });
}

async function idbGet(storeName, id) {
  const db = await openOfflineDb();
  if (!db) {
    const fb = readFallbackStore();
    return (fb[storeName] || []).find((x) => x.id === id) || null;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

async function idbGetAll(storeName) {
  const db = await openOfflineDb();
  if (!db) {
    const fb = readFallbackStore();
    return [...(fb[storeName] || [])];
  }
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => resolve([]);
  });
}

async function idbDelete(storeName, id) {
  const db = await openOfflineDb();
  if (!db) {
    const fb = readFallbackStore();
    fb[storeName] = (fb[storeName] || []).filter((x) => x.id !== id);
    writeFallbackStore(fb);
    return true;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

async function idbClear(storeName) {
  const db = await openOfflineDb();
  if (!db) {
    const fb = readFallbackStore();
    fb[storeName] = [];
    writeFallbackStore(fb);
    return true;
  }
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

export async function saveDeviceDraft(input) {
  const id = input.id || `draft-${uuid()}`;
  const now = new Date().toISOString();
  const encrypted = await encryptLocalPayload(input.data || {});
  const item = {
    id,
    module: sanitizeText(input.module || "CUSTOM", 40),
    customFormId: sanitizeText(input.customFormId || "", 120),
    title: sanitizeText(input.title || input.ref || `${input.module || "Form"} Draft`, 160),
    ref: sanitizeText(input.ref || "", 80),
    ownerUid: sanitizeText(input.ownerUid || "anon", 120),
    program: sanitizeText(input.program || "", 100),
    updatedAt: now,
    createdAt: input.createdAt || now,
    payload: encrypted
  };
  await idbPut(STORE_DRAFTS, item);
  emitOfflineChange({ type: "draft-saved", id, module: item.module });
  return { ...item, data: input.data || {} };
}

export async function getDeviceDraft(id) {
  if (!id) return null;
  const item = await idbGet(STORE_DRAFTS, id);
  if (!item) return null;
  const data = await decryptLocalPayload(item.payload);
  return { ...item, data: data || {} };
}

export async function listDeviceDrafts(ownerUid = "", moduleFilter = "") {
  const all = await idbGetAll(STORE_DRAFTS);
  const filtered = all.filter((item) => {
    if (ownerUid && item.ownerUid !== ownerUid) return false;
    if (moduleFilter && moduleFilter !== "ALL" && item.module !== moduleFilter) return false;
    return true;
  });
  filtered.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  const out = [];
  for (const item of filtered) {
    const data = await decryptLocalPayload(item.payload);
    out.push({ ...item, data: data || {} });
  }
  return out;
}

export async function deleteDeviceDraft(id) {
  if (!id) return false;
  const ok = await idbDelete(STORE_DRAFTS, id);
  emitOfflineChange({ type: "draft-deleted", id });
  return ok;
}

export async function queueOfflineAction(input) {
  const id = input.id || `q-${uuid()}`;
  const now = new Date().toISOString();
  const encrypted = await encryptLocalPayload(input.payload || {});
  const item = {
    id,
    kind: sanitizeText(input.kind || "RECORD_CREATE", 60),
    module: sanitizeText(input.module || "CUSTOM", 40),
    label: sanitizeText(input.label || `${input.module || "Record"} submission`, 180),
    ownerUid: sanitizeText(input.ownerUid || "anon", 120),
    createdAt: now,
    attempts: 0,
    lastError: "",
    payload: encrypted
  };
  await idbPut(STORE_OUTBOX, item);
  emitOfflineChange({ type: "queued", id, module: item.module });
  return { ...item, payloadData: input.payload || {} };
}

export async function listOfflineQueue(ownerUid = "") {
  const all = await idbGetAll(STORE_OUTBOX);
  const filtered = all.filter((item) => !ownerUid || item.ownerUid === ownerUid);
  filtered.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
  const out = [];
  for (const item of filtered) {
    const payloadData = await decryptLocalPayload(item.payload);
    out.push({ ...item, payloadData: payloadData || {} });
  }
  return out;
}

export async function removeOfflineQueueItem(id) {
  if (!id) return false;
  const ok = await idbDelete(STORE_OUTBOX, id);
  emitOfflineChange({ type: "queue-removed", id });
  return ok;
}

export async function updateOfflineQueueItem(id, patch) {
  const cur = await idbGet(STORE_OUTBOX, id);
  if (!cur) return null;
  const next = { ...cur, ...patch };
  await idbPut(STORE_OUTBOX, next);
  emitOfflineChange({ type: "queue-updated", id });
  return next;
}

export async function getOfflineSummary(ownerUid = "") {
  const [drafts, queue] = await Promise.all([
    idbGetAll(STORE_DRAFTS),
    idbGetAll(STORE_OUTBOX)
  ]);
  const draftCount = drafts.filter((d) => !ownerUid || d.ownerUid === ownerUid).length;
  const queueCount = queue.filter((q) => !ownerUid || q.ownerUid === ownerUid).length;
  return {
    online: isOnline(),
    draftCount,
    queueCount,
    totalLocal: draftCount + queueCount
  };
}

export async function syncOfflineQueue(ownerUid, executorFn) {
  if (syncInProgress) return { synced: 0, failed: 0, busy: true };
  if (!isOnline()) return { synced: 0, failed: 0, offline: true };
  if (typeof executorFn !== "function") return { synced: 0, failed: 0 };

  syncInProgress = true;
  emitOfflineChange({ type: "sync-start" });

  let synced = 0;
  let failed = 0;
  const errors = [];

  try {
    const items = await listOfflineQueue(ownerUid);
    for (const item of items) {
      if (!isOnline()) break;
      try {
        await executorFn(item);
        await idbDelete(STORE_OUTBOX, item.id);
        synced++;
      } catch (err) {
        failed++;
        const msg = sanitizeText(err?.message || "Sync failed", 300);
        errors.push({ id: item.id, label: item.label, error: msg });
        await updateOfflineQueueItem(item.id, {
          attempts: (item.attempts || 0) + 1,
          lastError: msg,
          lastTriedAt: new Date().toISOString()
        });
      }
    }
  } finally {
    syncInProgress = false;
    emitOfflineChange({ type: "sync-complete", synced, failed, errors });
  }

  return { synced, failed, errors };
}

export function registerOfflineListeners(onStatusChange) {
  if (typeof window === "undefined") return () => {};
  const handleOnline = () => {
    emitOfflineChange({ type: "network", online: true });
    if (typeof onStatusChange === "function") onStatusChange(true);
  };
  const handleOffline = () => {
    emitOfflineChange({ type: "network", online: false });
    if (typeof onStatusChange === "function") onStatusChange(false);
  };
  window.addEventListener("online", handleOnline);
  window.addEventListener("offline", handleOffline);
  return () => {
    window.removeEventListener("online", handleOnline);
    window.removeEventListener("offline", handleOffline);
  };
}

export async function registerServiceWorker() {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return null;
  const proto = window.location.protocol;
  if (proto !== "https:" && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1") {
    return null;
  }
  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    return reg;
  } catch {
    return null;
  }
}

export async function clearAllOfflineData() {
  await idbClear(STORE_DRAFTS);
  await idbClear(STORE_OUTBOX);
  try {
    localStorage.removeItem(FALLBACK_KEY);
  } catch {
    void 0;
  }
  emitOfflineChange({ type: "cleared" });
}
