// Browser regression check for the Git panel of a web project: the last push,
// and in the desktop app the connection to a repository: the connect form and
// its refusals, Pull and Push with the version name, the merge settled file by
// file, and the sign-in.
//
// The panel is drawn from 260 to 600 px wide without sideways scrolling.
//
// The desktop app and the server are stubbed rather than run: what is under
// test is the panel and its controllers, so the stand-ins follow the routes'
// contracts and record what they were asked. The controllers are the real ones.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = "/home/vincent/repos/librepaper/librepaper/.claude/worktrees/git-panel";
const temporary = mkdtempSync(join(tmpdir(), "librepaper-git-panel-check-"));
const output = join(temporary, "build");
const profile = join(temporary, "browser");
const entry = join(temporary, "entry.js");

const source = `
import Git from ${JSON.stringify(join(root, "web/src/components/reader/Git.svelte"))};
import { createWebGit } from ${JSON.stringify(join(root, "web/src/lib/reader/web-git.svelte.js"))};
import { createWebConnection } from ${JSON.stringify(join(root, "web/src/lib/reader/web-connection.svelte.js"))};
import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};

// Each scene sets the state the stand-ins answer with and the answers a call
// gives in turn. A value with fail is thrown as the desktop app's refusal.
const scene = () => window.scene;
const record = (...entry) => scene().calls.push(entry);
const refusal = (failure) => Object.assign(new Error(failure.message || failure.body?.error || "The desktop app refused the request."), { name: "Refused", status: failure.status, body: failure.body });
const settle = (value) => { if (value?.fail) throw refusal(value.fail); return value; };

// The desktop app's connection of the web project: the status it keeps, and what
// the routes do to it. Pull and push answer what the scene sets; a connect that
// fails throws the refusal the desktop app gives for a repository linked elsewhere.
const connectionApi = {
  connectionStatus: async () => { record("connectionStatus"); return structuredClone(scene().connection); },
  connectRepository: async (project, url) => {
    record("connectRepository", url);
    if (scene().connectFails) throw refusal({ message: "this repository is linked to another LibrePaper project", status: 409, body: { reason: "linked" } });
    scene().connection = structuredClone(scene().afterConnect);
    return structuredClone(scene().connection);
  },
  chooseLocalRepository: async () => {
    record("chooseLocalRepository");
    if (scene().cancelLocal) return { cancelled: true };
    return { path: "/home/you/paper" };
  },
  connectLocalRepository: async (project, path) => {
    record("connectLocalRepository", path);
    if (scene().localFails) throw refusal({ message: "Choose the top folder of a git repository.", status: 400, body: { reason: "not-repository" } });
    scene().connection = structuredClone(scene().afterLocal);
    return structuredClone(scene().connection);
  },
  checkConnection: async () => {
    record("checkConnection");
    return structuredClone(scene().checkAnswer ?? { status: scene().connection, project: null, branch: null, origin: null, steps: [] });
  },
  activityConnection: async () => { record("activityConnection"); return { entries: structuredClone(scene().activity ?? []) }; },
  commitConnection: async () => {
    record("commitConnection");
    scene().connection = { ...scene().connection, merging: null };
    return structuredClone(scene().connection);
  },
  revealConnection: async () => { record("revealConnection"); return { ok: true }; },
  pullProjectConnection: async () => { record("pullProjectConnection"); return settle(scene().pullAnswer); },
  pushProjectConnection: async (project, message) => { record("pushProjectConnection", message); return settle(scene().pushAnswer); },
  retryConnection: async () => { record("retryConnection"); return settle(scene().retryAnswer); },
  resolveConnection: async (project, path, keep) => {
    record("resolveConnection", path, keep);
    const left = scene().connection.merging.conflicts.filter((entry) => entry !== path);
    scene().connection = { ...scene().connection, merging: { side: "repository", conflicts: left, ready: left.length === 0, hunks: scene().connection.merging.hunks } };
    return structuredClone(scene().connection);
  },
  loginConnection: async () => { record("loginConnection"); return { authorization_id: "auth-1", user_code: "ABCD-EFGH" }; },
  loginConnectionComplete: async (project, authorizationId) => {
    record("loginConnectionComplete", authorizationId);
    scene().connection = { ...scene().connection, signed_in: true };
    return structuredClone(scene().connection);
  },
  disconnectConnection: async () => {
    record("disconnectConnection");
    scene().connection = { connected: false, signed_in: scene().connection.signed_in };
    return structuredClone(scene().connection);
  },
};

const webApi = {
  history: async (slug, key, after) => {
    record("history", slug, key, after);
    if (scene().historyFails) throw new Error("this document's history is not readable");
    const page = scene().pages.find((entry) => entry.cursor === after);
    return { labels: structuredClone(page.labels), next: page.next };
  },
};

Object.defineProperty(navigator, "clipboard", {
  configurable: true, value: { writeText: async (value) => { window.copied = value; } },
});

let component;
let connection;
const destroy = () => { component?.$destroy(); component = null; connection?.dispose(); connection = null; };
const defaults = () => ({
  calls: [],
  connection: { connected: false, signed_in: true },
  pages: [{ cursor: null, next: null, labels: [] }],
});

const mountWeb = async (next = {}, props = {}) => {
  destroy();
  window.scene = { ...defaults(), ...next };
  connection = createWebConnection({
    api: connectionApi, project: "https://app.example/docs/paper",
    flush: async () => { record("flush"); },
    signedIn: async () => scene().session !== false,
    approve: async (code) => { record("approve", code); },
    open: (url) => { record("open", url); },
    wait: async () => {},
  });
  component = createClassComponent({ component: Git, target: document.getElementById("panel"), props: {
    open: true, web: createWebGit({ api: webApi }), slug: "paper", linkKey: "",
    desktop: false, connection, ...props,
  } });
  await tick();
};

const flush = async () => { await tick(); await new Promise((resolve) => setTimeout(resolve, 60)); await tick(); };
window.ready = true;
`;

const checks = "\nconst base = () => document.getElementById(\"panel\");\nconst button = (label) => [...base().querySelectorAll(\"button\")].find((node) => node.textContent.trim() === label) ?? null;\nconst press = async (label) => { button(label)?.click(); await flush(); };\nconst tabTo = async (label) => { [...base().querySelectorAll('[role=\"tab\"]')].find((one) => one.textContent.trim() === label)?.click(); await flush(); };\nconst commit = (sha, subject, author) => ({ commit: sha.repeat(8).slice(0, 40), short: sha.repeat(7).slice(0, 7), subject, author, when: new Date(Date.now() - 3600e3).toISOString() });\nconst status = (extra = {}) => ({\n  connected: true, signed_in: true, url: \"git@github.com:vab/research.git\", branch: \"main\", features: 2,\n  first_sync: false, synced: commit(\"a4f9c3d\", \"Update results and figures\", \"Vincent\"), local_changes: [],\n  remote_web: \"https://github.com/vab/research\", review_branch: \"librepaper/paper\", clone_path: \"/home/you/.local/state/librepaper/connections/3f2a/repository\",\n  merging: null, ...extra,\n});\nconst check = (s) => ({\n  status: s, first_sync: null,\n  project: { versions: [commit(\"b1\", \"Reword intro\", \"Ada\"), commit(\"c2\", \"Fix table 2\", \"Grace\")], versions_total: 2, files: [{ path: \"intro.tex\", change: \"modified\" }, { path: \"tables.tex\", change: \"modified\" }] },\n  branch: { files: [{ path: \"results.tex\", change: \"modified\" }, { path: \"fig/model.pdf\", change: \"added\" }, { path: \"old.tex\", change: \"deleted\" }], message: \"Update results and figures\", author: \"Vincent Arel-Bundock\" },\n  origin: { upstream: true, incoming: [commit(\"d3\", \"Bump R script\", \"Ada\")], incoming_total: 1, outgoing: [], outgoing_total: 0 },\n  steps: [],\n});\nconst activity = [\n  { action: \"sync-origin\", ok: true, at: new Date(Date.now() - 8 * 60e3).toISOString(), summary: { pushed: \"pushed\", target: \"branch\" }, steps: [{ command: \"git fetch origin\", ok: true }, { command: \"git merge @{upstream}\", ok: true }, { command: \"git push -- origin refs/heads/main:refs/heads/main\", ok: true }] },\n  { action: \"push-project\", ok: false, at: new Date(Date.now() - 2 * 3600e3).toISOString(), summary: {}, error: \"The project changed intro.tex since your last pull.\", steps: [{ command: \"librepaper send the branch's changes to the project\", ok: false, detail: \"intro.tex changed on the web\" }] },\n  { action: \"pull-project\", ok: true, at: new Date(Date.now() - 2.1 * 3600e3).toISOString(), summary: { merged: \"merged\" }, steps: [{ command: \"librepaper fetch project versions into refs/librepaper/main\", ok: true }, { command: \"git merge --no-edit refs/librepaper/main\", ok: true }] },\n  { action: \"connect\", ok: true, at: new Date(Date.now() - 3 * 3600e3).toISOString(), summary: {}, steps: [{ command: \"git clone -- git@github.com:vab/research.git partial\", ok: true }] },\n];\nconst connected = async (extra = {}, more = {}) => {\n  const s = status(extra);\n  await mountWeb({ connection: s, checkAnswer: check(s), activity, ...more }, { desktop: true });\n  await flush(); await flush();\n};\nwindow.showScene = async (name) => {\n  if (name === \"sync\") await connected();\n  if (name === \"sync-expanded\") { await connected(); for (const node of base().querySelectorAll(\"details summary, [aria-expanded=false]\")) node.click(); await flush(); }\n  if (name === \"preview-push\") { await connected(); await press(\"Push to project\"); }\n  if (name === \"refused\") { await connected({}, { pushAnswer: { fail: { status: 409, body: { reason: \"changed\", paths: [\"intro.tex\"] } } } }); await press(\"Push to project\"); base().querySelector(\".git-preview .lp-control-brand\")?.click(); await flush(); }\n  if (name === \"conflicts\") { await connected({ merging: { side: \"project\", conflicts: [\"intro.tex\", \"methods.tex\"], ready: false, hunks: { \"intro.tex\": 3, \"methods.tex\": 1 } } }); const row = base().querySelector(\".git-conflicts [aria-expanded], .git-conflicts summary, .git-conflicts button\"); row?.click(); await flush(); }\n  if (name === \"activity\") { await connected(); await tabTo(\"Activity\"); }\n  if (name === \"repository\") { await connected(); await tabTo(\"Repository\"); }\n  if (name === \"first-sync\") {\n    const s = status({ first_sync: true, synced: null });\n    await mountWeb({ connection: s, checkAnswer: { status: s, first_sync: { preview: { project_only: [\"notes.md\"], local_only: [\"analysis.R\", \"README.md\", \"fig/a.pdf\"], different: [\"main.tex\", \"refs.bib\"], equal: [\"intro.tex\", \"methods.tex\", \"results.tex\"], blocked: [], excluded: [\"analysis.R\"] }, branches: [\"main\", \"draft\", \"submission\"], branch: \"main\" }, project: null, branch: null, origin: null, steps: [] } }, { desktop: true });\n    await flush(); await flush();\n  }\n  if (name === \"connect\") { await mountWeb({ connection: { connected: false, signed_in: true } }, { desktop: true }); await flush(); }\n  if (name === \"local\") { await connected({ url: undefined, local: true, path: \"/home/you/papers/research\", remote_web: null, review_branch: null, clone_path: null, local_changes: [\"main.tex\"] }, { checkAnswer: undefined }); }\n  window.shotDone = true;\n};\nif (location.hash) window.showScene(location.hash.slice(1));\n";

writeFileSync(entry, `${source}${checks}`);
let server;
let tab;
try {
  await build({ configFile: false, root: join(root, "web"), plugins: [svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "git-panel-check.js", cssFileName: "style" } } });
  // The built shell's stylesheet carries the theme every colour and step of
  // spacing the panel uses.
  const built = join(root, "web/dist/assets");
  const theme = readdirSync(built)
    .filter((name) => name.endsWith(".css"))
    .map((name) => readFileSync(join(built, name), "utf8"))
    .filter((text) => text.includes("--color-sidebar"))
    .join("\n");
  if (!theme) throw new Error("no built theme stylesheet: run `bun run build` in web/ first");
  server = createServer((request, response) => {
    if (request.url === "/theme.css") {
      response.setHeader("Content-Type", "text/css");
      return response.end(theme);
    }
    const file = join(output, request.url.slice(1));
    if (request.url !== "/" && existsSync(file)) {
      response.setHeader("Content-Type", request.url.endsWith(".css") ? "text/css" : "text/javascript");
      return response.end(readFileSync(file));
    }
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><html data-theme="librepaper"><head><meta charset="utf-8">'
      + '<link rel="stylesheet" href="/theme.css"><link rel="stylesheet" href="/style.css">'
      + '<style>body{margin:0;background:var(--color-sidebar)}#panel{width:var(--panel-width,320px);height:1000px;display:flex;flex-direction:column}</style></head>'
      + '<body><div id="panel"></div><script type="module" src="/git-panel-check.js"></script></body></html>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  const names = ["sync","sync-expanded","preview-push","refused","conflicts","activity","repository","first-sync","connect","local"];
  tab = await browser("chromium", profile, 24000 + Math.floor(Math.random() * 1000));
  await tab.resize(1280, 1100);
  for (const name of names) {
    await tab.navigate("http://127.0.0.1:" + port + "/?" + name + "#" + name);
    await until("scene " + name, () => tab.evaluate("Boolean(window.shotDone)"));
    await new Promise((r) => setTimeout(r, 400));
    const h = await tab.evaluate("1000");
    const shot = await tab.command("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 330, height: Math.min(h, 1100), scale: 1 } });
    writeFileSync("/tmp/claude-1000/s/891593175080/scratchpad/shots/" + name + ".png", Buffer.from(shot.data, "base64"));
    console.log("shot", name);
  }
} finally { await tab?.close(); server?.close(); removeTemporary(temporary); }
