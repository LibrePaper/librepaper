// The assistant's document tools, end to end: a real `librepaper mcp`
// bridge on stdio, resolving a runner connection record, talking plain RPC to
// a real deployment. This is the hop no unit test can see: served schemas,
// the bridge's injected operation identity, and the result mapping.
// Requires a built librepaper binary and LIBREPAPER_TEST_POSTGRES_URL.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { LoroDoc } from "loro-crdt";
import { listChanges } from "../../src/lib/track-changes.js";
import { deploymentBinary, startDeployment } from "../helpers/deployment.mjs";

const deployment = await startDeployment({ label: "agent_bridge" });
if (!deployment || deployment.unavailable) {
  console.log(`agent-bridge: ${deployment?.unavailable || "no librepaper binary; run cargo build"}; skipping`);
  process.exit(0);
}

let state;
let bridge;
try {
  const { slug } = await deployment.publish({
    title: "Bridge",
    source: "# Bridge\n\nThe first paragraph.\n",
    source_format: "markdown",
  });
  // Tracked changes edit the document, so the agent needs an editor link.
  const sharing = await fetch(`${deployment.base}/api/documents/${slug}/share`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-librepaper-client": "1", cookie: deployment.cookie },
    body: JSON.stringify({ create: { kind: "link", role: "editor", until: "1d", name: "Agent" } }),
  }).then((response) => response.json());
  const link = new URL(sharing.created.url, deployment.base).href;

  // The record the desktop app writes before it starts a runner, under the
  // name the runner derives (`runner_connection_name`). It holds the document
  // URL without its key: the bridge authenticates with the grant alone and
  // the server resolves the link from it.
  const documentUrl = new URL(link);
  documentUrl.hash = "";
  documentUrl.pathname = `/docs/${slug}`;
  state = await mkdtemp(join(tmpdir(), "librepaper-agent-bridge-"));
  const conversation = "c".repeat(32);
  const name = `runner-${createHash("sha256").update(`${documentUrl.href}\0${conversation}`).digest("hex").slice(0, 48)}`;
  await mkdir(join(state, "librepaper", "local"), { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  await writeFile(join(state, "librepaper", "local", "connections.json"),
    JSON.stringify({ [name]: { link: documentUrl.href, origin: "http://127.0.0.1", created: now, used: now } }), { mode: 0o600 });

  // What the sidebar runner hands its bridge: the scoped grant the signed-in
  // page mints, in a private file beside the connection record, named only in
  // the bridge's environment. Without it the bridge has no bearer, and a link
  // alone is refused.
  const minted = await fetch(`${deployment.base}/api/documents/${slug}/agent-token`, {
    method: "POST",
    headers: {
      origin: deployment.base, cookie: deployment.cookie, "x-librepaper-client": "shell",
      "x-librepaper-key": decodeURIComponent(new URL(link).pathname.split("/").pop()),
    },
  }).then((response) => response.json());
  assert.match(minted.token || "", /^lpa_/, `agent-token refused: ${JSON.stringify(minted)}`);
  const grantFile = join(state, "librepaper", "local", `${name}.grant`);
  await writeFile(grantFile, minted.token, { mode: 0o600 });

  // The runner writes the model name here; the bridge sends it with each call.
  const labelFile = join(state, "agent-label");
  await writeFile(labelFile, "Opus 5.5\n");

  bridge = spawn(deploymentBinary(), ["mcp", "--connection", name], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, XDG_STATE_HOME: state, LIBREPAPER_AGENT_LABEL_FILE: labelFile, LIBREPAPER_RUNNER_GRANT_FILE: grantFile },
  });
  let stderr = "";
  bridge.stderr.on("data", (bytes) => { stderr += bytes; });
  const pending = new Map();
  createInterface({ input: bridge.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  let next = 0;
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => reject(new Error(`${method} timed out\n${stderr}`)), 15000);
    pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;

  const initialized = await rpc("initialize", {
    protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agent-bridge-test", version: "1" },
  });
  assert.ok(initialized.result, `initialize failed: ${JSON.stringify(initialized)}\n${stderr}`);
  assert.match(initialized.result.instructions || "", /document/i, "the server's instructions reach the agent");
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  // The model never sees an operation key: the bridge owns identity. The
  // bridge adds the reference tools (DOI and Zotero), which it answers on
  // this machine.
  const { tools } = (await rpc("tools/list", {})).result;
  assert.deepEqual(tools.map((tool) => tool.name).sort(),
    ["document_apply", "document_comment", "document_compile", "document_files", "document_propose", "document_read", "document_result", "document_withdraw", "reference_from_doi", "reference_from_zotero", "reference_search_zotero"]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.properties.operation, undefined, `${tool.name} offers no operation key`);
    assert.equal(tool.inputSchema.properties.target_operation, undefined, `${tool.name} offers no target operation`);
  }

  // A mutation before any read is refused by the bridge itself.
  const early = await call("document_comment", { action: "create", body: "Too early" });
  assert.equal(early.isError, true);
  assert.equal(early.structuredContent.error.code, "read_required");

  const read = await call("document_read", { queries: [{ kind: "search", query: "first paragraph" }] });
  assert.notEqual(read.isError, true, JSON.stringify(read));
  const hit = read.structuredContent.results[0];
  const rangeId = hit.matches?.[0]?.range_id;
  assert.ok(rangeId, `the search names a range: ${JSON.stringify(hit)}`);

  // A page open on the document, the way the browser holds its socket, so the
  // agent's comment can be seen arriving without a reload.
  const page = new WebSocket(`${deployment.base.replace("http", "ws")}/ws/${slug}`, { headers: { cookie: deployment.cookie } });
  const frames = [];
  page.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
  await new Promise((done, fail) => {
    page.addEventListener("open", done, { once: true });
    page.addEventListener("error", () => fail(new Error("the page socket could not be opened")), { once: true });
  });
  const seen = async (what, match) => {
    for (let waited = 0; waited < 15000; waited += 50) {
      const found = frames.find(match);
      if (found) return found;
      await new Promise((done) => setTimeout(done, 50));
    }
    throw new Error(`the page never received ${what}; got ${JSON.stringify(frames.map((frame) => frame.type === "comments-changed" ? frame : frame.type))}`);
  };
  await seen("hello", (frame) => frame.type === "hello");
  // An editor's page joins the room when it opens the source, as the
  // browser's editor does right after hello.
  page.send(JSON.stringify({ type: "doc-open", protocol: "librepaper.room.v3", vector: "", request_id: "open" }));
  await seen("the doc-open reply", (frame) => frame.type === "doc-rows");

  // The comment carries no operation from the model and still lands.
  const comment = await call("document_comment", {
    action: "create", body: "Checked end to end.", view_id: read.structuredContent.view_id, range_id: rangeId,
  });
  assert.notEqual(comment.isError, true, JSON.stringify(comment));
  // The open page is told, so it refreshes its comments rather than waiting
  // for a reload.
  await seen("comments-changed", (frame) => frame.type === "comments-changed" && frame.state?.total === 1);

  // A suggestion pass is a tracked change in the document. The open page is
  // sent it as an ordinary document update, so it holds the change without a
  // reload; no message of its own announces it.
  const mirror = new LoroDoc();
  const base64 = (text) => Uint8Array.from(Buffer.from(text, "base64"));
  const joinFrame = frames.find((frame) => frame.type === "doc-rows");
  for (const update of joinFrame.updates || []) mirror.import(base64(update));
  const proposed = await call("document_propose", {
    view_id: read.structuredContent.view_id, publish: "suggestions", validation: "source",
    patches: [{ range_id: rangeId, replacement: "The revised paragraph" }],
  });
  assert.notEqual(proposed.isError, true, JSON.stringify(proposed));
  assert.ok(JSON.stringify(proposed.structuredContent).includes('"kind":"change"'),
    `the pass reports its effects as changes: ${JSON.stringify(proposed.structuredContent).slice(0, 400)}`);
  assert.equal(frames.some((frame) => String(frame.type).startsWith("proposal")), false, "no proposal frame exists any more");
  await seen("the tracked change as a document update", (frame) => frame.type === "doc-update");
  for (const frame of frames.filter((item) => item.type === "doc-update")) mirror.import(base64(frame.update));
  const changes = listChanges(mirror);
  assert.equal(changes.length, 1, `the page holds one pending change: ${JSON.stringify(changes)}`);
  // Only the words that differ are tracked: the shared " paragraph" is left alone.
  assert.equal(changes[0].inserted, "The revised");
  assert.equal(changes[0].deleted, "first", "the change keeps the words it replaced");
  assert.equal(changes[0].author, "Opus 5.5", "the change carries the model name");
  assert.match(changes[0].who, /^agent-v2:[0-9a-f]{64}$/, "and a versioned agent digest, not an account");
  assert.ok(changes[0].run, "a pass tags its changes with a run");
  page.close();
  const stored = await fetch(`${deployment.base}/api/documents/${slug}/comments`, {
    headers: { "x-librepaper-client": "1", cookie: deployment.cookie },
  }).then((response) => response.json());
  const bodies = (stored.comments || stored.items || stored).map?.((item) => item.body) || [];
  assert.ok(bodies.includes("Checked end to end."), `the comment is stored: ${JSON.stringify(stored).slice(0, 400)}`);
  const items = stored.comments || stored.items || stored;
  assert.ok(items.length >= 1 && items.every((item) => item.creator === "Opus 5.5"), `the agent's comment carries the model name: ${JSON.stringify(items.map((item) => item.creator))}`);
  console.log("agent-bridge: tools listed, read, and a comment stored through the real bridge");
} finally {
  bridge?.kill();
  await deployment.stop();
  if (state) await rm(state, { recursive: true, force: true });
}
