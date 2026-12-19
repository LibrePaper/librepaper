// RPCs that are useful to an editor but do not belong to the document
// transport itself.  This module deliberately talks through the callbacks
// supplied by bridge.mjs: it has no socket, persistence, or authentication
// state of its own.

import { cursorAt } from "../src/lib/loro-cursor.js";
import { PRESENCE_PREFIX } from "../src/lib/project-session.js";
import { splitResults } from "../src/lib/quarto-results.js";

/** @typedef {{ session: object, notify?: (method: string, params?: unknown) => void, root?: string, request: (path: string, init?: RequestInit) => Promise<Response>, slug: string, server?: string, save?: () => Promise<unknown> }} ApiOptions */

const COMMENT_EVENTS = new Set([
  "comment", "reply", "resolve", "delete", "edit", "refine", "accept", "reject", "comments-changed",
]);

const text = (value) => typeof value === "string" ? value : "";

function encoded(value) {
  return encodeURIComponent(String(value ?? ""));
}

function pathFor(slug, suffix) {
  return `/api/documents/${encoded(slug)}${suffix}`;
}

/**
 * Read a response body and turn an unsuccessful HTTP response into a useful
 * Error.  Keeping this here means all editor RPCs report server errors in the
 * same way, including the JSON error body used by the comments routes.
 */
async function responseBody(response) {
  const body = await response.json().catch(async () => {
    try { return { error: await response.text() }; } catch { return {}; }
  });
  if (!response.ok) {
    const message = body?.error || body?.message || `request failed (${response.status})`;
    throw Object.assign(new Error(String(message)), { status: response.status, body });
  }
  return body;
}

async function getJson(request, path, init) {
  return responseBody(await request(path, init));
}

function queryString(values) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values || {})) {
    if (value === undefined || value === null || value === "") continue;
    if (key === "named" && !value) continue;
    query.set(key, key === "named" ? "1" : String(value));
  }
  const value = query.toString();
  return value ? `?${value}` : "";
}

function commentsQuery(params) {
  return queryString({
    cursor: params.cursor,
    limit: params.limit,
  });
}

function localPresence(session) {
  return typeof session?.localPresence === "function" ? session.localPresence() : null;
}

function utf8ToUtf16(value, bytes) {
  const wanted = Math.max(0, Number(bytes) || 0);
  return Buffer.from(text(value)).subarray(0, wanted).toString("utf8").length;
}

function utf16ToUtf8(value, units) {
  return Buffer.byteLength(text(value).slice(0, Math.max(0, Number(units) || 0)), "utf8");
}

function colourClassName(value) {
  const colour = text(value).trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(colour) ? `user-color-${colour.slice(1)}` : colour;
}

function fileIdFor(session, file) {
  if (!file) return "";
  const direct = typeof session?.textOf === "function" ? session.textOf(file) : null;
  if (direct) return String(file);
  return typeof session?.idOf === "function" ? String(session.idOf(file) || "") : "";
}

function participants(session) {
  const rows = typeof session?.participants === "function" ? session.participants() : [];
  return rows.map((person) => {
    const caret = typeof session?.caretOf === "function" ? session.caretOf(person.peer) : null;
    const file = caret?.file || person.file || null;
    const body = file && typeof session?.textOf === "function" ? session.textOf(file)?.toString?.() || "" : "";
    return {
      id: person.peer || person.key,
      name: person.name || "Anonymous",
      offset: caret ? utf16ToUtf8(body, caret.anchor) : null,
      selection_end: caret ? utf16ToUtf8(body, caret.head) : null,
      file,
      colour: person.colour || "",
    };
  });
}

function presenceSnapshot(session) {
  return { participants: participants(session), local: localPresence(session) };
}

function normalizeHistoryPage(body) {
  const labels = (Array.isArray(body?.labels) ? body.labels : []).map((row) => ({
    ...row,
    sha: row.sha,
    seq: row.seq ?? row.sequence,
    why: row.why ?? row.reason,
    tree_sha: row.tree_sha ?? row.tree_digest,
  }));
  return {
    ...body,
    labels,
    next: body?.next ?? body?.next_cursor ?? null,
  };
}

/**
 * Build the editor-independent RPC map.
 *
 * @param {ApiOptions} options
 */
export function createApi({ session, notify = () => {}, request, slug, save }) {
  if (typeof request !== "function") throw new TypeError("createApi requires request");

  let unsubscribeAwareness = null;
  const publishPresence = () => notify("presence", presenceSnapshot(session));
  if (typeof session?.ephemeral?.subscribe === "function") {
    unsubscribeAwareness = session.ephemeral.subscribe(() => publishPresence());
  }

  function publishCaret(params) {
    if (params.file === undefined && params.offset === undefined && params.selection_end === undefined) return;
    const id = fileIdFor(session, params.file);
    const loroText = id && typeof session?.textOf === "function" ? session.textOf(id) : null;
    if (!loroText) throw new Error("presence requires a text file");
    const body = loroText.toString();
    const from = utf8ToUtf16(body, params.offset ?? 0);
    const to = utf8ToUtf16(body, params.selection_end ?? params.offset ?? 0);
    const anchor = cursorAt(loroText, from, 0, body);
    const head = cursorAt(loroText, to, 0, body);
    const local = localPresence(session);
    if (!local?.peer || typeof session?.ephemeral?.set !== "function") throw new Error("presence is not ready");
    session.inFile?.(id);
    session.ephemeral.set(`${local.peer}-cm-cursor`, {
      anchor: anchor ? anchor.encode() : null,
      head: head ? head.encode() : null,
    });
  }

  function publishUser() {
    const local = localPresence(session);
    if (!local?.peer || typeof session?.ephemeral?.set !== "function") return;
    session.ephemeral.set(`${local.peer}-cm-user`, {
      name: local.name || "Anonymous",
      colorClassName: colourClassName(local.color),
    });
  }

  async function writeComment(type, params = {}) {
    const input = { ...params };
    delete input.read;
    delete input.file;
    delete input.start;
    delete input.end;
    const frame = { ...input, type, temp_id: input.temp_id || crypto.randomUUID(), request_id: input.request_id || crypto.randomUUID() };
    if (type === "comment") {
      const source = input.source || (params.file !== undefined ? {
        file_id: fileIdFor(session, params.file),
        start: params.start ?? 0,
        end: params.end ?? params.start ?? 0,
      } : null);
      if (source) {
        const id = fileIdFor(session, source.file_id);
        const body = typeof session?.textOf === "function" ? session.textOf(id)?.toString?.() || "" : "";
        frame.source = {
          file_id: id || source.file_id,
          start: utf8ToUtf16(body, source.start),
          end: utf8ToUtf16(body, source.end),
        };
      }
    }
    const result = await getJson(request, pathFor(slug, "/comments"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(frame),
    });
    notify("commentsChanged", result);
    return result;
  }

  const api = {
    async publishResults(params = {}) {
      const requested = String(params.file || "");
      const file = session.list().find((entry) => entry.id === requested || entry.path === requested);
      if (!file || file.kind !== "text" || !/\.qmd$/i.test(file.path)) throw new Error("publishResults requires a Quarto source file");
      const source = String(params.source ?? "");
      const current = session.textOf(file.id)?.toString?.() || "";
      if (current !== source) throw new Error("source changed while publishing results");
      const files = Object.fromEntries(session.list()
        .filter((entry) => entry.kind === "text")
        .map((entry) => [entry.path, session.textOf(entry.id)?.toString?.() || ""]));
      const split = await splitResults(String(params.html ?? ""), source, { path: file.path, files });
      if (!split.ok) throw new Error(split.reason === "no-cells" ? "document has no executable cells" : "results do not match the source document");
      return getJson(request, pathFor(slug, "/results"), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(split.record),
      });
    },
    presence(params = {}) {
      if (Object.prototype.hasOwnProperty.call(params, "name") && typeof session?.rename === "function") {
        const local = localPresence(session);
        const account = Object.prototype.hasOwnProperty.call(params, "account")
          ? text(params.account)
          : Object.prototype.hasOwnProperty.call(params, "account_id")
            ? text(params.account_id)
            : text(local?.account);
        session.rename(text(params.name), account);
      }
      publishUser();
      publishCaret(params);
      const snapshot = presenceSnapshot(session);
      notify("presence", snapshot);
      return snapshot;
    },

    /** One bounded page of comments. */
    async comments(params = {}) {
      const body = await getJson(request, pathFor(slug, `/comments${commentsQuery(params)}`));
      return body;
    },

    /** One bounded page of replies in a comment thread. */
    async replies(params = {}) {
      if (!params.comment_id && !params.commentId) throw new Error("replies requires comment_id");
      const id = params.comment_id ?? params.commentId;
      const query = queryString({ cursor: params.cursor, limit: params.limit });
      const body = await getJson(request, pathFor(slug, `/comments/${encoded(id)}/replies${query}`));
      return body;
    },

    comment(params = {}) { return writeComment("comment", params); },
    reply(params = {}) { return writeComment("reply", params); },
    resolve(params = {}) { return writeComment("resolve", params); },
    delete(params = {}) { return writeComment("delete", params); },
    commentEdit(params = {}) { return writeComment("edit", params); },

    /** A page of the project's immutable history manifest. */
    async history(params = {}) {
      const query = queryString({ after: params.after, limit: params.limit, named: params.named });
      const body = normalizeHistoryPage(await getJson(request, pathFor(slug, `/history${query}`)));
      notify("history", body);
      return body;
    },

    /** Read all source texts at a history label or frontier moment. */
    async historyRead(params = {}) {
      const sha = params.sha ?? params.id;
      if (!sha) throw new Error("historyRead requires sha");
      const query = params.unsuggested ? "?unsuggested=1" : "";
      return getJson(request, pathFor(slug, `/history/${encoded(sha)}${query}`));
    },

    /** Flush local state, then atomically create and name the current label. */
    async checkpoint(params = {}) {
      // The current route takes its snapshot from the room. Flushing the local
      // adapter first prevents a checkpoint request racing a just-written
      // local update when the bridge is backed by offline persistence.
      const saved = await save();
      if (saved.state !== "synced") throw new Error("Wait for synchronization before creating a checkpoint.");
      const requestId = crypto.randomUUID();
      const result = await getJson(request, pathFor(slug, "/history/current"), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: text(params.label), request_id: requestId }),
      });
      notify("history", result);
      return result;
    },

    /** Handle frames mirrored by bridge.mjs after its session processing. */
    message(frame) {
      if (!frame || typeof frame !== "object") return;
      if (frame.type === "doc-presence") {
        publishPresence();
      } else if (COMMENT_EVENTS.has(frame.type)) {
        notify("commentsChanged", frame);
      } else if (frame.type === "source-changed") {
        notify("history", frame);
      }
    },

    refresh() {
      const snapshot = presenceSnapshot(session);
      notify("presence", snapshot);
      return snapshot;
    },

    close() {},
  };

  api.close = () => {
    unsubscribeAwareness?.();
    unsubscribeAwareness = null;
    const local = localPresence(session);
    const store = session?.ephemeral;
    if (local?.peer && local?.tab && typeof store?.delete === "function") {
      store.delete(`${local.peer}-cm-cursor`);
      store.delete(`${local.peer}-cm-user`);
      store.delete(`${PRESENCE_PREFIX}${local.tab}`);
    }
  };
  return api;
}

export default createApi;
