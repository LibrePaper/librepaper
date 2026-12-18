#!/usr/bin/env bun

// The Neovim process speaks a deliberately small JSON-lines protocol.  The
// Loro session remains the source of truth: this file only supplies its
// authenticated socket, a disk persistence adapter, and the editor-facing
// request loop.

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stdin, stdout } from "node:process";

import { createApi } from "./api.mjs";
import { createEdits } from "./edits.mjs";

const rootDir = resolve(import.meta.dirname, "..");
const reconnectBase = 250;
const reconnectLimit = 10_000;

function originOf(value) {
  try { return new URL(value).origin; } catch { return String(value || "").replace(/\/$/, ""); }
}

function serverUrl(value) {
  const server = String(value || "").trim();
  if (!server) throw new Error("set LIBREPAPER_SERVER or pass server");
  const url = new URL(server);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("server must use http or https");
  return url.origin;
}

function tokenCachePath() {
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(state, "librepaper", "tokens.json");
}

async function cachedToken(server) {
  try {
    const values = JSON.parse(await readFile(tokenCachePath(), "utf8"));
    return String(values?.[originOf(server)] || "").trim();
  } catch { return ""; }
}

function parseLink(value) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    const docs = parts.indexOf("docs");
    if (docs < 0 || !parts[docs + 1]) return null;
    const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
    return { server: url.origin, slug: decodeURIComponent(parts[docs + 1]), key: hash.get("k") || "" };
  } catch { return null; }
}

function parseAgentToken(value) {
  if (!String(value || "").startsWith("lpt_")) return null;
  try {
    const encoded = value.slice(4);
    const first = encoded.indexOf(".");
    const last = encoded.lastIndexOf(".");
    if (first <= 0 || last <= first) return null;
    const origin = Buffer.from(encoded.slice(0, first), "base64url").toString("utf8");
    return { server: originOf(origin), slug: encoded.slice(first + 1, last), token: value };
  } catch { return null; }
}

function safeSlug(value) {
  const slug = String(value || "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(slug)) throw new Error("invalid project slug");
  return slug;
}

function projectPaths(server, slug, identity) {
  const key = createHash("sha256").update(`${originOf(server)}\n${identity?.documentId || slug}\n${identity?.access || ""}`).digest("hex").slice(0, 24);
  const cache = process.env.LIBREPAPER_NEOVIM_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "librepaper", "neovim");
  return {
    root: join(cache, "projects", key),
    metadata: join(cache, "sessions", `${key}.json`),
  };
}

async function ensureDir(path) { await mkdir(path, { recursive: true, mode: 0o700 }); }

function filePersistence(path) {
  let hydration;
  let closed = false;
  let doc;
  let dirty = false;
  let pending = Promise.resolve();
  const facts = { found: false, snapshotBytes: 0, rows: 0, pendingPeers: 0, discarded: false };
  return {
    open(current, events) {
      doc = current;
      let timer = null;
      let flush;
      const schedule = () => {
        dirty = true;
        if (timer !== null) return;
        timer = setTimeout(() => {
          timer = null;
          void flush?.();
        }, 250);
      };
      current.subscribe(() => schedule());
      hydration = (async () => {
        try {
          const bytes = await readFile(path);
          current.import(new Uint8Array(bytes));
          facts.found = true;
          facts.snapshotBytes = bytes.byteLength;
        } catch (error) {
          if (error?.code !== "ENOENT") events.failed(error);
        }
        events.hydrated();
      })();
      const adapter = {
        hydration,
        hydrationFacts: () => facts,
        writing() { events.writing(1); },
        persisted() { events.persisted(); },
        failed(error) { events.failed(error); },
        flush: null,
        close() { closed = true; if (timer !== null) clearTimeout(timer); },
      };
      flush = adapter.flush = async () => {
          if (closed) return pending;
          dirty = true;
          pending = pending.then(async () => {
            if (!dirty || closed) return;
            dirty = false;
            await ensureDir(dirname(path));
            const bytes = doc.export({ mode: "snapshot" });
            const temporary = `${path}.${process.pid}.tmp`;
            await writeFile(temporary, bytes, { mode: 0o600 });
            await rename(temporary, path);
            facts.found = true;
            facts.snapshotBytes = bytes.byteLength;
            events.persisted();
          });
          return pending;
      };
      return adapter;
    },
  };
}

async function loadSessionModule() {
  // Paraglide output is intentionally generated, not committed.  A user can
  // invoke the bridge directly from a source checkout, so compile it only on
  // the missing-module path before importing project-session.js.
  try { return await import("../src/lib/project-session.js"); }
  catch (error) {
    if (!String(error?.message || error).includes("paraglide")) throw error;
    const result = Bun.spawnSync(["bun", "x", "paraglide-js", "compile", "--project", "./project.inlang", "--silent", "--no-emit-ts-declarations"], { cwd: rootDir });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr) || "could not generate Paraglide messages");
    return import("../src/lib/project-session.js");
  }
}

const { createProjectSession } = await loadSessionModule();

let active = null;
let requestCounter = 0;

function sendReply(id, result, error = null) {
  if (id === undefined || id === null) return;
  stdout.write(`${JSON.stringify(error ? { id, error: String(error.message || error) } : { id, result })}\n`);
}

function notify(method, params = {}) {
  stdout.write(`${JSON.stringify({ method, params })}\n`);
}

function statusFor(session, socketState, message, snapshot = null) {
  const state = socketState === "offline" ? "offline" : !(snapshot?.joined ?? session?.joined) ? "pending" : snapshot?.pending ? "pending" : "synced";
  notify("status", { state, ...(message ? { message } : {}) });
}

function requestFactory(server, token, key) {
  return async (path, init = {}) => {
    const url = new URL(path, `${server}/`);
    const headers = new Headers(init.headers || {});
    if (token) headers.set("authorization", `Bearer ${token}`);
    headers.set("x-librepaper-client", "neovim");
    if (key) headers.set("x-librepaper-key", key);
    const response = await fetch(url, { ...init, headers });
    return response;
  };
}

async function jsonRequest(request, path, init) {
  const response = await request(path, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error || `${response.status} ${response.statusText}`);
  return body;
}

async function listProjects(params = {}) {
  const server = serverUrl(params.server || process.env.LIBREPAPER_SERVER);
  const token = String(params.token || process.env.LIBREPAPER_TOKEN || await cachedToken(server));
  const request = requestFactory(server, token, "");
  const rows = [];
  let cursor = "";
  do {
    const suffix = cursor ? `?${cursor}` : "";
    const body = await jsonRequest(request, `/api/list${suffix}`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    rows.push(...(body.documents || []).map((item) => ({ slug: item.slug, title: item.title || item.slug })));
    cursor = body.next_cursor
      ? new URLSearchParams({ after_updated: body.next_cursor.after_updated, after_slug: body.next_cursor.after_slug }).toString()
      : "";
  } while (cursor);
  return rows;
}

async function openProject(params = {}) {
  if (active) await closeProject();
  const pasted = parseLink(params.slug);
  const agent = parseAgentToken(params.slug) || parseAgentToken(params.token);
  const requestedServer = params.server || process.env.LIBREPAPER_SERVER;
  const server = serverUrl(requestedServer || pasted?.server || agent?.server);
  const slug = safeSlug(pasted?.slug || agent?.slug || params.slug);
  const explicitToken = params.token || process.env.LIBREPAPER_TOKEN || "";
  const bearerAllowed = !pasted || Boolean(requestedServer && originOf(requestedServer) === pasted.server);
  const token = String((bearerAllowed && (explicitToken || agent?.token)) || await cachedToken(server));
  const key = String(params.key || pasted?.key || "");
  const request = requestFactory(server, token, key);
  const detail = await jsonRequest(request, `/api/documents/${encodeURIComponent(slug)}`);
  if (detail.can_edit === false) throw new Error("project is not editable");
  const identity = { documentId: detail.document_id || detail.documentId || "", access: key };
  const paths = projectPaths(server, slug, identity);
  await ensureDir(paths.root);
  const ws = new URL(`${server.replace(/^http/, "ws")}/ws/${encodeURIComponent(slug)}`);
  if (key) ws.searchParams.set("k", key);
  ++requestCounter;
  let socket = null;
  let socketState = "offline";
  let reconnectTimer = null;
  let reconnectDelay = reconnectBase;
  let closed = false;
  let modules;
  let session;
  let lastState = { joined: false, pending: 1 };
  let joinedResolve;
  let joinedReject;
  const joinedPromise = new Promise((resolve, reject) => { joinedResolve = resolve; joinedReject = reject; });
  const send = (frame) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return { ok: false, error: new Error("socket is offline") };
    socket.send(JSON.stringify(frame));
    return { ok: true };
  };
  session = createProjectSession({
    send,
    name: params.name || "Neovim",
    accountId: "",
    mayEdit: detail.can_edit !== false,
    persistence: filePersistence(paths.metadata),
    fetchReference: async (reference) => {
      const response = await request(reference);
      if (!response.ok) throw new Error(`could not fetch document state (${response.status})`);
      const digest = response.headers.get("x-librepaper-state-digest");
      if (!digest) throw new Error("document state response has no integrity identity");
      return new Uint8Array(await response.arrayBuffer());
    },
    onState: (state) => {
      lastState = state;
      statusFor(session, socketState, state.localError, state);
      if (state.joined) joinedResolve?.();
    },
    onUnjoinable: () => {
      const error = new Error("project could not be joined");
      joinedReject?.(error);
      notify("status", { state: "error", message: error.message });
    },
    onPeers: (count) => notify("peers", { count }),
  });
  const project = { root: paths.root, slug, url: `${server}/docs/${encodeURIComponent(slug)}?followPeer=${encodeURIComponent(session.doc.peerIdStr)}` };
  const socketUrl = ws.toString();

  async function connect() {
    if (closed) return;
    socketState = "pending";
    statusFor(session, socketState);
    try {
      socket = new WebSocket(socketUrl, { headers: token ? { Authorization: `Bearer ${token}`, "X-LibrePaper-Client": "neovim" } : { "X-LibrePaper-Client": "neovim" } });
    } catch (error) {
      socketState = "offline";
      scheduleReconnect(error);
      return;
    }
    socket.onopen = () => {
      socketState = "online";
      reconnectDelay = reconnectBase;
      statusFor(session, socketState);
      send(session.open());
    };
    socket.onmessage = (event) => {
      let frame;
      try { frame = JSON.parse(typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data)); }
      catch { return; }
      void handleFrame(frame);
    };
    socket.onerror = () => {};
    socket.onclose = () => {
      if (socketState !== "offline") session.disconnected();
      socketState = "offline";
      statusFor(session, socketState);
      scheduleReconnect();
    };
  }

  function scheduleReconnect(error) {
    if (closed || reconnectTimer !== null) return;
    if (error) notify("status", { state: "error", message: String(error.message || error) });
    reconnectTimer = setTimeout(() => { reconnectTimer = null; void connect(); }, reconnectDelay);
    reconnectDelay = Math.min(reconnectLimit, reconnectDelay * 2);
  }

  async function handleFrame(frame) {
    try {
      switch (frame.type) {
        case "doc-state":
          await session.start(frame);
          if (session.joined) {
            await modules.api?.refresh?.();
            await modules.edits?.refresh?.();
            joinedResolve?.();
          }
          return;
        case "doc-rows":
          await session.rows(frame);
          if (session.joined) {
            await modules.api?.refresh?.();
            await modules.edits?.refresh?.();
            joinedResolve?.();
          }
          return;
        case "doc-update": return session.apply(frame.update);
        case "doc-presence": return session.applyPresence(frame.update);
        case "doc-ack": return session.acknowledge(frame.upTo);
        case "doc-durable": return session.durable(frame.vector);
        case "doc-gap": return session.gap(frame.vector);
        case "doc-peers": return notify("peers", { count: frame.count || 0 });
        case "error":
          await modules.api?.message?.(frame);
          await modules.edits?.message?.(frame);
          return notify("status", { state: "error", message: frame.message || frame.error || "server error" });
        default:
          await modules.api?.message?.(frame);
          return modules.edits?.message?.(frame);
      }
    } catch (error) {
      notify("status", { state: "error", message: String(error.message || error) });
    }
  }

  modules = {
    api: createApi({ session, notify, root: paths.root, request, slug, server, send }),
    edits: createEdits({ session, notify, root: paths.root, request, slug, server, send }),
  };
  active = { session, project, modules, close: closeProject };
  await connect();
  await Promise.race([
    joinedPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out joining project")), 30_000)),
  ]);
  return project;

  async function closeProject() {
    closed = true;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    try { await session.persist?.(); } catch { /* best effort on close */ }
    await modules.api?.close?.();
    await modules.edits?.close?.();
    session.leave();
    if (socket) socket.close();
    socket = null;
    active = null;
    statusFor(null, "offline");
  }
}

async function closeProject() {
  if (active) await active.close();
}

async function dispatch(method, params) {
  if (method === "list") return listProjects(params);
  if (method === "open") return openProject(params);
  if (method === "close") { await closeProject(); return {}; }
  if (method === "status") return active?.session?.joinTrace?.() || { state: "offline" };
  if (method === "save") {
    if (!active) throw new Error("no project is open");
    await active.session.persist?.();
    return { state: !lastState.joined ? "pending" : lastState.pending ? "pending" : "synced" };
  }
  if (!active) throw new Error("no project is open");
  if (method === "refresh") {
    await active.modules.api?.refresh?.();
    return active.modules.edits?.refresh?.();
  }
  const fn = active.modules.api?.[method] || active.modules.edits?.[method];
  if (typeof fn !== "function") throw new Error(`unknown method: ${method}`);
  return fn(params || {});
}

async function run() {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of stdin) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch (error) { sendReply(null, null, new Error("invalid JSON")); continue; }
      if (!message.method) { sendReply(message.id, null, new Error("missing method")); continue; }
      try { sendReply(message.id, await dispatch(message.method, message.params || {})); }
      catch (error) { sendReply(message.id, null, error); }
    }
  }
  buffer += decoder.decode();
  await closeProject();
}

await run();
