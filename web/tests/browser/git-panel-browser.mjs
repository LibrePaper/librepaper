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
import { assertFreshDist } from "../helpers/fresh-dist.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));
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
    if (scene().connectLinked) throw refusal({ message: "this repository is linked to another LibrePaper project", status: 409, body: { reason: "linked", linked_to: "https://app.example/docs/other" } });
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
  checkConnection: async (project, branch) => {
    record("checkConnection", branch);
    const answer = structuredClone(scene().checkAnswer ?? { status: scene().connection, project: { files: [] }, branch: { files: [] }, origin: null, steps: [] });
    return { review_token: "review-" + (branch || answer.status?.branch || "main"), ...answer };
  },
  readConnectionIgnore: async (project) => {
    record("readConnectionIgnore", project);
    return { text: "build/", revision: "one" };
  },
  saveConnectionIgnore: async (project, text, revision) => {
    record("saveConnectionIgnore", project, text, revision);
    return { text, revision: "two" };
  },
  activityConnection: async () => { record("activityConnection"); return { entries: structuredClone(scene().activity ?? []) }; },
  commitConnection: async (_project, reviewToken) => {
    record("commitConnection", reviewToken);
    scene().connection = { ...scene().connection, merging: null };
    return structuredClone(scene().connection);
  },
  revealConnection: async () => { record("revealConnection"); return { ok: true }; },
  // Push to repository sends the project's versions to the repository; Pull from repository brings the repository's changes into the project as one version.
  toRepositoryConnection: async (project, target, reviewToken, deletions) => { record("toRepositoryConnection", target, reviewToken, deletions); return settle(scene().pullAnswer); },
  toProjectConnection: async (project, message, reviewToken, deletions) => { record("toProjectConnection", message, reviewToken, deletions); return settle(scene().pushAnswer); },
  // The first sync records its keep choice and branch. A success ends the first sync: the status says so and the check
  // no longer carries a comparison, so the panel does not come back to the first sync.
  firstSyncConnection: async (project, keep, branch) => {
    record("firstSyncConnection", keep, branch);
    if (scene().firstSyncFails) throw refusal({ message: "the first sync could not reach the repository", status: 500, body: {} });
    scene().connection = { ...scene().connection, first_sync: false };
    scene().checkAnswer = null;
    return { status: structuredClone(scene().connection), steps: [], pushed: { files: 0 } };
  },
  readFileConnection: async (project, path, side, reviewToken) => { record("readFileConnection", path, side, reviewToken); return { old: "before", new: "after" }; },
  switchBranchConnection: async (project, branch) => { record("switchBranchConnection", branch); scene().connection = { ...scene().connection, branch }; return { status: structuredClone(scene().connection) }; },
  panelSupported: () => scene().panelSupported !== false,
  retryConnection: async () => { record("retryConnection"); return settle(scene().retryAnswer); },
  resolveConnection: async (project, path, keep, revision) => {
    record("resolveConnection", path, keep, revision);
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

const checks = `
const check = (condition, message) => { if (!condition) throw new Error(message); };
const squash = (node) => node.innerText.replace(/\\s+/g, " ").trim();
const base = () => document.getElementById("panel");
const text = (where = base()) => squash(where);
const panel = () => document.querySelector(".git-panel");
const button = (label, where = base()) => [...where.querySelectorAll("button")].find((node) => node.textContent.trim() === label || (["Pull","Push"].includes(label) && node.textContent.trim().startsWith(label + " ") && /^[0-9]/.test(node.textContent.trim().slice(5))) || node.getAttribute("aria-label") === label) ?? null;
const press = async (label, where = base()) => { const node = button(label, where); check(node, "missing button " + label + ": " + text(where)); node.click(); await flush(); };
const type = async (node, value) => { check(node, "missing field"); node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); await flush(); };
const field = (label, where = base()) => [...where.querySelectorAll("label")].find((node) => node.textContent.trim().startsWith(label))?.control ?? null;
// The repository footer's text actions are links (Open on the host, Git documentation) or buttons.
const anchor = (label, where = base()) => [...where.querySelectorAll("a")].find((node) => node.textContent.trim() === label) ?? null;
// The strip's tabs are Sync, History and Ignore; a tab's trigger id is git-tab-<name>.
const openTab = async (name) => { const node = document.getElementById("git-tab-" + name); check(node, "missing the " + name + " tab: " + text()); node.click(); await flush(); };
const tabLabels = () => [...panel().querySelectorAll('[role="tab"]')].map((node) => node.textContent.trim()).join("|");
const calls = (name) => window.scene.calls.filter((call) => call[0] === name);
const overflows = () => panel().scrollWidth > panel().clientWidth + 1;
const widths = async (what) => {
  for (const width of [260, 320, 400, 600]) {
    document.documentElement.style.setProperty("--panel-width", width + "px");
    await flush();
    check(!overflows(), "no sideways scrolling " + what + " at " + width + "px");
  }
  document.documentElement.style.removeProperty("--panel-width");
};

window.gitPanelCheck = async () => {
  const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const push = (by, label, at) => ({ sha: "p1", seq: 7, at, by, label, why: "push" });
  const headings = () => [...panel().querySelectorAll("#git-pane-sync h3")].map((node) => node.textContent.trim()).join("|");
  const waiting = { check: { project: { versions: [{ commit: "c1c1c1c1", short: "c1c1c1c", subject: "Reword intro", author: "Bob", when: minutesAgo(5) }], versions_total: 1, files: [{ path: "intro.tex", change: "modified" }] },
                    branch: { files: [{ path: "main.tex", change: "modified" }], message: "Update main", author: "Ann" }, origin: null, steps: [] } };
  const alert = () => panel().querySelector('[role="alert"]')?.textContent.trim() ?? "";

  // In the browser the panel shows the last push and says where to connect a repository. It shows no commands.
  await mountWeb({ pages: [{ cursor: null, next: null, labels: [
    { sha: "s2", seq: 9, at: minutesAgo(5), by: "Bob", label: "Saved", why: "cli" },
    push("Alice", "Reword the greeting", minutesAgo(20)),
  ] }] });
  await flush();
  check(panel().getAttribute("aria-label") === "Sync", "the web panel is called Sync");
  check(headings() === "Last activity", "the browser shows the last activity: " + headings());
  check(text().includes("Reword the greeting") && text().includes("Alice · 20 min ago"), "it names the last push and who sent it: " + text());
  check(calls("history").length === 1 && calls("history")[0][1] === "paper", "from the history");
  check(text().includes("To send and get changes with git, open this project in the LibrePaper desktop app.") && text().includes("Git documentation") && !text().includes("GitHub Action"), "the browser says where to connect, with a quiet docs link: " + text());
  check(!panel().querySelector("pre") && !button("Connect"), "the browser shows no commands and no connect form");
  check([...panel().querySelectorAll("a")].some((node) => node.textContent.trim() === "Open in the desktop app" && node.href.startsWith("librepaper://open")), "the browser offers to open the project in the desktop app");
  check(tabLabels() === "Sync|History|Ignore", "the browser shows the shared tabs");
  const docs = [...panel().querySelectorAll("a")].find((node) => node.getAttribute("href") === "https://librepaper.org/git.html");
  check(docs && docs.textContent.trim() === "Git documentation" && docs.target === "_blank" && docs.rel.includes("noopener"), "the footer links the Git documentation");
  check(!text().includes("GitHub Action") && !text().includes("Read the Git docs") && !button("Disconnect"), "the browser footer has no long sentence and no Disconnect: " + text());
  await widths("in a web project");

  // No push yet: no line about pushes is shown, loading or none. A history that cannot be read is said.
  await mountWeb();
  await flush();
  check(!text().includes("No changes sent from a repository yet.") && !text().includes("Checking for changes sent"), "a project nobody pushed to shows no push line: " + text());
  await mountWeb({ historyFails: true });
  await flush();
  check(text().includes("The last change sent from a repository could not be read."), "a history that cannot be read is said: " + text());

  // In the desktop app and not connected, the panel connects the project: the address is checked and trimmed.
  const connectedStatus = { connected: true, features: 3, signed_in: true, url: "https://github.com/you/paper.git", branch: "main", merging: null };
  await mountWeb({ connection: { connected: false, signed_in: true }, afterConnect: connectedStatus }, { desktop: true });
  await flush();
  check(headings() === "Connect a repository" && tabLabels() === "Sync|History|Ignore", "the desktop app shows the shared tabs before connection: " + headings());
  check(text().includes("Connect a repository"), "and says what it does: " + text());
  check(text().includes("Git documentation") && !button("Disconnect") && !text().includes("Read the Git docs"), "the disconnected footer has the docs link and no Disconnect: " + text());
  check(!button("Browse…")?.disabled && button("Connect")?.disabled, "Connect is disabled while the field is empty");
  check(field("Repository")?.placeholder === "URL or local path", "an address field with an example");
  check(button("Browse…") && !text().includes("never asks for your password") && !text().includes("existing credentials"), "a Browse button and no sign-in note: " + text());
  await widths("with the connect form");

  await type(field("Repository"), "https://user:secret@github.com/you/paper.git");
  await press("Connect");
  check(alert().includes("That address contains a password") && calls("connectRepository").length === 0, "an address with a password is refused here, and not sent: " + alert());

  await type(field("Repository"), "repo");
  await press("Connect");
  check(alert().length > 0 && calls("connectRepository").length === 0 && calls("connectLocalRepository").length === 0, "an unrecognized input shows its error and calls nothing: " + alert());

  await type(field("Repository"), "   https://github.com/you/paper.git  ");
  check(!alert() && !button("Connect").disabled, "editing the field clears the error, and Connect is enabled");
  await press("Connect");
  check(calls("connectRepository").length === 1 && calls("connectRepository")[0][1] === "https://github.com/you/paper.git", "the trimmed address is connected: " + JSON.stringify(calls("connectRepository")));
  check(tabLabels() === "Sync|History|Ignore" && document.getElementById("git-tab-sync").getAttribute("aria-selected") === "true", "a connected project shows the Sync, History and Ignore tabs, with Sync selected: " + tabLabels());
  check(!text().includes("Connected") && panel().querySelector(".git-name")?.textContent === "you/paper", "a healthy repository says nothing about its status, and is shown by its name: " + text());
  check(!panel().querySelector(".git-repo-full") && text().includes("main") && panel().querySelector(".git-branch").getAttribute("data-tip"), "the repository footer shows no address, and the branch rule is in the branch's tooltip: " + text());
  const linkedName = panel().querySelector("a.git-name") !== null;
  check((anchor("Open on the host") !== null) === linkedName && button("Disconnect repository…") && !panel().querySelector(".git-repo button:not(.git-action):not(.git-branch-button)"), "the repository footer offers Disconnect repository with no copy button, and Open on the host only when the name links there: " + text());

  await openTab("ignore");
  const editor = panel().querySelector("#sync-ignore-editor");
  check(editor?.value === "build/", "Ignore loads the repository rules: " + text());
  check(panel().querySelector('#git-pane-ignore a[href="https://librepaper.org/ignore.html"]'), "Ignore links to syntax and examples");
  await type(editor, "draft/");
  await press("Revert");
  check(editor.value === "build/" && button("Save").disabled && !calls("saveConnectionIgnore").length, "Revert restores the loaded rules without writing");
  await type(editor, "build/\\nnotes.md");
  await press("Save");
  const savedRules = calls("saveConnectionIgnore");
  check(savedRules.length === 1 && savedRules[0][2] === editor.value && savedRules[0][3] === "one", "Save uses the reviewed revision and draft");
  await widths("editing ignore rules");

  await type(editor, "unsaved/");
  await mountWeb({ connection: { ...connectedStatus, branch: "draft" } }, { desktop: true });
  await flush();
  await openTab("ignore");
  check(panel().querySelector("#sync-ignore-editor")?.value === "build/", "another branch has its own rules");
  await mountWeb({ connection: connectedStatus }, { desktop: true });
  await flush();
  await openTab("ignore");
  check(panel().querySelector("#sync-ignore-editor")?.value === "unsaved/", "a rule draft survives remounting its branch");
  await press("Revert");

  // A connect the desktop app refuses says why, and the form stays.
  await mountWeb({ connection: { connected: false, signed_in: true }, connectFails: true }, { desktop: true });
  await flush();
  await type(field("Repository"), "https://github.com/you/paper.git");
  await press("Connect");
  check(alert() === "this repository is linked to another LibrePaper project" && button("Connect") && !button("Connecting…"), "a refused connect shows its message: " + alert());
  await widths("with a refusal shown");

  // A repository linked to another project: Unlink and connect here takes the
  // place of Connect, beside Cancel; Cancel or a new address brings Connect back.
  await mountWeb({ connection: { connected: false, signed_in: true }, connectLinked: true }, { desktop: true });
  await type(field("Repository"), "https://github.com/you/paper.git");
  await press("Connect");
  check(button("Unlink and connect here") && button("Cancel") && !button("Connect") && text().includes("https://app.example/docs/other"), "a linked repository offers Unlink and connect here and Cancel, not Connect: " + text());
  await press("Cancel");
  check(button("Connect") && !button("Unlink and connect here"), "Cancel brings Connect back: " + text());
  await press("Connect");
  check(button("Unlink and connect here") && !button("Connect"), "connecting again shows the choice again: " + text());
  await type(field("Repository"), "https://github.com/you/other.git");
  check(button("Connect") && !button("Unlink and connect here"), "a new address brings Connect back: " + text());

  // Browse: a cancelled chooser changes nothing; a chosen folder fills the field, and Connect connects it.
  const localStatus = { connected: true, features: 3, local: true, signed_in: true, path: "/home/you/paper", branch: "main", merging: null };
  await mountWeb({ connection: { connected: false, signed_in: true }, afterLocal: localStatus, cancelLocal: true }, { desktop: true });
  await flush();
  await press("Browse…");
  check(calls("chooseLocalRepository").length === 1 && field("Repository").value === "" && !alert() && calls("connectLocalRepository").length === 0, "a cancelled chooser changes nothing: " + text());
  await widths("with the local choice");

  await mountWeb({ connection: { connected: false, signed_in: true }, localFails: true }, { desktop: true });
  await flush();
  await press("Browse…");
  check(field("Repository").value === "/home/you/paper", "a chosen folder shows its path in the field");
  await press("Connect");
  check(calls("connectLocalRepository").length === 1 && calls("connectLocalRepository")[0][1] === "/home/you/paper", "Connect connects the chosen folder by its path: " + JSON.stringify(calls("connectLocalRepository")));
  check(alert() === "Choose the top folder of a git repository." && button("Connect"), "a refused folder shows its message: " + alert());

  await mountWeb({ connection: { connected: false, signed_in: true }, afterLocal: localStatus }, { desktop: true });
  await flush();
  await press("Browse…");
  check(field("Repository").value === "/home/you/paper", "the chosen path is in the field before connecting");
  await press("Connect");
  // Connecting reads the comparison at once: a folder with nothing to move is up to date.
  check(calls("checkConnection").length >= 1 && text().includes("Up to date") && !text().includes("Sync with origin") && field("Repository") === null, "a connected folder reads its comparison at once and shows no origin: " + text());
  check(!panel().querySelector(".git-repo-full") && panel().querySelector(".git-name")?.textContent === "paper" && panel().querySelector(".git-branch")?.getAttribute("data-tip") === "This branch must stay checked out.", "the identity line shows the name and the branch rule, and the footer shows no folder path: " + text());
  check(!panel().querySelector(".git-repo button:not(.git-action):not(.git-branch-button)") && !anchor("Open on the host") && button("Disconnect repository…"), "a local folder's footer has no copy button and offers Disconnect repository, with no host: " + text());
  await widths("with a local repository");

  // A folder that is gone shows its card with Disconnect, and the footer's Disconnect repository.
  await mountWeb({ connection: { connected: true, features: 3, local: true, signed_in: true, path: "/home/me/paper", missing: true } }, { desktop: true });
  await flush();
  check(text().includes("The repository folder is gone.") && !button("Push") && !button("Pull") && button("Disconnect") && button("Disconnect repository…"), "a missing folder offers Disconnect in its card and in the footer, and no transfers: " + text());
  await widths("with a missing folder");

  // A merge in a local repository gets the same conflict tools as a remote one.
  await mountWeb({ connection: { ...localStatus, merging: { side: "repository", conflicts: ["intro.tex", "chapters/outline.tex"] } } }, { desktop: true });
  await flush();
  check(text().includes("intro.tex") && text().includes("chapters/outline.tex"), "a local merge lists the files: " + text());
  check(button("Commit merge") && button("Commit merge").disabled && button("Abort merge") && base().querySelector("button[aria-label='Reveal folder']"), "a local merge offers Commit merge (waiting for the files), Abort merge, and the folder icon: " + text());
  await widths("with a local merge");

  // A remote error keeps the failure visible and does not enable either transfer.
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus,
    checkAnswer: { ...waiting.check, status: connectedStatus, origin: { error: { error: "The origin could not be reached." } } } }, { desktop: true });
  await flush();
  check(text().includes("The origin could not be reached.") && !text().includes("Up to date")
    && button("Pull")?.disabled && button("Push")?.disabled,
  "an origin check failure stays visible and disables both transfers: " + text());

  // Connected and signed in: getting changes imports what came in, and sending changes sends the project's changes.
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check }, activity: [{ action: "pull-project", ok: true, at: minutesAgo(3), summary: { merged: "merged" }, steps: [{ command: "git fetch origin", ok: true }] }],
    pullAnswer: { status: connectedStatus, merged: "up-to-date", steps: [] }, pushAnswer: { status: connectedStatus, pushed: { files: 1 }, steps: [] } }, { desktop: true });
  await flush();
  check(tabLabels() === "Sync|History|Ignore", "a connected project has the Sync, History and Ignore tabs: " + tabLabels());
  check(button("Push").getAttribute("data-tip") === "From this project into you/paper (main)" && button("Pull").getAttribute("data-tip") === "From you/paper (main) into this project", "and each action names where the changes go: " + button("Push").getAttribute("data-tip") + " / " + button("Pull").getAttribute("data-tip"));
  await widths("with a connected repository");

  await press("Push");
  check(calls("toRepositoryConnection").length === 1 && !base().querySelector(".git-summary"), "Push sends at once, and a success leaves no summary line in the Sync tab: " + text());

  // The Sync tab says when the project last synced, from the newest entry that synced.
  check(calls("activityConnection").length >= 1 && base().querySelector("#git-pane-sync .git-synced")?.textContent.includes("Last synced"), "the Sync tab says when the project last synced: " + text());

  // The History tab lists the transfers by day, each with a direction icon, and opens to its commands under Technical details.
  await openTab("history");
  check(text().includes("Pushed to repository") && !button("Show all") && !button("Expand all"), "History lists the transfers, with no Show all and no Expand all: " + text());
  check(panel().querySelectorAll("#git-pane-history .git-day").length >= 1 && panel().querySelectorAll("#git-pane-history .git-direction").length >= 1, "History groups rows by day and marks each with a direction icon: " + text());
  base().querySelector("#git-pane-history .git-entry summary").click(); await flush();
  base().querySelector("#git-pane-history .git-tech summary").click(); await flush();
  check(text().includes("git fetch origin"), "a transfer opens to its commands under Technical details: " + text());
  await widths("with the history");

  // An interrupted send stops the transfer. The panel offers one retry that runs the send alone.
  const interrupted = "an earlier push was interrupted before its outcome was known; run \`librepaper push\` to settle it first";
  await mountWeb({
    connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check },
    pullAnswer: { fail: { status: 409, body: { reason: "pending", pending_id: "send-1", error: interrupted } } },
    retryAnswer: { status: connectedStatus, pushed: { files: 1 } },
    pushAnswer: { status: connectedStatus, pushed: { files: 1 }, steps: [] },
  }, { desktop: true });
  await flush();
  await press("Push");
  check(text().includes(interrupted) && button("Retry interrupted transfer"), "an interrupted send offers a retry: " + text());
  check(base().querySelector(".git-callout")?.contains(button("Retry interrupted transfer")), "the interrupted transfer is a card with its Retry button: " + text());
  await press("Retry interrupted transfer");
  check(calls("retryConnection").length === 1 && calls("toRepositoryConnection").length === 1, "the retry runs the send alone: " + JSON.stringify(window.scene.calls));
  check(!button("Retry interrupted transfer") && !base().querySelector(".git-summary"), "and the retry leaves no interrupted card and no summary line: " + text());
  await press("Version name");
  check(base().querySelector(".sync-pull input").value === "Update main", "the version name starts as the commit summary");
  await press("Pull");
  check(calls("flush").length === 2 && calls("toProjectConnection").length === 1 && calls("toProjectConnection")[0][1] === "Update main" && !base().querySelector(".git-summary"), "each transfer settles the editor first; the pull then sends the version name, and leaves no summary line: " + text());

  // Disconnect is in the repository footer and asks first in a dialog; Cancel keeps the connection, and only its confirm disconnects.
  // Skeleton keeps a closed dialog in the page, hidden; only an open one counts.
  const dialog = () => document.querySelector('[role="dialog"]:not([hidden])');
  await press("Disconnect repository…");
  check(dialog() && dialog().textContent.includes("Disconnect Git repository?") && calls("disconnectConnection").length === 0, "Disconnect asks in a dialog first: " + (dialog()?.textContent ?? ""));
  await press("Cancel", dialog());
  check(!dialog() && calls("disconnectConnection").length === 0 && panel().querySelector(".git-name"), "Cancel keeps the connection");
  await press("Disconnect repository…");
  await press("Disconnect", dialog());
  check(calls("disconnectConnection").length === 1 && field("Repository") !== null, "the confirm disconnects and shows the connect form: " + text());

  // A deletion confirmation belongs to the result that listed those paths.
  const deleteCheck = { status: connectedStatus, ...waiting.check, branch: {
    files: [{ path: "old.tex", change: "deleted" }], message: "Remove old chapter",
  } };
  const sceneWithDelete = {
    connection: connectedStatus, checkAnswer: deleteCheck,
    pushAnswer: { status: connectedStatus, pushed: { files: 1 }, steps: [] },
  };
  let quietCheck;
  let fileReview;
  const scheduleInterval = window.setInterval;
  window.setInterval = (callback, delay, ...args) => {
    if (delay === 30_000) quietCheck = callback;
    return scheduleInterval.call(window, callback, delay, ...args);
  };
  try {
    await mountWeb(sceneWithDelete, { desktop: true, onfile: (file) => {
      fileReview = file;
      component.$set({ fileReviewOpen: true });
    } });
    await flush();
  } finally {
    window.setInterval = scheduleInterval;
  }
  check(typeof quietCheck === "function", "the Git panel schedules a background check");
  // Each step of the half-minute timer runs as if the last check were six minutes older than the one before.
  let later = 0;
  const step = async () => {
    later += 6 * 60_000;
    const realNow = Date.now;
    Date.now = () => realNow() + later;
    try { quietCheck(); } finally { Date.now = realNow; }
    await flush();
  };
  await press("Show the changes to old.tex");
  const beforeReview = calls("checkConnection").length;
  await step();
  check(fileReview?.valid() && calls("checkConnection").length === beforeReview, "the timer waits while the file diff is open");
  component.$set({ fileReviewOpen: false });
  await flush();
  await step();
  check(calls("checkConnection").length === beforeReview + 1, "the timer checks again after the diff closes");

  await press("Pull");
  check(dialog()?.textContent.includes("old.tex") && calls("toProjectConnection").length === 0, "the exact deletion is listed before applying it");
  const beforeConfirmation = calls("checkConnection").length;
  await step();
  check(dialog()?.textContent.includes("old.tex") && calls("checkConnection").length === beforeConfirmation, "the timer waits while the deletion confirmation is open");
  window.scene.checkAnswer = { ...deleteCheck, review_token: "review-new" };
  await connection.check();
  await flush();
  check(!dialog() && calls("toProjectConnection").length === 0, "a newer check invalidates the confirmation");
  await press("Pull");
  await press("Pull", dialog());
  check(JSON.stringify(calls("toProjectConnection")[0]) === JSON.stringify(["toProjectConnection", "Remove old chapter", "review-new", ["old.tex"]]), "confirmation submits its token and deletion paths");

  // Switch branch is offered for a remote whose check lists two branches. Cancel switches nothing; Switch with dev calls the switch with dev.
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check, branches: ["main", "dev"] } }, { desktop: true });
  await flush();
  const branchSelect = () => document.getElementById("git-switch-branch");
  check(button("Switch branch…") && button("Disconnect repository…"), "a remote with two branches offers Switch branch next to the repository: " + text());
  await press("Switch branch…");
  check(dialog() && dialog().textContent.includes("Switch branch") && dialog().textContent.includes("The project is then compared with the branch you pick.") && branchSelect() && dialog().querySelector("select") === branchSelect() && [...branchSelect().options].map((node) => node.value).join("|") === "main|dev" && branchSelect().value === "main", "the dialog titled Switch branch holds a select with both branches and main selected: " + (dialog()?.textContent ?? ""));
  await press("Cancel", dialog());
  check(!dialog() && calls("switchBranchConnection").length === 0, "Cancel switches nothing");
  await press("Switch branch…");
  branchSelect().value = "dev";
  branchSelect().dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  await press("Switch", dialog());
  check(calls("switchBranchConnection").length === 1 && calls("switchBranchConnection")[0][1] === "dev" && !dialog(), "Switch with dev switches the connection to dev: " + JSON.stringify(calls("switchBranchConnection")));

  // With one branch there is no Switch branch item, and a local folder has none either.
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check, branches: ["main"] } }, { desktop: true });
  await flush();
  check(button("Disconnect repository…") && !button("Switch branch…"), "with one branch there is no Switch branch: " + text());
  await mountWeb({ connection: localStatus, afterConnect: localStatus, checkAnswer: { status: localStatus, ...waiting.check, branches: ["main", "dev"] } }, { desktop: true });
  await flush();
  check(!panel().querySelector(".git-repo button:not(.git-action):not(.git-branch-button)") && !button("Switch branch…"), "a local folder has no copy button and no Switch branch: " + text());

  // A check that could not compare some files for a Pull still carries a review: Pull is off and says why, and Push is on.
  await mountWeb({ connection: localStatus, afterConnect: localStatus, checkAnswer: { status: localStatus, ...waiting.check, branch: { ...waiting.check.branch, files: [], uncompared: ["main.tex"] } } }, { desktop: true });
  await flush();
  check(button("Pull")?.disabled && !button("Push")?.disabled && text().includes("Pull is off until these files have been compared") && text().includes("main.tex"), "an uncompared file leaves only Push: " + text());

  // Merging: the files are settled one at a time, then the merge is committed. Pull and Push wait until then.
  const merging = { ...connectedStatus, merge_review_token: "merge-one", merging: { side: "repository", conflicts: ["intro.tex", "chapters/outline.tex"], ready: false, hunks: { "intro.tex": 2, "chapters/outline.tex": 1 } } };
  await mountWeb({ connection: merging }, { desktop: true, onconflict: (path) => window.scene.calls.push(["openConflict", path]) });
  await flush();
  check(text().includes("The project and the repository changed the same lines.") && !panel().querySelector(".unread"), "a merge names both sides the same way, and the one view has no tab dot: " + text());
  check(text().includes("2 conflicts") && text().includes("1 conflict") && !button("Push") && !button("Pull"), "while merging, the transfers are replaced by the files to settle: " + text());
  check(button("Commit merge").disabled, "Commit merge waits until every file is settled");
  const row = (path) => [...panel().querySelectorAll("button.git-file")].find((node) => node.textContent.includes(path)) ?? null;
  check(panel().querySelectorAll("button.git-file").length === 2 && text().includes("Conflicting changes") && text().includes("Open a file to resolve it.") && !button("Keep origin's") && !button("Keep the branch's"), "each conflicted file is one row, and the panel keeps no side: " + text());
  check(row("intro.tex") && row("intro.tex").textContent.includes("Resolve") && row("chapters/outline.tex"), "a row names its file and offers Resolve: " + text());
  row("intro.tex").click(); await flush();
  check(calls("openConflict").length === 1 && calls("openConflict")[0][1] === "intro.tex", "a file row opens that file in the editor: " + JSON.stringify(calls("openConflict")));
  check(calls("resolveConnection").length === 0 && button("Commit merge").disabled, "opening a row settles nothing, and the merge waits: " + text());
  row("chapters/outline.tex").click(); await flush();
  check(calls("openConflict").length === 2 && calls("openConflict")[1][1] === "chapters/outline.tex", "the second row opens the second file: " + JSON.stringify(calls("openConflict")));
  // The editor settles the files, so the panel's next state has none left.
  await mountWeb({ connection: { ...connectedStatus, merge_review_token: "merge-one", merging: { side: "repository", conflicts: [], ready: true, hunks: {} } } }, { desktop: true, onconflict: (path) => window.scene.calls.push(["openConflict", path]) });
  await flush();
  check(!button("Commit merge").disabled, "after the last file the merge can be committed: " + text());
  check(text().includes("Every file is settled.") && !text().includes("Open a file to resolve it."), "with no file left, the panel says every file is settled: " + text());
  await press("Commit merge");
  // A commit that worked is told in the History tab, not in a summary line.
  check(calls("commitConnection").length === 1 && calls("commitConnection")[0][1] === "merge-one" && !panel().querySelector(".git-summary"), "Commit merge commits, with no summary line in Sync: " + text());

  // Committing a merge leaves the resulting changes for review.
  const stoppedMerge = { side: "repository", conflicts: ["intro.tex"], ready: false, hunks: { "intro.tex": 1 } };
  await mountWeb({ connection: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check }, pullAnswer: { stopped: "conflicts", status: { ...connectedStatus, merging: stoppedMerge }, steps: [] } }, { desktop: true });
  await flush();
  await press("Push");
  check(button("Commit merge")?.disabled && text().includes("The project and the repository changed the same lines."), "committing the merge waits for conflicts to be resolved: " + text());
  await mountWeb({ connection: { ...connectedStatus, first_sync: true, merging: stoppedMerge } }, { desktop: true });
  await flush();
  check(button("Commit merge")?.disabled, "the first sync also waits for conflicts to be resolved: " + text());

  // Not signed in and no session on this page: the panel asks for the sign-in, and Sign in opens the approval page.
  await mountWeb({ session: false, connection: { connected: true, features: 3, signed_in: false, url: "https://github.com/you/paper.git", branch: "main", merging: null } }, { desktop: true });
  await flush();
  check(text().includes("Sign in to LibrePaper to use Git with this project.") && text().includes("Sign-in needed") && !button("Push"), "a project not signed in asks for the sign-in: " + text());
  check(panel().querySelector(".git-callout") && !panel().querySelector(".git-sync") && !panel().querySelector(".git-section") && !text().includes("Recent activity"), "the sign-in card stands alone, with no sync sections below it (the repository footer stays): " + text());
  await press("Sign in");
  check(calls("loginConnection").length === 1 && calls("open").length === 1 && calls("approve").length === 0, "Sign in without a session opens the approval page: " + JSON.stringify(window.scene.calls));
  check(button("Push") && !text().includes("Sign in to LibrePaper to use Git with this project."), "and the repository is shown once signed in: " + text());

  // Not signed in with a session on this page: the desktop app signs in quietly, with no Sign in button.
  await mountWeb({ connection: { connected: true, features: 3, signed_in: false, url: "https://github.com/you/paper.git", branch: "main", merging: null } }, { desktop: true });
  await flush();
  check(calls("loginConnection").length === 1 && calls("approve")[0][1] === "ABCD-EFGH" && calls("loginConnectionComplete").length === 1, "a page with a session signs the desktop app in quietly: " + JSON.stringify(window.scene.calls));
  check(button("Push") && !button("Sign in") && !text().includes("Sign-in needed") && !text().includes("Sign in to LibrePaper to use Git with this project."), "the repository is shown with no Sign in button: " + text());

  // The sync view: Changed in Git comes before Changed in LibrePaper, and has no branch line of its own.
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check }, pullAnswer: { status: connectedStatus, merged: "up-to-date", steps: [] }, pushAnswer: { status: connectedStatus, pushed: { files: 1 }, steps: [] } }, { desktop: true, onfile: file => { window.scene.file = file; void file.read(); } });
  await flush();
  const incomingSection = panel().querySelector('section[aria-label="Changed in Git"]');
  const outgoingSection = panel().querySelector('section[aria-label="Changed in LibrePaper"]');
  check(incomingSection && outgoingSection && (incomingSection.compareDocumentPosition(outgoingSection) & Node.DOCUMENT_POSITION_FOLLOWING), "Changed in Git comes before Changed in LibrePaper: " + text());
  check(!panel().querySelector(".git-sync .git-branch"), "the sync view has no branch line of its own");

  // A file row is a button under its section; clicking it calls onfile with its path and side.
  const fileRow = (path) => [...panel().querySelectorAll("button.file-open")].find((node) => node.textContent.includes(path)) ?? null;
  check(fileRow("main.tex") && fileRow("main.tex").closest("section")?.getAttribute("aria-label") === "Changed in Git" && fileRow("intro.tex") && fileRow("intro.tex").closest("section")?.getAttribute("aria-label") === "Changed in LibrePaper", "each file row is a button under its section: " + text());
  fileRow("main.tex").click(); await flush();
  fileRow("intro.tex").click(); await flush();
  check(JSON.stringify(calls("readFileConnection")) === JSON.stringify([["readFileConnection", "main.tex", "incoming", "review-main"], ["readFileConnection", "intro.tex", "outgoing", "review-main"]]), "the workspace uses the name, direction and review token");
  const openedFile = window.scene.file;
  check(openedFile.valid(), "the current review is available");
  window.scene.connection = { ...connectedStatus, branch: "dev" };
  await connection.refresh();
  await flush();
  check(!openedFile.valid(), "switching branch invalidates the open file comparison");
  await widths("with both sections");

  // A remote's incoming files, from origin, are listed under Incoming, and Pull is on.
  const remoteOrigin = { upstream: "origin/main", incoming: [], incoming_total: 0, outgoing: [], outgoing_total: 0, incoming_files: [{ path: "chapters/new.tex", change: "added" }], outgoing_files: [] };
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, project: { files: [] }, branch: { files: [], message: "Update main", author: "Ann" }, origin: remoteOrigin, steps: [] } }, { desktop: true });
  await flush();
  const remoteIncoming = panel().querySelector('section[aria-label="Changed in Git"]');
  check(remoteIncoming && remoteIncoming.textContent.includes("chapters/new.tex") && button("Pull") && !button("Pull").disabled, "origin's incoming files are listed under Incoming, and Pull is on: " + text());

  // Push's chevron picks a review branch, and that target is passed on.
  const reviewStatus = { ...connectedStatus, review_branch: "librepaper/paper" };
  await mountWeb({ connection: reviewStatus, afterConnect: reviewStatus, checkAnswer: { status: reviewStatus, ...waiting.check, origin: remoteOrigin }, pullAnswer: { status: reviewStatus, merged: "up-to-date", steps: [] } }, { desktop: true });
  await flush();
  await press("Choose where to push");
  await press("To a review branch");
  check(button("Push")?.getAttribute("data-tip") === "From this project into the review branch librepaper/paper of you/paper", "Push to a review branch names that branch in its tooltip: " + button("Push")?.getAttribute("data-tip"));
  await press("Push");
  check(calls("toRepositoryConnection").length === 1 && calls("toRepositoryConnection")[0][1] === "review", "the review target is passed to toRepositoryConnection: " + JSON.stringify(calls("toRepositoryConnection")));

  // A local folder's Push is a plain button, with no chevron.
  await mountWeb({ connection: localStatus, afterConnect: localStatus, checkAnswer: { status: localStatus, ...waiting.check } }, { desktop: true });
  await flush();
  check(button("Push") && !button("Choose where to push"), "a local folder's Push has no chevron: " + text());
  check(button("Push").getAttribute("data-tip") === "From this project into paper (main)", "a local folder's Push names the folder and branch: " + button("Push").getAttribute("data-tip"));

  // An app that does not support the panel shows the outdated card and no sections.
  await mountWeb({ connection: connectedStatus, panelSupported: false, checkAnswer: { status: connectedStatus, ...waiting.check } }, { desktop: true });
  await flush();
  check(text().includes("Update the LibrePaper desktop app to use this.") && !button("Push") && !panel().querySelector(".git-section"), "an app that is not supported shows the outdated card: " + text());

  // The last synced commit is one line at the end of the History tab, after the transfers.
  const synced = { ...connectedStatus, synced: { commit: "c1c1c1c1c1c1", short: "c1c1c1c", subject: "Reword intro" } };
  await mountWeb({ connection: synced, afterConnect: synced, checkAnswer: { status: synced, ...waiting.check }, activity: [{ action: "to-repository", ok: true, at: minutesAgo(3), summary: { pushed: "pushed", target: "review" }, steps: [] }] }, { desktop: true });
  await flush();
  await openTab("history");
  const syncedLine = base().querySelector("#git-pane-history .git-synced");
  const recent = base().querySelector("#git-pane-history .git-recent");
  check(syncedLine && syncedLine.textContent.includes("Last synced commit") && syncedLine.textContent.includes("c1c1c1c") && syncedLine.textContent.includes("Reword intro") && !headings().includes("Last synced commit"), "the last synced commit is one line, not a heading: " + text());
  check(recent && (recent.compareDocumentPosition(syncedLine) & Node.DOCUMENT_POSITION_FOLLOWING), "the synced line comes after the transfers: " + text());
  base().querySelector("#git-pane-history .git-entry summary").click(); await flush();
  check(text().includes("Pushed to the repository: the review branch was pushed."), "a to-repository transfer to a review branch says so: " + text());

  // A conflict stop from a successful route keeps its warning and stopped detail.
  const transfers = [
    { action: "to-project", ok: true, at: minutesAgo(1), summary: { stopped: "conflicts" }, steps: [] },
    { action: "pull-project", ok: true, at: minutesAgo(2), summary: { merged: "merged" }, steps: [] },
    { action: "push-project", ok: true, at: minutesAgo(3), summary: { pushed: { nothing: true } }, steps: [] },
    { action: "to-repository", ok: true, at: minutesAgo(4), summary: { merged: "fast-forward", pushed: "up-to-date", target: "review" }, steps: [] },
  ];
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check }, activity: transfers }, { desktop: true });
  await flush();
  await openTab("history");
  const [stoppedRow, pushedRow, unchangedRow, mergedRow] = panel().querySelectorAll("#git-pane-history .git-entry");
  check(stoppedRow.querySelector(".git-flag.lp-text-warning"), "a stopped transfer has a warning");
  check(stoppedRow.querySelector("summary .sr-only").textContent === "Needs resolution", "a stopped transfer announces resolution");
  stoppedRow.querySelector("summary").click(); await flush();
  check(stoppedRow.querySelector(".git-entry-body p").textContent === "Stopped on files changed on both sides.", "the expanded detail explains the stop");
  const arrow = (row) => row.querySelector(".git-direction path:last-child").getAttribute("d");
  check(arrow(stoppedRow) === "m19 12-7 7-7-7", "a repository-to-project transfer points down");
  check(arrow(pushedRow) === "m5 12 7-7 7 7", "a historical project-to-repository transfer points up");
  unchangedRow.querySelector("summary").click(); await flush();
  check(unchangedRow.querySelector(".git-entry-body p").textContent === "The project is already up to date with the repository.", "a pull no-op describes the project's state");

  check(mergedRow.querySelector(".git-entry-name").textContent === "Pushed to repository", "a local branch update does not claim the review branch was pushed");
  mergedRow.querySelector("summary").click(); await flush();
  check(mergedRow.querySelector(".git-entry-body p").textContent.includes("the branch moved forward"), "the detail describes the recorded fast-forward");

  // History lists every transfer, with no Show all and no Expand all, and each one is shown in full.
  const older = (index) => ({ action: "pull-project", ok: true, at: minutesAgo(10 + index * 5), summary: { merged: "up-to-date" }, steps: [] });
  await mountWeb({ connection: connectedStatus, afterConnect: connectedStatus, checkAnswer: { status: connectedStatus, ...waiting.check }, activity: [0, 1, 2, 3, 4].map(older) }, { desktop: true });
  await flush();
  await openTab("history");
  check(panel().querySelectorAll("#git-pane-history .git-entry").length === 5 && !button("Show all") && !button("Expand all"), "History lists all five entries, with no Show all and no Expand all: " + text());
  await widths("with the whole history");

  // A first sync: the Branch select leads the screen. With nothing different there is no keep choice, and nothing
  // to decide, so the lead is not shown. Picking another branch checks it, with that branch's name.
  const firstStatus = { connected: true, features: 3, signed_in: true, url: "https://github.com/you/paper.git", branch: "main", merging: null, first_sync: true };
  const firstCheck = { status: firstStatus, first_sync: { preview: { equal: ["a.tex"], local_only: [], project_only: ["b.tex"], different: [], excluded: [], blocked: [] }, branches: ["main", "draft"], branch: "main" }, project: null, branch: null, origin: null };
  await mountWeb({ connection: firstStatus, checkAnswer: firstCheck }, { desktop: true });
  await flush();
  const select = base().querySelector("#git-first-branch");
  const lead = base().querySelector(".git-lead");
  check(select && field("Branch") === select && [...select.options].map((node) => node.value).join("|") === "main|draft", "a Branch select lists origin's branches: " + text());
  check(!lead, "with nothing to decide the lead is not shown: " + text());
  check(!base().querySelector('input[type="radio"]') && !text().includes("Where a file differs"), "no keep choice shows when nothing differs: " + text());
  check(base().querySelectorAll(".git-repo").length === 1 && button("Disconnect repository…") && !button("Disconnect"), "the first sync has no footer of its own: the repository footer alone carries Disconnect: " + text());
  const checksBefore = calls("checkConnection").length;
  select.value = "draft";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  check(calls("checkConnection").length === checksBefore + 1 && calls("checkConnection").at(-1)[1] === "draft", "picking draft checks the draft branch: " + JSON.stringify(calls("checkConnection")));

  // The automatic first sync: it runs by itself only when nothing differs, nothing is blocked and there is at most one
  // branch. Each case mounts the panel, lets the effects settle, and counts the first syncs the stub recorded.
  const flushAll = async () => { for (let round = 0; round < 3; round += 1) await flush(); };
  const localFirst = { connected: true, features: 3, signed_in: true, local: true, path: "/home/you/paper", branch: "main", merging: null, first_sync: true };
  const remoteFirst = { connected: true, features: 3, signed_in: true, url: "https://github.com/you/paper.git", branch: "main", merging: null, first_sync: true };
  const firstPreview = (over = {}) => ({ equal: [], local_only: [], project_only: [], different: [], excluded: [], blocked: [], ...over });
  const firstAnswerFor = (status, branches, preview) => ({ status, first_sync: { preview, branches, branch: "main" }, project: null, branch: null, origin: null });
  const firstRun = async (status, branches, preview, extra = {}) => {
    await mountWeb({ connection: status, checkAnswer: firstAnswerFor(status, branches, preview), ...extra }, { desktop: true });
    await flushAll();
  };
  const firstSyncs = () => calls("firstSyncConnection");

  // a. A local folder with nothing differing runs the first sync once, keeping the merge.
  await firstRun(localFirst, [], firstPreview());
  check(firstSyncs().length === 1 && firstSyncs()[0][1] === "merge", "a local folder with nothing differing runs the first sync once, with the merge keep choice: " + JSON.stringify(firstSyncs()) + " " + text());

  // b. A remote with one branch and nothing differing runs the first sync once, on that branch.
  await firstRun(remoteFirst, ["main"], firstPreview());
  check(firstSyncs().length === 1 && firstSyncs()[0][2] === "main", "a remote with one branch runs the first sync once, on main: " + JSON.stringify(firstSyncs()) + " " + text());

  // c. A file that differs waits for the person: no run, and the keep choices and the button show.
  await firstRun(localFirst, [], firstPreview({ different: ["main.tex"] }));
  check(firstSyncs().length === 0, "a file that differs does not start the first sync: " + JSON.stringify(firstSyncs()));
  check(base().querySelectorAll('input[name="git-first-keep"]').length === 3 && button("Do the first sync"), "a file that differs shows the three keep choices and the Do the first sync button: " + text());

  base().querySelector('input[name="git-first-keep"]').click();
  await flush();
  check(!button("Do the first sync").disabled, "a choice enables first sync");
  await connection.check();
  await flush();
  check(!base().querySelector('input[name="git-first-keep"]:checked') && button("Do the first sync").disabled, "refreshing clears the old first-sync choice");

  // d. A blocked entry waits for the person: no run, and the entry is listed.
  await firstRun(localFirst, [], firstPreview({ blocked: [{ path: "big.bin", reason: "too large" }] }));
  check(firstSyncs().length === 0 && text().includes("big.bin"), "a blocked entry does not start the first sync, and is listed: " + JSON.stringify(firstSyncs()) + " " + text());

  // e. A remote with two branches waits for the person to pick one: no run.
  await firstRun(remoteFirst, ["main", "dev"], firstPreview());
  check(firstSyncs().length === 0 && base().querySelector("#git-first-branch"), "a remote with two branches does not start the first sync before a branch is picked: " + JSON.stringify(firstSyncs()) + " " + text());

  // f. A failed first sync is not repeated by the automatic run, however often the panel settles afterwards.
  await firstRun(localFirst, [], firstPreview(), { firstSyncFails: true });
  check(firstSyncs().length === 1, "a first sync that fails is attempted once: " + JSON.stringify(firstSyncs()) + " " + text());
  await flushAll();
  await flushAll();
  check(firstSyncs().length === 1, "a failed first sync is not repeated when the panel settles again, " + firstSyncs().length + " calls: " + text());

  check(!/[\\u2013\\u2014]/.test(document.getElementById("panel").innerText), "no dashes in the panel text");
  return true;
};
`;

writeFileSync(entry, `${source}${checks}`);
let server;
let tab;
try {
  await build({ configFile: false, root: join(root, "web"), plugins: [svelte()], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "git-panel-check.js", cssFileName: "style" } } });
  assertFreshDist("git-panel-browser");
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
      + '<style>body{margin:0;background:var(--color-sidebar)}#panel{width:var(--panel-width,320px);display:flex;flex-direction:column}</style></head>'
      + '<body><div id="panel"></div><script type="module" src="/git-panel-check.js"></script></body></html>');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  tab = await browser("chromium", profile, 24000 + Math.floor(Math.random() * 1000));
  await tab.resize(700, 900);
  await tab.navigate(`http://127.0.0.1:${port}/`);
  await until("git panel component", () => tab.evaluate("Boolean(window.ready)"));
  assert.equal(await tab.evaluate("window.gitPanelCheck()"), true);
  console.log("git panel: last push and connection to a repository, narrow widths");
} finally {
  await tab?.close(); server?.close(); removeTemporary(temporary);
}
