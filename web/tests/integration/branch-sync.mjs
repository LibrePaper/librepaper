// The Git branch target (experiment), end to end: the real desktop service, a
// real server on a throwaway PostgreSQL database, and a real bare repository
// that a coauthor pushes to with plain git. Edits on the web go through the
// room's socket, as a browser makes them.
//
// The service only connects to addresses such as https://, so a git
// configuration of this test's own rewrites one to the bare repository. An
// ssh:// address goes to it through a stand-in for ssh, which can drop a push.
//
// Needs what sync-cli.mjs needs; `tools/dev/db branch-sync-test` provides it.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { createProjectSession } from "../../src/lib/project-session.js";
import { listChanges, reject, trackedSplice } from "../../src/lib/track-changes.js";
import { deploymentBinary, startDeployment, until } from "../helpers/deployment.mjs";

const deployment = await startDeployment({
  label: "branch_sync", handle: "tester", advanced: "[limits]\npublisher_uploads_per_hour = 100000\n",
});
if (!deployment || deployment.unavailable) {
  console.log(`branch-sync: ${deployment?.unavailable || "no librepaper binary; run cargo build"}; skipping`);
  process.exit(0);
}
const base = deployment.base;
const binary = deploymentBinary();
const owner = { "x-librepaper-client": "1", cookie: deployment.cookie };
const root = await mkdtemp(join(tmpdir(), "librepaper-branch-sync-"));

// ------------------------------------------------ isolated git and service

const ADDRESS = "https://git.example.invalid/team/paper.git";
const remote = join(root, "remote.git");
const home = join(root, "home");
for (const name of ["config", "state", "cache", "data"]) mkdirSync(join(home, name), { recursive: true });
const gitConfig = join(root, "gitconfig");
writeFileSync(gitConfig, `[init]\n\tdefaultBranch = main\n[user]\n\tname = Ann Coauthor\n\temail = ann@example.invalid\n[url "${remote}"]\n\tinsteadOf = ${ADDRESS}\n`);
const env = {
  PATH: process.env.PATH, HOME: home,
  XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state"),
  XDG_CACHE_HOME: join(home, "cache"), XDG_DATA_HOME: join(home, "data"),
  GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
};
// Stands in for ssh, for the one ssh:// address below. While `sshDrop` exists,
// the next push gets the remote's refs, starts sending, and loses the
// connection before the remote has read any of it.
const SSH_ADDRESS = "ssh://git@git.example.invalid/team/paper.git";
const sshDrop = join(root, "ssh-drop");
const fakeSsh = join(root, "ssh.sh");
writeFileSync(fakeSsh, `unset GIT_DIR
case "$*" in
  *git-receive-pack*)
    if [ -e '${sshDrop}' ]; then
      rm -f '${sshDrop}'
      git receive-pack --advertise-refs '${remote}'
      head -c 1 >/dev/null
      echo 'Connection to git.example.invalid closed by remote host.' >&2
      exit 255
    fi
    exec git receive-pack '${remote}' ;;
  *) exec git upload-pack '${remote}' ;;
esac
`);
env.GIT_SSH_COMMAND = `sh '${fakeSsh}'`;
env.GIT_SSH_VARIANT = "simple";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
const gitText = (cwd, ...args) => git(cwd, ...args).toString("utf8").trim();

/// A forwarding proxy. While `cut` is on, the server gets the first change and
/// acts on it, its answer is lost, and nothing after that gets through.
/// `hold` stops the next change and leaves the sender waiting: "before" never
/// gives it to the server, "after" keeps the server's answer back. `held` says
/// that moment has come.
let cut = "";
let hold = "";
let held = false;
const proxy = http.createServer((request, response) => {
  const change = request.method === "POST" && request.url.includes("/source-change");
  if (cut === "down") { request.socket.destroy(); return; }
  const cutting = cut === "next" && change;
  if (cutting) cut = "down";
  const holding = change ? hold : "";
  if (holding) hold = "";
  if (holding === "before") { request.resume(); request.once("end", () => { held = true; }); return; }
  const target = new URL(base);
  const upstream = http.request({
    hostname: target.hostname, port: target.port, path: request.url, method: request.method,
    headers: { ...request.headers, host: target.host },
  }, (reply) => {
    if (cutting) { reply.resume(); reply.once("end", () => request.socket.destroy()); return; }
    if (holding === "after") { reply.resume(); reply.once("end", () => { held = true; }); return; }
    response.writeHead(reply.statusCode, reply.headers);
    reply.pipe(response);
  });
  upstream.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end(); });
  request.pipe(upstream);
});
await new Promise((done) => proxy.listen(0, "127.0.0.1", done));
const site = `http://127.0.0.1:${proxy.address().port}`;
const listener = http.createServer();
await new Promise((done) => listener.listen(0, "127.0.0.1", done));
env.LIBREPAPER_LOCAL_PORT = String(listener.address().port);
await new Promise((done) => listener.close(done));
env.LIBREPAPER_SERVER = `${site}/`;
const run = (args, options = {}) => promisify(execFile)(binary, args, { env, timeout: 60000, ...options });

// ------------------------------------------------ the project on the web

let slug = "";
async function texts() {
  const response = await fetch(`${base}/api/documents/${slug}/project`, { headers: owner });
  assert.equal(response.status, 200);
  const body = await response.json();
  return { files: body.tree.files, texts: body.texts };
}
const config = await (await fetch(`${base}/api/config`)).json();

/// Opens the project as a page does, changes it, and waits until it is saved.
async function onWeb(change) {
  const socket = new WebSocket(`${base.replace("http", "ws")}/ws/${slug}`, { headers: { cookie: deployment.cookie } });
  await new Promise((done, fail) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", fail, { once: true }); });
  let pending = 0;
  const session = createProjectSession({
    send: (message) => socket.send(JSON.stringify(message)), presenceId: () => `branch-${randomBytes(4).toString("hex")}`,
    name: "Tester", onState: (next) => { pending = next.pending; },
    fetchReference: async (reference) => new Uint8Array(await (await fetch(new URL(reference, base), { headers: owner })).arrayBuffer()),
  });
  session.setRules(config);
  socket.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data));
    if (frame.type === "hello") socket.send(JSON.stringify(session.open()));
    else if (frame.type === "doc-state") session.start(frame);
    else if (frame.type === "doc-rows") session.rows(frame);
    else if (frame.type === "doc-update") session.apply(frame.update);
    else if (frame.type === "doc-gap") session.gap(frame.vector);
    else if (frame.type === "doc-ack") session.acknowledge(frame.upTo || 0);
    else if (frame.type === "doc-durable") session.durable(frame.vector);
  });
  await until("the page to join", () => session.joined);
  try {
    change(session, (path) => session.list().find((file) => file.path === path).id);
    session.doc.commit();
    await new Promise((done) => setTimeout(done, 100));
    await until("the edit to be saved", () => pending === 0);
  } finally {
    session.leave();
    socket.close();
  }
}
const editOnWeb = (path, from, to) => onWeb((session, id) => {
  const body = session.textOf(id(path));
  const at = body.toString().indexOf(from);
  assert.ok(at >= 0, `${path} contains ${from}`);
  body.delete(at, from.length);
  body.insert(at, to);
});

// ------------------------------------------------ the desktop service

let shell;
async function startService() {
  shell = JSON.parse((await run(["local", "endpoint"])).stdout.trim().split("\n").at(-1));
}
async function send(step, body = {}, headers = {}) {
  const response = await fetch(`${shell.address}librepaper/local/branch/${step}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${shell.token}`, "X-LibrePaper-Origin": site, "X-LibrePaper-Shell-Ask": "1", "content-type": "application/json", ...headers },
    body: JSON.stringify({ project: `${site}/docs/${slug}`, ...body }),
  });
  return { status: response.status, body: await response.json() };
}
async function ok(step, body, headers) {
  const answer = await send(step, body, headers);
  assert.equal(answer.status, 200, `${step}: ${JSON.stringify(answer.body)}`);
  return answer.body;
}
const kinds = (review) => Object.fromEntries(review.rows.map((row) => [row.path, row.kind]));
/// Moves the named files, or everything that can go that way without a choice.
function move(review, direction, paths, extra = {}) {
  const goes = { toProject: ["import", "combined", "deletedRemote"], toTarget: ["export", "combined", "deletedLocal"] }[direction];
  const chosen = paths ?? review.rows.filter((row) => goes.includes(row.kind)).map((row) => row.path);
  return send("apply", {
    review_token: review.review_token, direction, paths: chosen,
    leave: review.rows.filter((row) => row.kind === "conflict" && !chosen.includes(row.path)).map((row) => row.path),
    reviewed_deletions: review.rows.filter((row) => chosen.includes(row.path) && row.kind === (direction === "toProject" ? "deletedRemote" : "deletedLocal")).map((row) => row.path),
    ...extra,
  });
}
async function moves(...args) {
  const answer = await move(...args);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

// ------------------------------------------------ killing the service

// Linux only: processes are found and identified through /proc.
const canKill = existsSync("/proc/self/stat");
function procStat(pid) {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    return { pid: Number(pid), state: fields[0], parent: Number(fields[1]), start: fields[19] };
  } catch {
    return null;
  }
}
const alive = (found) => {
  const now = procStat(found.pid);
  return now !== null && now.start === found.start && now.state !== "Z";
};
function kill(found) {
  if (!alive(found)) return;
  try { process.kill(found.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
}
/// The running service, checked to be the one this test started.
function service() {
  const { pid } = JSON.parse(readFileSync(join(home, "state/librepaper/local/service.json"), "utf8"));
  const environment = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
  assert.ok(environment.includes(`XDG_STATE_HOME=${join(home, "state")}`), `${pid} is this test's service`);
  return procStat(pid);
}
function descendants(top) {
  const all = readdirSync("/proc").filter((name) => /^\d+$/.test(name)).map(procStat).filter(Boolean);
  const found = [top];
  for (const parent of found) found.push(...all.filter((one) => one.parent === parent.pid));
  return found.slice(1);
}
/// Every process seen under a killed service, so none outlives the test.
const strays = [];
/// Sends `request`, waits for the hold point, and kills the service there, with
/// the processes it started when `withChildren`. Answers those processes.
async function killAt(request, reached, withChildren = false) {
  let outcome;
  const asked = request().then((answer) => { outcome = JSON.stringify(answer); }, () => { outcome = "lost"; });
  await until("the hold point", () => outcome !== undefined || reached());
  assert.equal(outcome, undefined, "the request is still held");
  const running = service();
  const children = descendants(running);
  strays.push(...children);
  kill(running);
  if (withChildren) children.forEach(kill);
  await asked;
  assert.equal(outcome, "lost");
  await until("the killed processes to end", () => !alive(running) && (!withChildren || !children.some(alive)));
  return children;
}

// A hook of the bare repository that waits for as long as its `.hold` file is
// there, and says so with `.reached`. It gives up after half a minute.
const holdFile = (hook, kind) => join(root, `${hook}.${kind}`);
function holdAt(hook) {
  rmSync(holdFile(hook, "reached"), { force: true });
  writeFileSync(holdFile(hook, "hold"), "");
  writeFileSync(join(remote, "hooks", hook), `#!/bin/sh
cat >/dev/null
: > '${holdFile(hook, "reached")}'
n=0
while [ -e '${holdFile(hook, "hold")}' ] && [ $n -lt 600 ]; do sleep 0.05; n=$((n+1)); done
`, { mode: 0o755 });
  return () => existsSync(holdFile(hook, "reached"));
}
function release(hook) {
  rmSync(holdFile(hook, "hold"), { force: true });
  rmSync(join(remote, "hooks", hook), { force: true });
}

// ------------------------------------------------ the coauthor

const ann = join(root, "ann");
function annPushes(message, files, removed = []) {
  git(ann, "pull", "--quiet", "--rebase");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(ann, path)), { recursive: true });
    writeFileSync(join(ann, path), content);
  }
  for (const path of removed) rmSync(join(ann, path));
  git(ann, "add", "--all");
  git(ann, "commit", "--quiet", "-m", message);
  git(ann, "push", "--quiet", "origin", "HEAD:main");
}
const onBranch = (path) => git(remote, "cat-file", "blob", `main:${path}`).toString("utf8");
const tip = () => gitText(remote, "rev-parse", "main");

async function scenario(name, body) {
  try { await body(); } catch (error) { error.message = `${name}: ${error.message}`; throw error; }
  console.log(`branch-sync: ${name}`);
}

const PAPER = "First line.\nSecond line.\nThird line.\nFourth line.\nFifth line.\n";
/// A valid PNG of one grey pixel; the server refuses anything less.
function png(grey) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", Buffer.from("00000001000000010800000000", "hex")),
    chunk("IDAT", deflateSync(Buffer.from([0, grey]))), chunk("IEND", Buffer.alloc(0)),
  ]);
}
const WORKFLOW = "on: push\njobs: {}\n";
const commits = () => Number(gitText(remote, "rev-list", "--count", "main"));
/// Both sides hold exactly this text for `path`, and there is nothing to do.
async function agreed(path, text) {
  assert.equal(onBranch(path), text);
  assert.equal((await texts()).texts[path], text);
  assert.deepEqual((await ok("check")).rows, []);
}

try {
  git(root, "init", "--quiet", "--bare", "-b", "main", "remote.git");
  git(root, "clone", "--quiet", remote, "ann");
  git(ann, "checkout", "--quiet", "-B", "main");
  for (const [path, content] of Object.entries({ "paper.md": PAPER, "notes.md": "Notes.\n", "Makefile": "all:\n\ttrue\n", ".github/workflows/ci.yml": WORKFLOW })) {
    mkdirSync(dirname(join(ann, path)), { recursive: true });
    writeFileSync(join(ann, path), content);
  }
  git(ann, "add", "--all");
  git(ann, "commit", "--quiet", "-m", "Start");
  git(ann, "push", "--quiet", "-u", "origin", "main");

  // The project starts as a folder with one file alike and one of its own.
  const json = { "content-type": "application/json" };
  const asked = await (await fetch(`${base}/api/auth/device`, { method: "POST", headers: json, body: "{}" })).json();
  assert.equal((await fetch(`${base}/api/auth/device/approve`, { method: "POST", headers: { ...owner, ...json }, body: JSON.stringify({ user_code: asked.user_code }) })).status, 200);
  const { token } = await (await fetch(`${base}/api/auth/device/token`, { method: "POST", headers: json, body: JSON.stringify({ device_code: asked.device_code }) })).json();
  const folder = join(root, "folder");
  mkdirSync(folder);
  writeFileSync(join(folder, "paper.md"), PAPER);
  writeFileSync(join(folder, "draft.md"), "A draft.\n");
  const made = await run(["push", "--title", "Branch test"], { cwd: folder, env: { ...env, LIBREPAPER_SERVER: base, LIBREPAPER_TOKEN: token } });
  slug = `${made.stdout}${made.stderr}`.match(/\/docs\/([\w-]+)/)?.[1];
  assert.ok(slug, `the publish names the project: ${made.stdout}${made.stderr}`);
  mkdirSync(join(home, "state/librepaper"), { recursive: true });
  writeFileSync(join(home, "state/librepaper/tokens.json"), JSON.stringify({ [site]: token }), { mode: 0o600 });
  await startService();

  await scenario("connecting asks the person once", async () => {
    const refused = await send("connect", { url: ADDRESS });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.reason, "ask");
    const status = await ok("connect", { url: ADDRESS }, { "X-LibrePaper-Shell-Answer": refused.body.ask });
    assert.equal(status.branch, "main");
    assert.deepEqual((await ok("branches")).branches, ["main"]);
  });

  await scenario("a first sync moves what one side has and asks nothing", async () => {
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "draft.md": "export", "notes.md": "import" });
    await moves(review, "toProject");
    await moves(await ok("check"), "toTarget");
    assert.deepEqual((await ok("check")).rows, []);
    assert.equal(onBranch("draft.md"), "A draft.\n");
    assert.equal((await texts()).texts["notes.md"], "Notes.\n");
    assert.equal(onBranch("Makefile"), "all:\n\ttrue\n");
    assert.equal(onBranch(".github/workflows/ci.yml"), WORKFLOW);
  });

  await scenario("edits to different lines meet, pulling first", async () => {
    annPushes("Ann edits the first line", { "paper.md": PAPER.replace("First line.", "First line by Ann.") });
    await editOnWeb("paper.md", "Fifth line.", "Fifth line from the web.");
    const before = tip();
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "paper.md": "combined" });
    const both = PAPER.replace("First line.", "First line by Ann.").replace("Fifth line.", "Fifth line from the web.");
    assert.equal((await ok("file", { path: "paper.md", review_token: review.review_token })).mergedText, both);
    await moves(review, "toProject");
    assert.equal((await texts()).texts["paper.md"], both);
    assert.equal(tip(), before, "a pull leaves the branch alone");
    const next = await ok("check");
    assert.deepEqual(kinds(next), { "paper.md": "export" });
    await moves(next, "toTarget", undefined, { message: "Tidy the ending" });
    assert.equal(onBranch("paper.md"), both);
    assert.equal(gitText(remote, "log", "-1", "--format=%P|%s", "main"), `${before}|Tidy the ending`);
    assert.equal(gitText(remote, "log", "-1", "--format=%an", "main"), "tester", "edits in no saved version are credited to whoever pushes");
    assert.deepEqual((await ok("check")).rows, []);
  });

  await scenario("a coauthor who pushes first is not overwritten", async () => {
    await editOnWeb("draft.md", "A draft.", "A better draft.");
    const review = await ok("check");
    annPushes("Ann adds a file", { "appendix.md": "Appendix.\n" });
    const theirs = tip();
    const refused = await move(review, "toTarget");
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, "changed");
    assert.equal(tip(), theirs);
    const again = await ok("check");
    assert.deepEqual(kinds(again), { "appendix.md": "import", "draft.md": "export" });
    await moves(again, "toTarget");
    await moves(await ok("check"), "toProject");
    assert.deepEqual((await ok("check")).rows, []);
    assert.equal(onBranch("draft.md"), "A better draft.\n");
  });

  await scenario("a choice settles the overlap and keeps the other edits", async () => {
    const start = onBranch("paper.md");
    annPushes("Ann edits two places", { "paper.md": start.replace("Second line.", "Second line, Ann.").replace("Fifth line from the web.", "Fifth line, Ann again.") });
    await editOnWeb("paper.md", "Second line.", "Second line, web.");
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "paper.md": "conflict" });
    await moves(review, "toTarget", ["paper.md"]);
    assert.equal(onBranch("paper.md"), start.replace("Second line.", "Second line, web.").replace("Fifth line from the web.", "Fifth line, Ann again."));
    await moves(await ok("check"), "toProject");
    assert.deepEqual((await ok("check")).rows, []);
    assert.equal((await texts()).texts["paper.md"], onBranch("paper.md"));
  });

  await scenario("keeping the branch's side leaves the web text in History", async () => {
    const start = onBranch("paper.md");
    annPushes("Ann edits the fourth line", { "paper.md": start.replace("Fourth line.", "Fourth line, Ann.") });
    await editOnWeb("paper.md", "Fourth line.", "Fourth line, unsaved.");
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "paper.md": "conflict" });
    await moves(review, "toProject", ["paper.md"]);
    assert.ok((await texts()).texts["paper.md"].includes("Fourth line, Ann."));
    const history = `${base}/api/documents/${slug}/history`;
    const { labels } = await (await fetch(history, { headers: owner })).json();
    const before = labels.find((label) => label.label?.startsWith("Before sync "));
    assert.ok(before, JSON.stringify(labels));
    const version = await (await fetch(`${history}/${before.sha}`, { headers: owner })).json();
    assert.ok(version.texts["paper.md"].includes("Fourth line, unsaved."));
    // Back to the text the later scenarios edit.
    annPushes("Ann restores the fourth line", { "paper.md": start });
    await moves(await ok("check"), "toProject");
    assert.deepEqual((await ok("check")).rows, []);
  });

  await scenario("an answer that is lost does not undo the person's edit", async () => {
    const start = onBranch("paper.md");
    annPushes("Ann edits the third line", { "paper.md": start.replace("Third line.", "Third line, Ann.") });
    await editOnWeb("paper.md", "First line by Ann.", "First line, web.");
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "paper.md": "combined" });
    cut = "next";
    assert.notEqual((await move(review, "toProject")).status, 200);
    assert.equal(cut, "down", "the server got the change");
    cut = "";
    const status = await ok("status");
    assert.ok(status.pending_id, "the send is waiting to be settled");
    await ok("retry", { pending_id: status.pending_id });
    const next = await ok("check");
    assert.deepEqual(kinds(next), { "paper.md": "export" });
    await moves(next, "toTarget");
    assert.equal(onBranch("paper.md"), start.replace("Third line.", "Third line, Ann.").replace("First line by Ann.", "First line, web."));
  });

  await scenario("figures and deletions travel both ways", async () => {
    annPushes("Ann adds a figure and drops the notes", { "fig/plot.png": png(1) }, ["notes.md"]);
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "fig/plot.png": "import", "notes.md": "deletedRemote" });
    const unconfirmed = await move(review, "toProject", undefined, { reviewed_deletions: [] });
    assert.notEqual(unconfirmed.status, 200, "a deletion needs its own confirmation");
    await moves(review, "toProject");
    const held = await texts();
    assert.equal(held.files["fig/plot.png"].kind, "asset");
    assert.equal(held.files["notes.md"], undefined);
    assert.deepEqual((await ok("check")).rows, []);
    await onWeb((session) => session.removeEntries(session.list().filter((file) => file.path === "draft.md")));
    const gone = await ok("check");
    assert.deepEqual(kinds(gone), { "draft.md": "deletedLocal" });
    await moves(gone, "toTarget");
    assert.throws(() => onBranch("draft.md"));
    assert.ok(git(remote, "cat-file", "blob", "main:fig/plot.png").equals(png(1)));
  });

  // The next scenarios have a page of their own, and drop it at the end.
  let page = "Alpha.\n\n\n\nOmega.\n";
  annPushes("Ann adds a page", { "edge.md": page });
  await moves(await ok("check"), "toProject");
  await agreed("edge.md", page);

  if (!canKill) console.log("branch-sync: no /proc; skipping the scenarios that kill the service");
  else {
    await scenario("a push killed before the branch moved is sent again", async () => {
      await editOnWeb("edge.md", "Omega.", "Omega, once.");
      page = page.replace("Omega.", "Omega, once.");
      const [before, count] = [tip(), commits()];
      const review = await ok("check");
      const reached = holdAt("pre-receive");
      const children = await killAt(() => move(review, "toTarget"), reached, true);
      assert.ok(children.length, "git was killed with the service");
      release("pre-receive");
      assert.equal(tip(), before);
      await startService();
      assert.equal((await ok("status")).pending, false);
      const next = await ok("check");
      assert.deepEqual(kinds(next), { "edge.md": "export" });
      await moves(next, "toTarget");
      assert.equal(commits(), count + 1);
      await agreed("edge.md", page);
    });

    await scenario("a push killed after the branch moved is found there", async () => {
      await editOnWeb("edge.md", "Omega, once.", "Omega, twice.");
      page = page.replace("Omega, once.", "Omega, twice.");
      const count = commits();
      const review = await ok("check");
      const reached = holdAt("post-receive");
      const children = await killAt(() => move(review, "toTarget"), reached);
      assert.equal(onBranch("edge.md"), page, "the remote has the push");
      release("post-receive");
      await until("the orphaned git to end", () => !children.some(alive));
      await startService();
      assert.equal((await ok("status")).pending, false);
      await agreed("edge.md", page);
      assert.equal(commits(), count + 1);
    });

    for (const [when, from, to] of [["before", "Alpha.", "Alpha, once."], ["after", "Alpha, once.", "Alpha, twice."]]) {
      await scenario(`a pull killed ${when} the server applied it is settled by a retry`, async () => {
        const old = page;
        page = page.replace(from, to);
        annPushes(`Ann edits the page ${when}`, { "edge.md": page });
        const before = tip();
        const review = await ok("check");
        assert.deepEqual(kinds(review), { "edge.md": "import" });
        [hold, held] = [when, false];
        await killAt(() => move(review, "toProject"), () => held);
        assert.equal((await texts()).texts["edge.md"], when === "before" ? old : page);
        await startService();
        const status = await ok("status");
        assert.ok(status.pending_id, "the send is waiting to be settled");
        await ok("retry", { pending_id: status.pending_id });
        assert.equal((await ok("status")).pending, false);
        await agreed("edge.md", page);
        assert.equal(tip(), before);
      });
    }
  }

  await scenario("a branch deleted on the remote takes nothing off the web", async () => {
    const [old, oldPage] = [tip(), onBranch("edge.md")];
    const omega = oldPage.match(/Omega.*\n/)[0];
    await editOnWeb("edge.md", omega, "Omega, before the deletion.\n");
    const stale = await ok("check");
    git(remote, "update-ref", "-d", "refs/heads/main");
    const refused = await move(stale, "toTarget");
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, "changed");
    const web = await texts();
    const gone = await ok("check");
    assert.equal(gone.empty_target, true);
    assert.ok(gone.rows.every((row) => row.kind === "conflict" && row.local && !row.remote), JSON.stringify(gone.rows));
    const paths = gone.rows.map((row) => row.path);
    assert.ok(paths.includes("edge.md") && paths.includes("paper.md"), JSON.stringify(paths));
    const pulled = await move(gone, "toProject", paths);
    assert.equal(pulled.status, 409);
    assert.equal(pulled.body.reason, "folder-empty");
    assert.deepEqual(await texts(), web);
    assert.equal(gitText(remote, "for-each-ref", "--format=%(refname)"), "");
    await moves(await ok("check"), "toTarget", paths);
    for (const [path, text] of Object.entries(web.texts)) assert.equal(onBranch(path), text, path);
    assert.deepEqual((await ok("check")).rows, []);
    // The remote gets its history back, which is older than the web again.
    git(remote, "update-ref", "refs/heads/main", old);
    const back = await ok("check");
    assert.deepEqual(kinds(back), { "edge.md": "import" });
    assert.deepEqual(await texts(), web);
    await moves(back, "toProject");
    await agreed("edge.md", oldPage);
    page = oldPage.replace(omega, "Omega, again.\n");
    await editOnWeb("edge.md", omega, "Omega, again.\n");
    await moves(await ok("check"), "toTarget");
    await agreed("edge.md", page);
  });

  await scenario("a force push to an older commit overwrites nothing unasked", async () => {
    git(ann, "pull", "--quiet", "--rebase");
    const older = tip();
    const alpha = page.match(/Alpha.*\n/)[0];
    annPushes("Ann adds more", { "edge.md": page.replace(alpha, "Alpha, three.\n"), "added.md": "Added.\n" });
    await moves(await ok("check"), "toProject");
    await editOnWeb("edge.md", "Omega, again.", "Omega, web.");
    const stale = await ok("check");
    git(ann, "reset", "--quiet", "--hard", older);
    writeFileSync(join(ann, "edge.md"), page.replace(alpha, "Alpha, forced.\n"));
    git(ann, "commit", "--quiet", "-am", "Ann rewrites history");
    git(ann, "push", "--quiet", "--force", "origin", "HEAD:main");
    const forced = tip();
    const refused = await move(stale, "toTarget");
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, "changed");
    assert.equal(tip(), forced);
    const web = await texts();
    const review = await ok("check");
    assert.deepEqual(kinds(review), { "added.md": "deletedRemote", "edge.md": "combined" });
    const unconfirmed = await move(review, "toProject", undefined, { reviewed_deletions: [] });
    assert.notEqual(unconfirmed.status, 200, "a deletion needs its own confirmation");
    assert.deepEqual(await texts(), web);
    assert.equal(tip(), forced);
    await moves(review, "toTarget", ["edge.md"]);
    page = page.replace(alpha, "Alpha, forced.\n").replace("Omega, again.", "Omega, web.");
    assert.equal(onBranch("edge.md"), page);
    assert.equal(gitText(remote, "log", "-1", "--format=%P", "main"), forced);
    const next = await ok("check");
    assert.deepEqual(kinds(next), { "added.md": "deletedRemote", "edge.md": "import" });
    await moves(next, "toProject");
    assert.equal((await texts()).texts["added.md"], undefined);
    await agreed("edge.md", page);
  });

  await scenario("a connection dropped during a push is a network failure", async () => {
    await ok("disconnect");
    const asked = await send("connect", { url: SSH_ADDRESS });
    assert.equal(asked.body.reason, "ask", JSON.stringify(asked.body));
    await ok("connect", { url: SSH_ADDRESS }, { "X-LibrePaper-Shell-Answer": asked.body.ask });
    assert.deepEqual((await ok("check")).rows, []);
    await editOnWeb("edge.md", "Omega, web.", "Omega, over ssh.");
    page = page.replace("Omega, web.", "Omega, over ssh.");
    const [before, count] = [tip(), commits()];
    const review = await ok("check");
    writeFileSync(sshDrop, "");
    const dropped = await move(review, "toTarget");
    assert.equal(existsSync(sshDrop), false, "the push went through the stand-in");
    assert.equal(dropped.body.reason, "network", JSON.stringify(dropped.body));
    assert.equal(dropped.status, 502);
    assert.equal(tip(), before);
    assert.equal((await ok("status")).pending, false);
    const next = await ok("check");
    assert.deepEqual(kinds(next), { "edge.md": "export" });
    await moves(next, "toTarget");
    assert.equal(commits(), count + 1);
    await agreed("edge.md", page);
    // Back to the address the other scenarios use, already allowed.
    await ok("disconnect");
    await ok("connect", { url: ADDRESS });
    // The first check records what both sides share, so the deletion shows as one.
    assert.deepEqual((await ok("check")).rows, []);
    annPushes("Ann drops the page", {}, ["edge.md"]);
    await moves(await ok("check"), "toProject");
    assert.equal((await texts()).texts["edge.md"], undefined);
    assert.deepEqual((await ok("check")).rows, []);
  });

  await scenario("an open suggestion is never pulled over", async () => {
    const open = async () => {
      let found;
      await onWeb((session) => { found = listChanges(session.doc).length; });
      return found;
    };
    await onWeb((session, id) => {
      const at = session.textOf(id("appendix.md")).toString().indexOf("Appendix");
      trackedSplice(session.doc, id("appendix.md"), at, at + 8, "Annex", { author: "Ada", who: "acct-ada" }, { run: null });
    });
    // A line elsewhere in the file arrives, and the suggestion stays open.
    annPushes("Ann extends the appendix", { "appendix.md": "Appendix.\nMore.\n" });
    await moves(await ok("check"), "toProject");
    assert.equal(await open(), 1);
    // The suggested words themselves are for a person to decide first.
    annPushes("Ann renames the appendix", { "appendix.md": "Supplement.\nMore.\n" });
    const refused = await move(await ok("check"), "toProject");
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.reason, "suggestion");
    assert.equal(refused.body.path, "appendix.md");
    assert.equal(await open(), 1);
  });

  // A normal clone on disk as the target. The system folder chooser cannot run
  // headless, so the test writes what choosing a folder stores: the permission
  // and the record that names the folder (RemoteGrants::file and Target::new).
  // Connecting without an address then connects that repository.
  const clone = join(root, "my papers");
  git(root, "clone", "--quiet", remote, clone);
  assert.equal(gitText(clone, "branch", "--show-current"), "main");
  const hashed = (text) => createHash("sha256").update(text).digest("hex").slice(0, 32);
  const projectAddress = `${site}/docs/${slug}`;
  await ok("disconnect");
  const stateHome = join(home, "state");
  mkdirSync(join(stateHome, "remote-grants"), { recursive: true });
  writeFileSync(join(stateHome, "remote-grants", `${hashed(`${projectAddress}\n${clone}`)}.json`), JSON.stringify({ project: projectAddress, url: clone }), { mode: 0o600 });
  mkdirSync(join(stateHome, "librepaper/local/branches"), { recursive: true });
  writeFileSync(join(stateHome, "librepaper/local/branches", `${hashed(projectAddress)}.json`), JSON.stringify({ project: projectAddress, url: clone, branch: "main", local: true }), { mode: 0o600 });
  const linked = await ok("connect", {});
  assert.deepEqual([linked.connected, linked.local, linked.url, linked.branch], [true, true, clone, "main"]);
  // Start where both sides agree. The suggestion left open above is rejected, and
  // the clone's side is taken where a first connection cannot tell which is newer.
  await onWeb((session) => {
    for (const change of listChanges(session.doc)) reject(session.doc, change.id);
  });
  const first = await ok("check");
  await moves(first, "toProject", first.rows.filter((row) => ["import", "conflict"].includes(row.kind)).map((row) => row.path));
  assert.deepEqual((await ok("check")).rows, []);

  await scenario("a clone on disk takes a push into its files", async () => {
    const before = tip();
    await editOnWeb("paper.md", "Fourth line.", "Fourth line, web one.");
    await moves(await ok("check"), "toTarget", ["paper.md"], { message: "Edit from the web" });
    assert.ok(readFileSync(join(clone, "paper.md"), "utf8").includes("Fourth line, web one."));
    assert.equal(gitText(clone, "status", "--porcelain"), "");
    assert.equal(gitText(clone, "log", "-1", "--format=%s"), "Edit from the web");
    assert.equal(tip(), before, "the bare remote did not move");
  });

  await scenario("commits in the clone reach the project", async () => {
    const text = readFileSync(join(clone, "paper.md"), "utf8");
    writeFileSync(join(clone, "paper.md"), `${text}Clone line.\n`);
    git(clone, "commit", "--quiet", "-am", "Commit in the clone");
    const review = await ok("check");
    assert.equal(kinds(review)["paper.md"], "import");
    await moves(review, "toProject", ["paper.md"]);
    assert.ok((await texts()).texts["paper.md"].includes("Clone line."));
  });

  await scenario("an edit without a commit is named and never overwritten", async () => {
    const text = readFileSync(join(clone, "paper.md"), "utf8");
    writeFileSync(join(clone, "paper.md"), `${text}Uncommitted on disk.\n`);
    await editOnWeb("appendix.md", "More.", "More from the web.");
    const review = await ok("check");
    assert.ok(review.uncommitted.includes("paper.md"), JSON.stringify(review.uncommitted));
    const head = gitText(clone, "rev-parse", "HEAD");
    const refused = await move(review, "toTarget");
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, "dirty");
    assert.ok(refused.body.paths.includes("paper.md"));
    assert.ok(readFileSync(join(clone, "paper.md"), "utf8").includes("Uncommitted on disk."));
    assert.equal(gitText(clone, "rev-parse", "HEAD"), head, "the clone's branch did not move");
    git(clone, "commit", "--quiet", "-am", "Commit the disk edit");
    const next = await ok("check");
    assert.equal(next.uncommitted, undefined);
    await moves(next, "toTarget");
    await moves(await ok("check"), "toProject");
    assert.ok(readFileSync(join(clone, "appendix.md"), "utf8").includes("More from the web."));
    assert.ok(readFileSync(join(clone, "paper.md"), "utf8").includes("Uncommitted on disk."));
    const held = (await texts()).texts;
    assert.ok(held["appendix.md"].includes("More from the web."));
    assert.ok(held["paper.md"].includes("Uncommitted on disk."));
    assert.deepEqual((await ok("check")).rows, []);
  });

  await scenario("a pull cut short is settled while the folder is away", async () => {
    writeFileSync(join(clone, "paper.md"), `${readFileSync(join(clone, "paper.md"), "utf8")}Before the move.\n`);
    git(clone, "commit", "--quiet", "-am", "Before the move");
    const review = await ok("check");
    cut = "next";
    assert.notEqual((await move(review, "toProject")).status, 200);
    assert.equal(cut, "down", "the server got the change");
    cut = "";
    renameSync(clone, `${clone} away`);
    const status = await ok("status");
    assert.deepEqual([status.missing, status.local], [true, true]);
    await ok("retry", { pending_id: status.pending_id });
    assert.equal((await send("check")).body.reason, "missing");
    renameSync(`${clone} away`, clone);
    assert.deepEqual((await ok("check")).rows, []);
    assert.ok((await texts()).texts["paper.md"].includes("Before the move."));
  });

  await scenario("the clone's own remote still works", async () => {
    git(clone, "push", "--quiet", "origin", "HEAD:main");
    assert.equal(tip(), gitText(clone, "rev-parse", "HEAD"));
    git(clone, "fsck", "--strict");
  });

  await scenario("the repository is an ordinary one", async () => {
    git(remote, "fsck", "--strict");
    assert.equal(readFileSync(join(remote, "HEAD"), "utf8").trim(), "ref: refs/heads/main");
    assert.equal(gitText(remote, "for-each-ref", "--format=%(refname)"), "refs/heads/main");
    assert.equal(gitText(remote, "rev-list", "--min-parents=2", "--count", "main"), "0", "no merge commits");
    console.log(gitText(remote, "log", "--format=branch-sync:   %an: %s", "main"));
  });
} finally {
  for (const hook of ["pre-receive", "post-receive"]) release(hook);
  strays.filter(alive).forEach(kill);
  await run(["local", "stop"]).catch(() => {});
  proxy.closeAllConnections();
  proxy.close();
  await deployment.stop();
  await rm(root, { recursive: true, force: true });
}
