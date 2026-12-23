import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { contentHash } from "../../src/lib/dropbox/api.js";

const project = "https://example.test/docs/paper";
const folder = "/folder";
const ignorePath = ".librepaperignore";
const folderPendingId = "native-folder-pending:opaque-approval";
const gitPendingId = "native-git-pending:opaque-approval";
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const bytesOf = (value) => typeof value === "string" ? encoder.encode(value) : Uint8Array.from(value);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const textOf = (entry) => entry == null ? null : decoder.decode(entry.bytes);
const sameBytes = (a, b) => a?.digest === b?.digest;
const refusal = (reason, status = 409) => Object.assign(new Error(reason), { status, body: { reason } });

function replaceGlobal(t, name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
}

// This state represents the files held by the remote endpoints. IDs belong
// to files and revisions belong to writes, so stale approvals are observable
// even when a file is removed and recreated with identical bytes.
function scene(t) {
  let serial = 0;
  let blocked;
  let pending;
  let ignore = { text: "", revision: "ignore-0" };
  let connected = false;
  let missing = false;
  const sides = { project: new Map(), target: new Map() };
  const baseline = new Map();
  const writes = [];
  const calls = [];
  const history = [];
  const moves = new Map();
  const files = (side) => sides[side];
  const file = (side, path) => files(side).get(path);
  const revision = () => `review-${serial}`;
  const ignored = (path) => path === ignorePath ||
    ignore.text.split("\n").some((rule) => rule !== "" && rule.endsWith("/") && path.startsWith(rule));

  function put(side, path, value) {
    const bytes = bytesOf(value);
    const rev = `r${++serial}`;
    const entry = { id: file(side, path)?.id ?? `id-${rev}`, rev, bytes, digest: digest(bytes) };
    files(side).set(path, entry);
    return entry;
  }

  function remove(side, path) {
    assert.ok(files(side).delete(path), `missing ${side} file ${path}`);
    serial++;
  }

  function rename(side, from, to) {
    const previous = file(side, from);
    assert.ok(previous, `missing ${side} rename source ${from}`);
    assert.equal(file(side, to), undefined);
    remove(side, from);
    // Moving a file changes its path without editing the bytes or replacing its identity.
    files(side).set(to, previous);
    if (side === "target") moves.set(to, from);
  }

  function comparison() {
    const paths = [...new Set([...files("project").keys(), ...files("target").keys()])].sort();
    return paths.filter((path) => !ignored(path)).flatMap((path) => {
      const local = file("project", path);
      const remote = file("target", path);
      if (sameBytes(local, remote)) {
        baseline.set(path, local.digest);
        return [];
      }
      const base = baseline.get(path);
      let kind;
      if (!local) kind = base ? "deletedLocal" : "import";
      else if (!remote) kind = base ? "deletedRemote" : "export";
      else if (local.digest === base) kind = "import";
      else if (remote.digest === base) kind = "export";
      else kind = "conflict";
      return [{ path, kind, local: Boolean(local), remote: Boolean(remote) }];
    });
  }

  function transfer(direction, rows) {
    const to = direction === "toProject" ? "project" : "target";
    const from = to === "project" ? "target" : "project";
    for (const { path, fromPath } of rows) {
      const source = file(from, path);
      if (fromPath) {
        rename(to, fromPath, path);
        baseline.delete(fromPath);
      } else if (source) {
        put(to, path, source.bytes);
      } else {
        remove(to, path);
      }
      if (source) baseline.set(path, source.digest);
      else baseline.delete(path);
      writes.push({ side: to, path, from: fromPath });
    }
  }

  const matchingDirection = (kind, direction) => direction === "toProject"
    ? ["import", "deletedRemote", "conflict"].includes(kind)
    : ["export", "deletedLocal", "conflict"].includes(kind);

  async function waitForWrite() {
    if (!blocked) return false;
    const current = blocked;
    blocked = undefined;
    current.enter();
    return current.finish;
  }

  function holdWrite() {
    assert.equal(blocked, undefined);
    let release;
    let enter;
    const finish = new Promise((done) => { release = done; });
    const entered = new Promise((done) => { enter = done; });
    blocked = { enter, finish };
    t.after(() => release(false));
    return { entered, release };
  }

  const assertProject = (address) => assert.equal(address, project);
  function assertReview(token) {
    if (token !== revision()) throw refusal("review-stale");
  }

  async function nativeApply(label, token, apply, answer, pendingId) {
    calls.push(label);
    assertReview(token);
    if (await waitForWrite()) {
      pending = { apply, answer, token };
      throw Object.assign(refusal("pending"), { body: { reason: "pending", pending_id: pendingId } });
    }
    assertReview(token);
    apply();
    return answer();
  }

  async function nativeRetry() {
    calls.push("retry");
    if (!pending) throw refusal("review-stale");
    const { apply, answer, token } = pending;
    assertReview(token);
    pending = undefined;
    apply();
    return answer();
  }

  function saveIgnore(text, oldRevision) {
    if (ignore.revision !== oldRevision) throw refusal("review-stale");
    ignore = { text, revision: `ignore-${++serial}` };
    return { ...ignore };
  }

  function noteTransfer(direction, count) {
    history.unshift({
      at: "2026-12-01T12:00:00Z", action: direction === "toProject" ? "to-project" : "to-repository",
      summary: { files: count }, ok: true, steps: [],
    });
  }

  return {
    project, folder, files, file, put, remove, rename, moves, comparison, transfer, matchingDirection,
    calls, writes, history, noteTransfer, revision, assertProject, assertReview, holdWrite, waitForWrite,
    nativeApply, nativeRetry, saveIgnore, ignored,
    get ignore() { return { ...ignore }; },
    get pending() { return Boolean(pending); },
    get connected() { return connected; }, set connected(value) { connected = value; },
    get missing() { return missing; }, set missing(value) { missing = value; },
    emptyTarget: () => ![...files("target").keys()].some((path) => !ignored(path)),
  };
}

function folderTransport(state) {
  const status = () => ({
    connected: state.connected, root: state.connected ? folder : null, signed_in: true,
    pending: state.pending, pending_id: state.pending ? folderPendingId : null, missing: state.missing,
  });
  return {
    async folderStatus(address) { state.assertProject(address); return status(); },
    async chooseFolder(address) { state.assertProject(address); state.connected = true; return status(); },
    async disconnectFolder(address) { state.assertProject(address); state.connected = false; return status(); },
    async checkFolder(address) {
      state.assertProject(address);
      if (state.missing) throw refusal("missing", 404);
      return { review_token: state.revision(), rows: state.comparison(), empty_target: state.emptyTarget() };
    },
    async readFolderFile(address, path, token) {
      state.assertProject(address);
      state.assertReview(token);
      if (path.endsWith(".png")) return { binary: true };
      return { oldText: textOf(state.file("project", path)), newText: textOf(state.file("target", path)) };
    },
    async applyFolder(address, paths, direction, token, _message, deletions, leave) {
      state.assertProject(address);
      return state.nativeApply("apply", token, () => {
        const rows = state.comparison();
        const selected = paths.map((path) => {
          const row = rows.find((item) => item.path === path);
          assert.ok(row && state.matchingDirection(row.kind, direction), path);
          return row;
        });
        assert.deepEqual([...deletions].sort(), selected.filter(({ kind }) => kind.startsWith("deleted")).map(({ path }) => path).sort());
        const skipped = rows.filter(({ kind, path }) => kind === "conflict" && !paths.includes(path));
        assert.deepEqual([...leave].sort(), skipped.map(({ path }) => path).sort());
        const moved = direction === "toProject" ? selected.filter(({ path, kind }) =>
          kind === "import" && selected.some((item) => item.path === state.moves.get(path) &&
            item.kind === "deletedRemote" && sameBytes(state.file("project", item.path), state.file("target", path)))) : [];
        const movedPaths = new Set(moved.map(({ path }) => state.moves.get(path)));
        state.transfer(direction, selected.filter(({ path }) => !movedPaths.has(path)).map((row) =>
          moved.includes(row) ? { ...row, fromPath: state.moves.get(row.path) } : row));
      }, status, folderPendingId);
    },
    async retryFolder(address, pendingId) {
      state.assertProject(address);
      if (pendingId !== folderPendingId) throw refusal("review-stale");
      return state.nativeRetry();
    },
    async readFolderIgnore(address) { state.assertProject(address); return state.ignore; },
    async saveFolderIgnore(address, text, revision) { state.assertProject(address); return state.saveIgnore(text, revision); },
  };
}

function gitTransport(state) {
  let first = true;
  let merging = null;
  const status = () => ({
    connected: state.connected, signed_in: true, features: 3, local: true, path: folder,
    branch: "main", first_sync: first, missing: state.missing, merging,
    pending_id: state.pending ? gitPendingId : null,
    ...(merging ? { merge_review_token: "merge-token" } : {}),
  });
  function nativeRows(direction) {
    const comparison = state.comparison();
    const picked = comparison.filter(({ kind }) => state.matchingDirection(kind, direction));
    if (direction !== "toProject") return picked;
    return picked.filter(({ kind, path }) => kind !== "deletedRemote" ||
      !picked.some(({ path: to, kind: change }) => change === "import" && state.moves.get(to) === path))
      .map((row) => state.moves.has(row.path) ? { ...row, fromPath: state.moves.get(row.path) } : row);
  }
  function wireRows(direction) {
    return nativeRows(direction).map(({ path, kind, local, remote, fromPath }) => ({
      path, change: fromPath ? "renamed" : kind.startsWith("deleted") ? "deleted" : local && remote ? "modified" : "added",
    }));
  }
  const result = (count) => ({ status: status(), pushed: { files: count }, merged: "merged", steps: [] });
  function transfer(direction, token, deletions) {
    const rows = nativeRows(direction);
    const remove = rows.filter(({ kind }) => kind.startsWith("deleted")).map(({ path }) => path);
    let stopped = false;
    return state.nativeApply("apply", token, () => {
      assert.deepEqual([...deletions].sort(), remove.sort());
      const conflicts = rows.filter(({ kind }) => kind === "conflict");
      if (conflicts.length) {
        merging = { side: "repository", conflicts: conflicts.map(({ path }) => path), ready: false };
        stopped = true;
        return;
      }
      state.transfer(direction, rows);
      state.noteTransfer(direction, rows.length);
    }, () => stopped ? { ...result(0), stopped: "conflicts" } : result(rows.length), gitPendingId);
  }
  return {
    panelSupported() { return true; },
    async connectionStatus(address) { state.assertProject(address); return status(); },
    async connectLocalRepository(address) { state.assertProject(address); state.connected = true; return status(); },
    async disconnectConnection(address) { state.assertProject(address); state.connected = false; return status(); },
    async checkConnection(address) {
      state.assertProject(address);
      const checked = { status: status(), review_token: state.revision(), branches: ["main"], origin: null, first_sync: null };
      if (first) {
        const rows = state.comparison();
        const ofKind = (kind) => rows.filter((row) => row.kind === kind).map(({ path }) => path);
        return {
          ...checked, project: null, branch: null,
          first_sync: { branch: "main", branches: ["main"], preview: {
            project_only: ofKind("export"), local_only: ofKind("import"), different: ofKind("conflict"),
            equal: [...state.files("project").keys()].filter((path) => !state.ignored(path) && sameBytes(state.file("project", path), state.file("target", path))),
            blocked: [], excluded: [...state.files("target").keys()].filter(state.ignored),
          } },
        };
      }
      return {
        ...checked, branch: { files: wireRows("toProject"), message: "Target changes", author: null },
        project: { files: wireRows("toTarget"), versions: [], versions_total: 0 },
      };
    },
    async firstSyncConnection(address, keep, branch, token) {
      state.assertProject(address);
      assert.equal(keep, "merge");
      assert.equal(branch, "main");
      const rows = state.comparison();
      return state.nativeApply("first-sync", token, () => {
        state.transfer("toProject", rows.filter(({ kind }) => kind === "import"));
        state.transfer("toTarget", rows.filter(({ kind }) => kind === "export"));
        state.noteTransfer("toTarget", rows.length);
        first = false;
      }, () => result(rows.length), gitPendingId);
    },
    async toProjectConnection(address, _message, token, deletions) {
      state.assertProject(address);
      return transfer("toProject", token, deletions);
    },
    async toRepositoryConnection(address, target, token, deletions) {
      state.assertProject(address);
      assert.equal(target, "branch");
      return transfer("toTarget", token, deletions);
    },
    async readFileConnection(address, path, side, token) {
      state.assertProject(address);
      state.assertReview(token);
      const from = side === "incoming" ? "project" : "target";
      const to = side === "incoming" ? "target" : "project";
      if (path.endsWith(".png")) return { path, side, binary: true, too_large: false };
      return { path, side, old: textOf(state.file(from, path)), new: textOf(state.file(to, path)), binary: false, too_large: false };
    },
    async resolveConnection(address, path, keep, token) {
      state.assertProject(address);
      assert.ok(merging?.conflicts.includes(path));
      assert.equal(keep, "incoming");
      assert.equal(token, "merge-token");
      merging = { ...merging, ready: true, conflicts: [] };
      return { status: status() };
    },
    async commitConnection(address, token) {
      state.assertProject(address);
      assert.equal(token, "merge-token");
      assert.ok(merging?.ready);
      const rows = nativeRows("toProject");
      state.transfer("toProject", rows);
      state.noteTransfer("toProject", rows.length);
      merging = null;
      return { status: status() };
    },
    async activityConnection(address) { state.assertProject(address); return { entries: state.history }; },
    async retryConnection(address, pendingId) {
      state.assertProject(address);
      if (pendingId !== gitPendingId) throw refusal("review-stale");
      return state.nativeRetry();
    },
    async readConnectionIgnore(address) { state.assertProject(address); return state.ignore; },
    async saveConnectionIgnore(address, text, revision) { state.assertProject(address); return state.saveIgnore(text, revision); },
  };
}

function dropboxTransport(t, state) {
  const storage = new Map();
  replaceGlobal(t, "localStorage", {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  });

  const remotePath = (path) => {
    assert.ok(path.startsWith(`${folder}/`));
    return path.slice(folder.length + 1);
  };
  const metadata = async (path, entry) => ({
    path, id: entry.id, rev: entry.rev, hash: await contentHash(entry.bytes), size: entry.bytes.length,
  });
  const assertRemote = (path, revision, id) => {
    const entry = state.file("target", path);
    if ((entry?.rev ?? null) !== (revision ?? null) || (id !== undefined && entry?.id !== id)) {
      throw refusal("stale");
    }
    return entry;
  };
  const client = {
    accountId: "account",
    async folder(address) {
      assert.ok(address === folder || address === "id:folder");
      if (state.missing) throw refusal("path/not_found", 409);
      return { id: "id:folder", path: folder };
    },
    async listFiles(address) {
      assert.equal(address, folder);
      if (state.missing) throw refusal("path/not_found", 409);
      return Promise.all([...state.files("target")].map(([path, entry]) => metadata(path, entry)));
    },
    async download(path, revision, id) {
      return assertRemote(remotePath(path), revision, id).bytes.slice();
    },
    async upload(path, bytes, revision) {
      const name = remotePath(path);
      assertRemote(name, revision);
      const entry = state.put("target", name, bytes);
      if (name !== ignorePath) state.writes.push({ side: "target", path: name });
      return metadata(name, entry);
    },
    async remove(path, revision) {
      const name = remotePath(path);
      assertRemote(name, revision);
      state.remove("target", name);
      state.writes.push({ side: "target", path: name });
    },
    async disconnect() { state.connected = false; },
  };

  const kindOf = (path) => path.endsWith(".png") ? "asset" : "text";
  const assets = new Map();
  const operations = new Map();
  replaceGlobal(t, "fetch", async (url, init = {}) => {
    if (url === "/api/config") {
      return Response.json({ text_extensions: [".md"], asset_extensions: [".png"] });
    }
    const base = "/api/documents/paper";
    if (url === `${base}/project?unsuggested=1`) {
      const files = [...state.files("project")];
      return Response.json({
        tree: { files: Object.fromEntries(files.map(([path, entry]) => [path, { kind: kindOf(path), digest: entry.digest }])) },
        texts: Object.fromEntries(files.filter(([path]) => kindOf(path) === "text").map(([path, entry]) => [path, textOf(entry)])),
      });
    }
    if (url === `${base}/assets` && init.method === "PUT") {
      assets.set(digest(init.body), init.body);
      return Response.json({});
    }
    if (url.startsWith(`${base}/assets/`)) {
      const hash = url.split("/").at(-1);
      const entry = [...state.files("project").values()].find((file) => file.digest === hash);
      assert.ok(entry, hash);
      return new Response(entry.bytes);
    }
    assert.equal(url, `${base}/source-change`);
    assert.equal(init.method, "POST");
    const { operation, change, sync } = JSON.parse(init.body);
    assert.equal(typeof operation, "string");
    assert.equal(sync.provider, "dropbox");
    state.calls.push(operation);
    if (operations.has(operation)) {
      assert.equal(init.body, operations.get(operation));
      return Response.json({});
    }
    const interruption = await state.waitForWrite();
    if (interruption === true) return Response.json({ error: "interrupted" }, { status: 503 });
    const current = (path) => state.file("project", path);
    const expectDigest = (path, hash) => assert.equal(current(path)?.digest ?? null, hash);
    for (const { path, file_hash } of change.dependencies) expectDigest(path, file_hash);
    for (const { path, expect } of [...change.delete, ...change.put_binary]) expectDigest(path, expect);
    for (const { from, expect } of change.rename) expectDigest(from, expect);

    const updated = new Map();
    for (const { path, start, end, exact, replacement } of change.patches.toReversed()) {
      const bytes = updated.get(path) ?? current(path).bytes;
      assert.equal(decoder.decode(bytes.slice(start, end)), exact);
      updated.set(path, Buffer.concat([bytes.slice(0, start), encoder.encode(replacement), bytes.slice(end)]));
    }
    for (const { path, text } of change.create) {
      assert.equal(current(path), undefined);
      updated.set(path, text);
    }
    for (const { path, hash } of change.put_binary) {
      assert.ok(assets.has(hash), hash);
      updated.set(path, assets.get(hash));
    }
    for (const [path, value] of updated) {
      state.put("project", path, value);
      state.writes.push({ side: "project", path });
    }
    for (const { path } of change.delete) {
      state.remove("project", path);
      state.writes.push({ side: "project", path });
    }
    for (const { from, to } of change.rename) {
      state.rename("project", from, to);
      state.writes.push({ side: "project", path: to, from });
    }
    operations.set(operation, init.body);
    if (interruption === "afterCommit") return Response.json({ error: "response lost" }, { status: 503 });
    return Response.json({});
  });

  return client;
}

export const syncTransportFixtures = {
  git(t) {
    const state = scene(t);
    return {
      state, context: { project, api: gitTransport(state) },
      connectArgs: [folder, { local: true }], whole: true,
      firstDirection: "toProject",
      firstOptions: { firstSync: { keep: "merge", branch: "main" } },
      renameDeletions: [],
      retryId: (failure) => {
        assert.equal(failure.body?.pending_id, gitPendingId);
        return failure.body.pending_id;
      },
    };
  },
  folder(t) {
    const state = scene(t);
    const values = new Map();
    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
    return {
      state, context: { project, transport: folderTransport(state), storage },
      connectArgs: [], firstDirection: "toTarget", firstOptions: {},
      renameDeletions: ["old.md"], retryId: (failure) => {
        assert.equal(failure.body?.pending_id, folderPendingId);
        return failure.body.pending_id;
      },
    };
  },
  dropbox(t) {
    const state = scene(t);
    return {
      state, context: { slug: "paper" },
      connectArgs: [{ client: dropboxTransport(t, state), folder }], firstDirection: "toTarget", firstOptions: {},
      renameDeletions: ["old.md"], retryId: (_failure, plan) => plan.operationId,
    };
  },
};
