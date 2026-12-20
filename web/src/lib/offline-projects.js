// This module is imported by the landing page, so it must stay free of loro-crdt.
// Loro-backed persistence lives in offline-persistence.js.
import { projectIdentity, projectIdentityKey, SUGGESTER_ACCESS } from "./project-identity.js";
import { OFFLINE_DATABASE as DATABASE, localDataForgotten } from "./local-data.js";
import { m } from "./paraglide/messages.js";

// Named for the substrate, not only the schema: the v1 database holds Yjs
// updates, and a Loro document cannot import those -- it rejects them as
// invalid magic bytes, and the project then reads as unsaved on this device.
// The cutover left nothing worth translating, so the old database is
// abandoned rather than migrated. The name itself lives in local-data.js.
const VERSION = 2;
const PROJECTS = "projects";
export const STATES = "states";
export const UPDATES = "updates";

// The build this code came from, as the bundler defines it; empty in tests.
function buildId() {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "";
}

export function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("local storage request failed"));
  });
}

export function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error("local storage transaction was aborted"));
    transaction.onerror = () => reject(transaction.error || new Error("local storage transaction failed"));
  });
}

export function openOfflineDatabase(indexedDB_ = globalThis.indexedDB) {
  // After a sign-out this tab must not recreate the database it just deleted.
  if (localDataForgotten()) return Promise.reject(new Error(m.offline_projects_forgotten()));
  if (!indexedDB_) return Promise.reject(new Error(m.offline_projects_unsupported()));
  return new Promise((resolve, reject) => {
    const request = indexedDB_.open(DATABASE, VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(PROJECTS)) database.createObjectStore(PROJECTS, { keyPath: "key" });
      if (!database.objectStoreNames.contains(STATES)) database.createObjectStore(STATES);
      if (!database.objectStoreNames.contains(UPDATES)) {
        const updates = database.createObjectStore(UPDATES, { keyPath: ["project", "id"] });
        updates.createIndex("project", "project", { unique: false });
      }
    };
    request.onsuccess = () => {
      if (blocked) {
        request.result.close();
        return;
      }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error("could not open offline storage"));
    request.onblocked = () => {
      blocked = true;
      reject(new Error(m.offline_projects_blocked()));
    };
  });
}

async function withDatabase(indexedDB_, action) {
  const database = await openOfflineDatabase(indexedDB_);
  try {
    return await action(database);
  } finally {
    database.close();
  }
}

async function readStore(store, key, indexedDB_) {
  return withDatabase(indexedDB_, (database) =>
    requestResult(database.transaction(store, "readonly").objectStore(store).get(key)));
}

export async function localProjects(indexedDB_ = globalThis.indexedDB) {
  return withDatabase(indexedDB_, async (database) => {
    const records = await requestResult(database.transaction(PROJECTS, "readonly").objectStore(PROJECTS).getAll());
    return records.filter((record) => record?.prepared).sort((a, b) => String(b.preparedAt).localeCompare(String(a.preparedAt)));
  });
}

export async function localProject({ server, slug }, indexedDB_ = globalThis.indexedDB) {
  const origin = new URL(server || globalThis.location?.origin).origin;
  return (await localProjects(indexedDB_)).find((record) => record.identity.origin === origin
    && (record.identity.slug === slug || record.document?.slug === slug)) || null;
}

export async function rememberProject(metadata, indexedDB_ = globalThis.indexedDB) {
  const identity = projectIdentity({
    server: metadata.server || globalThis.location?.origin,
    documentId: metadata.document_id || metadata.documentId,
    slug: metadata.slug,
    createdAt: metadata.created_at || metadata.createdAt,
  });
  const key = projectIdentityKey(identity);
  if (metadata.role === "suggester" && identity.version !== 2) throw new Error(m.offline_projects_wait_saving());
  const stateIdentity = metadata.role === "suggester" ? { ...identity, access: SUGGESTER_ACCESS } : identity;
  const state = await readStore(STATES, projectIdentityKey(stateIdentity), indexedDB_);
  if (!state) throw new Error(m.offline_projects_wait_saving());
  const record = {
    key,
    version: VERSION,
    prepared: true,
    preparedAt: new Date().toISOString(),
    identity,
    document: {
      slug: metadata.slug || (identity.version === 1 ? identity.slug : ""),
      document_id: identity.version === 2 ? identity.documentId : metadata.document_id || metadata.documentId || "",
      created_at: metadata.created_at || metadata.createdAt || (identity.version === 1 ? identity.createdAt : ""),
      title: metadata.title || metadata.slug || (identity.version === 1 ? identity.slug : ""),
      source_format: metadata.source_format || "",
      role: metadata.role || "editor",
      can_edit: metadata.can_edit ?? true,
      can_moderate: Boolean(metadata.can_moderate),
      can_see_sharing: Boolean(metadata.can_see_sharing),
      local_copy: true,
      // A cached open must know where the documents frame lives; a record
      // saved before this was kept has none, and the reader then refuses to
      // show the preview rather than guess an origin.
      ...(metadata.docs_origin ? { docs_origin: metadata.docs_origin } : {}),
    },
  };
  await withDatabase(indexedDB_, async (database) => {
    const transaction = database.transaction(PROJECTS, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(PROJECTS);
    // Remembering a project again must not forget that its shell is cached.
    const existing = await requestResult(store.get(key));
    // The mark holds only for the build that cached the shell: a newer build
    // has chunks the old cache lacks, so it must be cached again.
    if (existing?.shellReady && existing.shellBuild === buildId()) {
      record.shellReady = true;
      record.shellBuild = existing.shellBuild;
    }
    store.put(record);
    await done;
  });
  return record;
}

// A confirmed downgrade must also reach the prepared metadata before a
// later offline open. Its role-scoped state may not have been saved yet.
export async function rememberSuggesterRole(document, indexedDB_ = globalThis.indexedDB) {
  if (document.role !== "suggester" || !document.document_id) return;
  const key = projectIdentityKey(projectIdentity({ documentId: document.document_id }));
  await withDatabase(indexedDB_, async database => {
    const transaction = database.transaction(PROJECTS, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(PROJECTS);
    const record = await requestResult(store.get(key));
    if (record) {
      store.put({ ...record, document: { ...record.document, role: "suggester",
        can_edit: false, can_moderate: Boolean(document.can_moderate), can_see_sharing: Boolean(document.can_see_sharing) } });
    }
    await done;
  });
}

// Records that the app shell is cached for this project, so the next
// rememberProject does not cache it again. A missing record is left alone:
// the project was forgotten while the shell was caching.
export async function markShellReady({ server, documentId, slug, createdAt }, indexedDB_ = globalThis.indexedDB) {
  const identity = projectIdentity({
    server: server || globalThis.location?.origin,
    documentId,
    slug,
    createdAt,
  });
  const key = projectIdentityKey(identity);
  await withDatabase(indexedDB_, async (database) => {
    const transaction = database.transaction(PROJECTS, "readwrite");
    const done = transactionDone(transaction);
    const store = transaction.objectStore(PROJECTS);
    const record = await requestResult(store.get(key));
    if (record) store.put({ ...record, shellReady: true, shellBuild: buildId() });
    await done;
  });
}

// Removes this browser's offer of one project: its record only. Without the
// record the project no longer opens offline or appears in the offline list.
// The saved state and updates stay, because they may hold edits not yet sent
// to the server, and signing out clears them.
export async function forgetProject({ server, documentId, slug, createdAt }, indexedDB_ = globalThis.indexedDB) {
  const identity = projectIdentity({
    server: server || globalThis.location?.origin,
    documentId,
    slug,
    createdAt,
  });
  const key = projectIdentityKey(identity);
  await withDatabase(indexedDB_, async (database) => {
    const transaction = database.transaction(PROJECTS, "readwrite");
    const done = transactionDone(transaction);
    transaction.objectStore(PROJECTS).delete(key);
    await done;
  });
}
