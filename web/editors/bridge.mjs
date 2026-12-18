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
import { presenceColour } from "../src/lib/presence-colour.js";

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

async function authToken(server, params = {}, fallback = "", allowBearer = true) {
  if (allowBearer) {
    const explicit = String(params.token || "").trim();
    if (explicit) return explicit;
    const configuredServer = String(process.env.LIBREPAPER_SERVER || "").trim();
    if (configuredServer && originOf(configuredServer) === originOf(server)) {
      const configuredToken = String(process.env.LIBREPAPER_TOKEN || "").trim();
      if (configuredToken) return configuredToken;
    }
    if (fallback) return fallback;
  }
  return cachedToken(server);
}

function parseLink(value) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    const docs = parts.indexOf("docs");
    if (docs < 0 || !parts[docs + 1]) return null;
    const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
    return { server: url.origin, slug: decodeURIComponent(parts[docs + 1]), key: hash.get("k") || parts[docs + 2] || "" };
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
    metadata: join(cache, "sessions", `${key}.loro`),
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
        events.writing(1);
        if (timer !== null) return;
        timer = setTimeout(() => {
          timer = null;
          void Promise.resolve(flush?.()).catch((error) => events.failed(error));
        }, 250);
      };
      const unsubscribe = current.subscribe(schedule);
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
        flush: null,
        close() { closed = true; unsubscribe(); if (timer !== null) clearTimeout(timer); },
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

function sendReply(id, result, error = null) {
  if (id === undefined || id === null) return;
  stdout.write(`${JSON.stringify(error ? { id, error: String(error.message || error) } : { id, result })}\n`);
}

function notify(method, params = {}) {
  stdout.write(`${JSON.stringify({ method, params })}\n`);
}

function statusFor(session, socketState, message, snapshot = null) {
  const state = socketState === "offline" ? "offline" : !(snapshot?.joined ?? session?.joined) ? "pending" : snapshot?.pending ? "pending" : "synced";
  notify("status", { state: message ? "error" : state, ...(message ? { message } : {}) });
}

function requestFactory(server, token, key) {
  return async (path, init = {}) => {
    const url = new URL(path, `${server}/`);
    if (url.origin !== originOf(server)) throw new Error("refused request to a foreign origin");
    const headers = new Headers(init.headers || {});
    if (token) headers.set("authorization", `Bearer ${token}`);
    headers.set("x-librepaper-client", "1");
    if (key) headers.set("x-librepaper-key", key);
    const response = await fetch(url, { ...init, headers, redirect: "error" });
    if (originOf(response.url) !== originOf(server)) throw new Error("refused redirect to a foreign origin");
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
  const token = await authToken(server, params);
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
  if (pasted && requestedServer && originOf(requestedServer) !== pasted.server) {
    throw new Error("project link belongs to a different server");
  }
  const server = serverUrl(requestedServer || pasted?.server || agent?.server);
  const slug = safeSlug(pasted?.slug || agent?.slug || params.slug);
  const bearerAllowed = !pasted || Boolean(requestedServer && originOf(requestedServer) === pasted.server);
  const agentToken = agent && originOf(agent.server) === originOf(server) ? agent.token : "";
  const token = await authToken(server, params, agentToken, bearerAllowed);
  const key = String(params.key || pasted?.key || "");
  const request = requestFactory(server, token, key);
  const detail = await jsonRequest(request, `/api/documents/${encodeURIComponent(slug)}`);
  const rules = await jsonRequest(request, "/api/config");
  if (detail.can_edit === false) throw new Error("project is not editable");
  const identity = { documentId: detail.document_id || detail.documentId || "", access: key };
  let accountId = "";
  let authenticatedName = "";
  if (token) {
    try {
      const me = await jsonRequest(request, "/api/me");
      accountId = String(me?.id || "").trim();
      authenticatedName = String(me?.name || "").trim();
    } catch {
      // Opening the document remains useful when identity lookup is temporarily
      // unavailable; the explicit or link-derived name is still safe to use.
    }
  }
  const name = params.name || authenticatedName || detail.commenting_as || "Neovim";
  const paths = projectPaths(server, slug, identity);
  await ensureDir(paths.root);
  const ws = new URL(`${server.replace(/^http/, "ws")}/ws/${encodeURIComponent(slug)}`);
  let socket = null;
  let heartbeatTimer = null;
  let socketState = "offline";
  let reconnectTimer = null;
  let reconnectDelay = reconnectBase;
  let closed = false;
  let modules;
  let session;
  let lastState = { joined: false, pending: 1 };
  const durableWaiters = new Set();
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
    name,
    accountId,
    presenceColour,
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
      if (state.joined && !state.pending) {
        for (const resolve of durableWaiters) resolve();
        durableWaiters.clear();
      }
    },
    onUnjoinable: () => {
      const error = new Error("project could not be joined");
      joinedReject?.(error);
      notify("status", { state: "error", message: error.message });
    },
    onPeers: (count) => notify("peers", { count }),
  });
  session.setRules(rules);
  const project = { root: paths.root, slug, url: `${server}/docs/${encodeURIComponent(slug)}?edit=1&followPeer=${encodeURIComponent(session.doc.peerIdStr)}` };
  const socketUrl = ws.toString();

  async function verifyIdentity() {
    if (!identity.documentId) return;
    const current = await jsonRequest(request, `/api/documents/${encodeURIComponent(slug)}`);
    const currentId = current.document_id || current.documentId || "";
    if (currentId !== identity.documentId) throw new Error("remote project identity changed");
  }

  async function connect() {
    if (closed) return;
    socketState = "pending";
    statusFor(session, socketState);
    try {
      socket = new WebSocket(socketUrl, { headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(key ? { "X-LibrePaper-Key": key } : {}),
        "X-LibrePaper-Client": "1",
      } });
    } catch (error) {
      socketState = "offline";
      scheduleReconnect(error);
      return;
    }
    socket.onopen = async () => {
      try {
        await verifyIdentity();
        socketState = "online";
        reconnectDelay = reconnectBase;
        statusFor(session, socketState);
        if (heartbeatTimer === null) {
          heartbeatTimer = setInterval(() => {
            if (!socket || socket.readyState !== WebSocket.OPEN) return;
            try { if (typeof socket.ping === "function") socket.ping(); } catch { socket.close(); }
          }, 15_000);
        }
        send(session.open());
      } catch (error) {
        notify("status", { state: "error", message: String(error.message || error) });
        joinedReject?.(error);
        await closeProject();
      }
    };
    socket.onmessage = (event) => {
      let frame;
      try { frame = JSON.parse(typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data)); }
      catch { return; }
      void handleFrame(frame);
    };
    socket.onerror = () => {};
    socket.onclose = (event) => {
      if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      if (socketState !== "offline") session.disconnected();
      socketState = "offline";
      if (!session.joined && /auth|forbidden|not found|expired|refused/i.test(event?.reason || "")) {
        const error = new Error(event.reason || "project could not be joined");
        joinedReject?.(error);
        void closeProject();
        return;
      }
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
          if (frame.retryable) session.pressure?.(frame.vector);
          else if (!session.joined) {
            const error = new Error(frame.message || frame.error || "project could not be joined");
            joinedReject?.(error);
            await closeProject();
          }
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
    api: createApi({ session, notify, request, slug, save: saveProject }),
    edits: createEdits({ session, notify, root: paths.root, request, slug, server, send, rules }),
  };
  async function saveProject() {
    await session.persist?.();
    if (socketState !== "online" || !lastState.joined) return { state: "offline" };
    if (lastState.joined && !lastState.pending) return { state: "synced" };
    let timeout;
    let resolveDurable;
    const waitForDurable = new Promise((resolve) => { resolveDurable = resolve; durableWaiters.add(resolve); });
    const waitLimit = new Promise((resolve) => { timeout = setTimeout(() => { durableWaiters.delete(resolveDurable); resolve(); }, 2_000); });
    await Promise.race([waitForDurable, waitLimit]);
    clearTimeout(timeout);
    return { state: socketState === "offline" ? "offline" : lastState.pending ? "pending" : "synced" };
  }
  active = { session, project, modules, close: closeProject, save: saveProject };
  await connect();
  const joinTimeout = setTimeout(() => joinedReject?.(new Error("timed out joining project")), 30_000);
  try { await joinedPromise; } catch (error) { clearTimeout(joinTimeout); await closeProject(); throw error; }
  clearTimeout(joinTimeout);
  return project;

  async function closeProject() {
    if (closed) return;
    closed = true;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    try { await session.persist?.(); } catch { /* best effort on close */ }
    try { await modules.api?.close?.(); } catch { /* close the transport below */ }
    try { await modules.edits?.close?.(); } catch { /* close the transport below */ }
    for (const resolve of durableWaiters) resolve();
    durableWaiters.clear();
    session.leave();
    if (socket) socket.close();
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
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
    return active.save();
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
