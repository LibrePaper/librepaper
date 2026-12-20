import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import test from "node:test";
import { LoroDoc } from "loro-crdt";
import { resolveAnchors, statusOf } from "../src/lib/anchors.js";
import { resolveChanges, unsuggestedText } from "../src/lib/track-changes.js";
import { browser, pause, removeTemporary, until } from "../tests/helpers/browser-driver.mjs";
import { deploymentBinary, sessionCookie, startDeployment } from "../tests/helpers/deployment.mjs";

const repository = resolve(import.meta.dirname, "../..");
const bridge = join(repository, "web/editors/bridge.mjs");
const testBridgeCli = process.env.LIBREPAPER_TEST_BRIDGE_CLI;

function bridgeCommand() {
  return testBridgeCli ? [testBridgeCli, "bridge"] : [process.env.BUN || "bun", bridge];
}

function rpcProcess(env = process.env, invocation = bridgeCommand()) {
  const [command, ...args] = invocation;
  const child = spawn(command, args, { cwd: repository, env, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  let stderr = "";
  let nextId = 0;
  const notifications = [];
  const pending = new Map();
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.once("error", (error) => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(error);
    }
    pending.clear();
  });
  child.once("close", (code, signal) => {
    const message = signal === "SIGTERM"
      ? "bridge closed"
      : `bridge exited (${signal || code}): ${stderr.trim()}`;
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error(message));
    }
    pending.clear();
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const lineEnd = buffer.indexOf("\n");
      const line = buffer.slice(0, lineEnd);
      buffer = buffer.slice(lineEnd + 1);
      if (!line.trim()) continue;
      const frame = JSON.parse(line);
      if (!Object.hasOwn(frame, "id")) {
        notifications.push(frame);
        continue;
      }
      const job = pending.get(frame.id);
      if (!job) continue;
      pending.delete(frame.id);
      clearTimeout(job.timer);
      if (frame.error) job.reject(new Error(job.method + " " + frame.error));
      else job.resolve(frame.result);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`bridge RPC timed out: ${method}; stderr: ${stderr.trim()}`));
    }, 30000);
    pending.set(id, { resolve, reject, timer, method });
    try {
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
  return {
    child,
    call,
    notifications,
    async close() {
      for (const { reject, timer } of pending.values()) {
        clearTimeout(timer);
        reject(new Error(`bridge closed${stderr ? `: ${stderr.trim()}` : ""}`));
      }
      pending.clear();
      if (child.exitCode != null || child.signalCode) return;
      const closed = new Promise((resolve) => child.once("close", resolve));
      child.stdin.end();
      assert.equal(await closed, 0, `bridge shutdown failed: ${stderr}`);
    },
  };
}

async function mintDeviceToken(deployment, cookie = deployment.cookie) {
  const json = { "content-type": "application/json", "x-librepaper-client": "1" };
  const askedResponse = await fetch(new URL("/api/auth/device", deployment.base), {
    method: "POST", headers: json, body: "{}",
  });
  const asked = await askedResponse.json();
  assert.equal(askedResponse.status, 200, JSON.stringify(asked));
  const approved = await fetch(new URL("/api/auth/device/approve", deployment.base), {
    method: "POST",
    headers: { ...json, cookie },
    body: JSON.stringify({ user_code: asked.user_code }),
  });
  assert.equal(approved.status, 200, await approved.text());
  const claimedResponse = await fetch(new URL("/api/auth/device/token", deployment.base), {
    method: "POST", headers: json, body: JSON.stringify({ device_code: asked.device_code }),
  });
  const claimed = await claimedResponse.json();
  assert.equal(claimedResponse.status, 200, JSON.stringify(claimed));
  assert.match(claimed.token || "", /^lp_/, JSON.stringify(claimed));
  return claimed.token;
}

async function signedInIdentity(deployment) {
  const response = await fetch(new URL("/api/me", deployment.base), {
    headers: { "x-librepaper-client": "1", cookie: deployment.cookie },
  });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.ok(body.id, JSON.stringify(body));
  assert.ok(body.name, JSON.stringify(body));
  return body;
}

test("headless Neovim connection commands use an isolated stub CLI", async (t) => {
  const nvim = process.env.NVIM || "nvim";
  if (spawnSync(nvim, ["--version"], { stdio: "ignore" }).status !== 0) return t.skip("Neovim is not installed");
  const sandbox = await mkdtemp(join(tmpdir(), "librepaper-nvim-commands-"));
  const headless = join(repository, "editors/neovim/tests/commands.lua");
  const child = spawn(nvim, ["--headless", "-u", "NONE", "-l", headless], {
    cwd: repository,
    env: {
      ...process.env,
      LIBREPAPER_NVIM_RUNTIME: repository,
      XDG_STATE_HOME: join(sandbox, "state"),
      XDG_CONFIG_HOME: join(sandbox, "config"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  try {
    const exit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`headless Neovim command regression timed out: ${output}`));
      }, 15000);
      child.once("error", reject);
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    assert.equal(exit.code, 0, `headless Neovim command regression failed (${exit.signal}): ${output}`);
    assert.match(output, /headless Neovim command regression passed/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await rm(sandbox, { recursive: true, force: true });
  }
});

test("real bridge, Neovim-facing RPC, and browser edits converge on a deployment", async (t) => {
  if (testBridgeCli) {
    assert.ok(isAbsolute(testBridgeCli), "LIBREPAPER_TEST_BRIDGE_CLI must be an absolute path");
    assert.ok(existsSync(testBridgeCli), "LIBREPAPER_TEST_BRIDGE_CLI does not exist");
  }
  if (!existsSync(bridge)) return t.skip("bridge.mjs is supplied by the transport implementation");
  const bun = process.env.BUN || "bun";
  if (!testBridgeCli && spawnSync(bun, ["--version"], { stdio: "ignore" }).status !== 0) {
    return t.skip("Bun is not installed");
  }
  const nvim = process.env.NVIM || "nvim";
  if (spawnSync(nvim, ["--version"], { stdio: "ignore" }).status !== 0) return t.skip("Neovim is not installed");
  const binary = process.env.LIBREPAPER_TEST_BINARY || deploymentBinary();
  if (!existsSync(binary)) return t.skip("set LIBREPAPER_TEST_BINARY to run the deployment acceptance test");

  const previousBridgeCli = process.env.LIBREPAPER_PREVIOUS_BRIDGE_CLI;
  let deploymentExecutable = binary;
  if (previousBridgeCli) {
    assert.ok(isAbsolute(previousBridgeCli), "LIBREPAPER_PREVIOUS_BRIDGE_CLI must be an absolute path");
    assert.ok(existsSync(previousBridgeCli), "LIBREPAPER_PREVIOUS_BRIDGE_CLI does not exist");
    const executableDirectory = await mkdtemp(join(tmpdir(), "librepaper-bridge-rollback-"));
    t.after(() => rm(executableDirectory, { recursive: true, force: true }));
    deploymentExecutable = join(executableDirectory, "librepaper");
    await symlink(resolve(binary), deploymentExecutable);
  }
  const deployment = await startDeployment({ label: "nvim_bridge", binary: deploymentExecutable });
  if (!deployment || deployment.unavailable) return t.skip(deployment?.unavailable || "deployment unavailable");
  const profile = await mkdtemp(join(tmpdir(), "librepaper-nvim-bridge-browser-"));
  const bridgeCache = await mkdtemp(join(tmpdir(), "librepaper-nvim-bridge-cache-"));
  const phaseFile = join(bridgeCache, "nvim-phase");
  const markerFile = join(bridgeCache, "nvim-marker");
  const cookie = deployment.cookie;
  let page;
  let visualPage;
  let transport;
  let nvimProcess;
  const bridgeEnv = {
    ...process.env,
    LIBREPAPER_NEOVIM_CACHE: bridgeCache,
    LIBREPAPER_BRIDGE_TOKENS: join(bridgeCache, "tokens.json"),
    XDG_STATE_HOME: join(bridgeCache, "state"),
    XDG_CONFIG_HOME: join(bridgeCache, "config"),
  };
  try {
    const paper = await deployment.publish({
      title: "Neovim bridge acceptance",
      source_format: "markdown",
      source: "# Bridge acceptance\n\nThe browser and Neovim share this source.\n",
    });
    const slug = paper.slug;
    const identity = await signedInIdentity(deployment);
    const token = await mintDeviceToken(deployment);

    page = await browser("chromium", join(profile, "browser"), 31000 + Math.floor(Math.random() * 10000));
    await page.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), deployment.browserBase);
    await page.navigate(new URL(`/docs/${slug}?edit=1`, deployment.browserBase).href);
    await until("browser editor", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('share this source')"));

    transport = rpcProcess(bridgeEnv);
    const projects = await transport.call("list", { server: deployment.base, token });
    assert.ok(projects.some(item => item.slug === slug));
    const reader = { handle: "nvim-bridge-reader", name: "Neovim Bridge Reader" };
    const readerId = deployment.postgres.seedRegisteredAccount({
      provider: "github", subject: `github:${reader.handle}`, handle: reader.handle, displayName: reader.name,
    });
    const readerCookie = sessionCookie({ dataDirectory: deployment.data, accountId: readerId, ...reader });
    const readerToken = await mintDeviceToken(deployment, readerCookie);
    const readOnlyLink = new URL(paper.share_url, deployment.base);
    await assert.rejects(
      () => transport.call("open", { slug: readOnlyLink.href, server: deployment.base, token: readerToken }),
      /project is not editable/,
    );
    const project = await transport.call("open", { slug, server: deployment.base, token });
    assert.equal(project.slug, slug);
    const files = await transport.call("files");
    const file = files.find((entry) => entry.path === "document.md");
    assert.ok(file, "bridge lists the published source file");

    // Directory RPCs return the complete listing plus the item affected by
    // the operation.  Rename and move preserve the ID, duplicate gets a new one, and
    // delete returns a null item; paths outside the project are rejected.
    const added = await transport.call("file", { action: "add", file: file.id, path: "editor-added.md" });
    assert.ok(Array.isArray(added.files));
    assert.equal(added.file.path, "editor-added.md");
    const addedId = added.file.id;
    const renamed = await transport.call("file", { action: "rename", file: addedId, path: "editor-renamed.md" });
    assert.equal(renamed.file.id, addedId);
    assert.equal(renamed.file.path, "editor-renamed.md");
    const moved = await transport.call("file", { action: "move", file: addedId, path: "editor/moved.md" });
    assert.equal(moved.file.id, addedId);
    assert.equal(moved.file.path, "editor/moved.md");
    const duplicated = await transport.call("file", { action: "duplicate", file: addedId, path: "editor/copy.md" });
    assert.notEqual(duplicated.file.id, addedId);
    assert.equal(duplicated.file.path, "editor/copy.md");
    const deleted = await transport.call("file", { action: "delete", file: duplicated.file.id });
    assert.equal(deleted.file, null);
    await assert.rejects(() => transport.call("file", { action: "rename", file: addedId, path: "../outside.md" }));

    const before = await transport.call("read", { file: file.id });
    assert.match(before.text, /share this source/);

    // A bridge edit must repaint a real browser editor, not just update the
    // bridge's mirror. The reverse direction then exercises the same socket.
    const bridgeEdit = await transport.call("edit", {
      file: file.id,
      rev: before.rev,
      start: before.text.indexOf("share this source"),
      end: before.text.indexOf("share this source") + "share this source".length,
      text: "share this document",
    });
    await until("bridge edit in browser", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('share this document')"));
    const typeAtEnd = async (text) => {
      await page.evaluate(`(() => {
        const editor = document.querySelector(".cm-content");
        editor.focus();
        const line = [...editor.querySelectorAll(".cm-line")].filter(el => el.textContent).at(-1);
        const range = document.createRange();
        range.selectNodeContents(line);
        range.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      })()`);
      await pause(150);
      await page.command("Input.insertText", {text});
      await until("browser inserted peer text", () => page.evaluate(
        "document.querySelector('.cm-content').textContent.includes(" + JSON.stringify(text.trim()) + ")"
      ), 5000);
    };
    await typeAtEnd(" Browser contribution");
    await until("browser edit in bridge", async () => (await transport.call("read", { file: file.id })).text.includes("Browser contribution"), 7000);

    assert.ok(bridgeEdit.rev > before.rev);
    const presence = await transport.call("presence", {file: file.id, offset: 3, selection_end: 9});
    assert.equal(presence.local.file, file.id);
    assert.equal(presence.local.name, identity.name, "bridge presence uses the signed-in display name");
    assert.match(presence.local.color || "", /^#[0-9a-f]{6}$/i,
      "bridge presence has the signed-in person's colour");
    const caretClass = `user-color-${presence.local.color.slice(1).toLowerCase()}`;
    await until("signed-in bridge caret in CodeMirror", () => page.evaluate(`(() => {
      const caret = document.querySelector(".cm-editor .loro-cursor");
      if (!caret) return false;
      const label = caret.style.getPropertyValue("--name");
      return label === ${JSON.stringify(JSON.stringify(identity.name))}
        && caret.classList.contains(${JSON.stringify(caretClass)});
    })()`));

    const comment = await transport.call("comment", {
      file: file.id,
      start: 0,
      end: "# Bridge acceptance".length,
      exact: "# Bridge acceptance",
      motivation: "review",
      body: "Bridge comment survives reconnect.",
    });
    assert.equal(comment.type, "comment");
    const bridgeComments = await transport.call("comments");
    assert.ok(bridgeComments.comments.some((item) => item.body === "Bridge comment survives reconnect."));
    const thread = bridgeComments.comments.find(item => item.body === "Bridge comment survives reconnect.");
    await transport.call("reply", {comment_id: thread.id, body: "Reply from the editor"});
    await transport.call("resolve", {comment_id: thread.id, resolved: true});
    await transport.call("resolve", {comment_id: thread.id, resolved: false});
    const checkpoint = await transport.call("checkpoint", { label: "Bridge checkpoint" });
    assert.equal(checkpoint.label, "Bridge checkpoint");
    const history = await transport.call("history");
    assert.ok(history.labels.some(row => row.sha === checkpoint.sha));
    const snapshot = await transport.call("historyRead", {sha: checkpoint.sha});
    assert.match(snapshot.texts[file.path], /share this document/);
    const saved = await transport.call("save");
    assert.ok(["synced", "pending"].includes(saved.state), `unexpected save state: ${JSON.stringify(saved)}`);

    // Restart the real deployment while the bridge remains open. A synced
    // notification after the restart proves the reconnect path, and the read
    // proves that local persistence did not replace the durable project with
    // an empty session during the outage.
    const syncedBeforeRestart = transport.notifications.filter((frame) =>
      frame.method === "status" && frame.params?.state === "synced").length;
    const beforeRestart = await transport.call("read", {file: file.id});
    const restart = deployment.restart();
    await until("socket dropped", () => transport.notifications.some(frame =>
      frame.method === "status" && frame.params.state === "offline"), 5000);
    const end = Buffer.byteLength(beforeRestart.text);
    await transport.call("edit", {file: file.id, rev: beforeRestart.rev, start: end, end, text: " Recovered text"});
    await restart;
    await until("bridge reconnect after deployment restart", () =>
      transport.notifications.filter((frame) => frame.method === "status" && frame.params?.state === "synced").length > syncedBeforeRestart,
      45000);
    const afterRestart = await transport.call("read", { file: file.id });
    assert.match(afterRestart.text, /Recovered text/);
    await until("reconnected edit in browser", () => page.evaluate("document.querySelector('.cm-content').textContent.includes('Recovered text')"));
    assert.equal(typeof afterRestart.rev, "number", "reconnect must retain a durable revision");

    // A pre-restart caret can still be visible while the browser is offline.
    // Check a round trip before closing, or the browser can miss the departure.
    await typeAtEnd(" Reconnected browser");
    await until("reconnected browser edit in bridge", async () =>
      (await transport.call("read", { file: file.id })).text.includes("Reconnected browser"));
    await transport.call("presence", { name: "Reconnected bridge", file: file.id, offset: 0, selection_end: 0 });
    await until("fresh bridge caret visible before RPC close", () => page.evaluate(`
      document.querySelector('.cm-editor .loro-cursor')?.style.getPropertyValue('--name') === '"Reconnected bridge"'
    `));
    await transport.close();
    await until("bridge caret cleared on RPC close", () => page.evaluate(
      "!document.querySelector('.cm-editor .loro-cursor')"
    ), 3000);
    transport = rpcProcess(bridgeEnv);
    const reopened = await transport.call("open", { slug, server: deployment.base, token });
    assert.equal(reopened.slug, slug);
    const reopenedFiles = await transport.call("files");
    const reopenedFile = reopenedFiles.find((entry) => entry.id === file.id);
    assert.ok(reopenedFile, "bridge re-open lists the same file");
    const reopenedText = await transport.call("read", { file: reopenedFile.id });
    assert.match(reopenedText.text, /share this document/);
    assert.ok((await transport.call("comments")).comments.some((item) => item.body === "Bridge comment survives reconnect."));
    assert.ok((await transport.call("save")).state);

    // Exercise the actual Neovim runtime in a separate process. Its plugin
    // starts its own bridge transport, opens the shared source buffer, and
    // changes that buffer; the browser remains the observable peer.
    await transport.close();
    transport = null;
    // Start the second isolated peer after the deployment restart, so it
    // joins the recovered session in Visual mode alongside the Source peer.
    visualPage = await browser("chromium", join(profile, "visual-browser"), 41000 + Math.floor(Math.random() * 10000));
    await visualPage.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), deployment.browserBase);
    await visualPage.navigate(new URL(`/docs/${slug}?edit=1`, deployment.browserBase).href);
    await until("second browser editor", () => visualPage.evaluate("document.querySelector('.cm-content')?.textContent.includes('Recovered text')"));
    await until("Visual switch", () => visualPage.evaluate("Boolean([...document.querySelectorAll('[role=switch]')].find(el => el.getAttribute('aria-label') === 'Visual mode'))"));
    assert.equal(await visualPage.evaluate("[...document.querySelectorAll('[role=switch]')].find(el => el.getAttribute('aria-label') === 'Visual mode').getAttribute('aria-checked')"), "false");
    await visualPage.evaluate(`([...document.querySelectorAll('[role=switch]')].find(el => el.getAttribute('aria-label') === 'Visual mode')).click()`);
    await until("Visual surface ready", () => visualPage.evaluate("Boolean(document.querySelector('.pm-paper .ProseMirror'))"));
    const tracked = " TRACKED BRIDGE WORDS";
    const headless = join(repository, "editors/neovim/tests/headless.lua");
    nvimProcess = spawn(nvim, ["--headless", "-u", "NONE", "-l", headless], {
      cwd: repository,
      env: {
        ...bridgeEnv,
        LIBREPAPER_NVIM_RUNTIME: repository,
        LIBREPAPER_BRIDGE: bridge,
        LIBREPAPER_BUN: bun,
        LIBREPAPER_NVIM_BRIDGE_CLI: testBridgeCli || "",
        LIBREPAPER_SERVER: deployment.base,
        LIBREPAPER_TOKEN: token,
        LIBREPAPER_NEVIM_SLUG: slug,
        LIBREPAPER_NEOVIM_CACHE: bridgeCache,
        LIBREPAPER_NVIM_PHASE: phaseFile,
        LIBREPAPER_NVIM_MARKER: markerFile,
        LIBREPAPER_NVIM_TRACKED: tracked,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let nvimOutput = "";
    nvimProcess.stdout.setEncoding("utf8").on("data", (chunk) => { nvimOutput += chunk; });
    nvimProcess.stderr.setEncoding("utf8").on("data", (chunk) => { nvimOutput += chunk; });
    const readMarker = async () => {
      if (nvimProcess.exitCode !== null) throw Object.assign(new Error(nvimOutput), {fatal:true});
      try { return await readFile(markerFile, "utf8"); } catch { return ""; }
    };
    const waitMarker = (label, predicate) => until(label, async () => predicate(await readMarker()), 16000);
    await waitMarker("headless Neovim ready", (marker) => marker.startsWith("ready\n"));
    await until("browser shows initial headless edit", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('headless Neovim')"));
    await writeFile(phaseFile, "browser\n");
    const sourceEdit = " Browser peer edit";
    const visualEdit = " Visual peer insertion";
    await typeAtEnd(sourceEdit);
    await waitMarker("headless Neovim sees browser edit", (marker) => marker.startsWith("seen\n"));
    const seenMarker = await readMarker();
    assert.match(seenMarker, /Browser peer edit/);

    // Make an actual edit in the second browser's Visual surface. Wait until
    // the source peer and Neovim both observe it before
    // asking Neovim to undo its local edit.
    await writeFile(phaseFile, "visual\n");
    await until("Visual source paragraph", () => visualPage.evaluate(`Boolean([...document.querySelectorAll('.pm-paper .ProseMirror p')].find(p => p.textContent.includes('headless Neovim') && p.textContent.includes('Browser peer edit'))) `));
    await visualPage.evaluate(`(() => {
      const paragraph = [...document.querySelectorAll('.pm-paper .ProseMirror p')].find(p => p.textContent.includes('headless Neovim'));
      paragraph.closest('.ProseMirror').focus();
      const range = document.createRange(); range.selectNodeContents(paragraph); range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
    })()`);
    await until("Visual paragraph selection focused", () => visualPage.evaluate(`(() => {
      const editor = document.querySelector('.pm-paper .ProseMirror');
      const selection = getSelection();
      return Boolean(editor && editor.contains(selection?.focusNode) && document.activeElement === editor);
    })()`));
    await visualPage.command("Input.insertText", { text: visualEdit });
    await until("Visual peer insertion in Visual surface", () => visualPage.evaluate("document.querySelector('.pm-paper .ProseMirror')?.textContent.includes('Visual peer insertion')"));
    await until("Visual peer insertion in Source surface", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('Visual peer insertion')"));
    await waitMarker("Neovim sees Visual insertion", (marker) => marker.startsWith("visual-seen\n"));
    await visualPage.evaluate("document.querySelector('.pm-paper .ProseMirror').blur()");
    const markerSource = async (name) => {
      await waitMarker(name, marker => marker.startsWith(name + "\n") && marker.endsWith("\n") && marker.split("\n")[1]);
      return JSON.parse((await readMarker()).split("\n")[1]);
    };
    const combined = await markerSource("visual-seen");
    assert.match(combined, /headless Neovim/);
    assert.match(combined, /Browser peer edit/);
    assert.match(combined, /Visual peer insertion/);

    const sourceSurface = ".cm-content";
    const visualSurface = ".pm-paper .ProseMirror";
    const pressHistoryKey = async (peer, surface, redo) => {
      await peer.evaluate(`document.querySelector(${JSON.stringify(surface)}).focus()`);
      const key = {
        key: redo ? "Z" : "z", code: "KeyZ", modifiers: redo ? 10 : 2,
        windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90,
      };
      await peer.command("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      await peer.command("Input.dispatchKeyEvent", { type: "keyUp", ...key });
      await peer.evaluate(`document.querySelector(${JSON.stringify(surface)}).blur()`);
    };
    const expectBrowserSource = (label, expected) => until(label, async () => {
      const source = await page.evaluate('Array.from(document.querySelectorAll(".cm-content .cm-line"), line => line.textContent).join("\\n")');
      const visual = await visualPage.evaluate("document.querySelector('.pm-paper')?.pmV2?.getSnapshot()?.source");
      const rendered = await visualPage.evaluate("document.querySelector('.pm-paper .ProseMirror')?.textContent");
      return source === expected && visual === expected && typeof rendered === "string"
        && ["headless Neovim", sourceEdit.trim(), visualEdit.trim()].every(edit => rendered.includes(edit) === expected.includes(edit));
    });
    const browserHistoryCheckpoint = async (name, peer, surface, redo, expected) => {
      await pressHistoryKey(peer, surface, redo);
      await writeFile(phaseFile, name + "\n" + JSON.stringify(expected) + "\n");
      assert.equal(await markerSource(name), expected);
      await expectBrowserSource(name + " exact source in both browsers", expected);
    };
    await expectBrowserSource("all three peers share the edited source", combined);
    await browserHistoryCheckpoint("source-undo", page, sourceSurface, false, combined.replace(sourceEdit, ""));
    await browserHistoryCheckpoint("source-redo", page, sourceSurface, true, combined);
    // Keep the Visual peer's history live while Neovim renames the active
    // source. Its next undo and redo must still target the same file.
    await writeFile(phaseFile, "rename-source\n");
    await waitMarker("Neovim follows active source rename", (marker) => marker === "rename-source\n");
    const browserShowsPath = (peer, path) => peer.evaluate(
      `document.querySelector("#docTitle")?.getAttribute("data-tip") === ${JSON.stringify(path)}`
    );
    await until("both browser peers follow the rename", async () =>
      await browserShowsPath(page, "renamed-acceptance.md")
        && await browserShowsPath(visualPage, "renamed-acceptance.md"));
    await browserHistoryCheckpoint("visual-undo", visualPage, visualSurface, false, combined.replace(visualEdit, ""));
    await browserHistoryCheckpoint("visual-redo", visualPage, visualSurface, true, combined);

    await writeFile(phaseFile, "restore-source-path\n");
    await waitMarker("Neovim follows restored source path", (marker) => marker === "restore-source-path\n");

    await until("both browser peers follow the restored path", async () =>
      await browserShowsPath(page, file.path) && await browserShowsPath(visualPage, file.path));

    await writeFile(phaseFile, "undo\n");
    const undoSource = await markerSource("undo");
    assert.doesNotMatch(undoSource, /headless Neovim/);
    assert.match(undoSource, /Browser peer edit/);
    assert.match(undoSource, /Visual peer insertion/);
    const expectedUndo = reopenedText.text.replace(/\n?$/, eol => sourceEdit + visualEdit + eol);
    assert.equal(undoSource, expectedUndo);
    await expectBrowserSource("Neovim undo exact source in both browsers", expectedUndo);

    await writeFile(phaseFile, "redo\n");
    const redoSource = await markerSource("redo");
    assert.equal(redoSource, combined);
    await expectBrowserSource("Neovim redo exact source in both browsers", combined);

    await writeFile(phaseFile, "utf8\n");
    await waitMarker("Neovim UTF-8 edit and history", (marker) => marker.startsWith("utf8\n"));
    const utf8 = JSON.parse((await readMarker()).split("\n")[1]);
    assert.match(utf8.text, /ê字🚀/);
    assert.doesNotMatch(utf8.text, /é漢😀/);
    assert.ok(utf8.rev > 0);

    // Send the overlapping replacement from an independent CLI peer. Its
    // cache must stay separate from the managed buffer's bridge cache.
    transport = rpcProcess({ ...bridgeEnv, LIBREPAPER_NEOVIM_CACHE: join(bridgeCache, "overlap-peer") });
    await transport.call("open", { slug, server: deployment.base, token });
    const peerBase = await until("peer reads Neovim's UTF-8 edit", async () => {
      const current = await transport.call("read", { file: file.id });
      return current.text === utf8.text && current;
    });
    const start = Buffer.byteLength(peerBase.text.slice(0, peerBase.text.indexOf("ê字🚀")));
    const peerEdit = await transport.call("edit", {
      file: file.id, rev: peerBase.rev, start, end: start + Buffer.byteLength("ê字🚀"), text: "ø文文🦊",
    });
    assert.equal(peerEdit.text, utf8.text.replace("ê字🚀", "ø文文🦊"));
    await transport.close();
    transport = null;
    // Finish the peer acknowledgement before the recovered draft can reach it.
    await writeFile(phaseFile, "overlap\n");
    await waitMarker("Neovim recovers overlapping draft", (marker) => marker.startsWith("recovered\n"));
    const recovered = JSON.parse((await readMarker()).split("\n")[1]);
    const expectedSource = utf8.text.replace("ê字🚀", "ø文文🦊local draft");
    assert.equal(recovered.text, expectedSource);
    assert.ok(recovered.rev > utf8.rev);

    const changesTab = `([...document.querySelectorAll('button, a')].find(button =>
      [button.getAttribute('aria-label'), button.getAttribute('data-tip'), button.textContent.trim()].includes('Changes')))`;
    await until("Changes tab", () => page.evaluate(`Boolean(${changesTab})`));
    await page.evaluate(`${changesTab}.click()`);
    const tracking = "document.querySelector('.tracking-toggle input')";
    await until("tracking switch", () => page.evaluate(`Boolean(${tracking} && !${tracking}.disabled)`));
    await page.evaluate(`if (!${tracking}.checked) ${tracking}.click()`);
    await until("tracking on", () => page.evaluate(`${tracking}.checked`));
    await typeAtEnd(tracked);
    await until("browser shows the tracked insertion", () => page.evaluate(`
      [...document.querySelectorAll('.change-row .insertion')]
        .some(node => node.textContent.includes(${JSON.stringify(tracked.trim())}))
    `));
    await page.evaluate(`${tracking}.click()`);
    await until("tracking off", () => page.evaluate(`!${tracking}.checked`));

    const reviewCache = join(bridgeCache, "review-peer");
    transport = rpcProcess({ ...bridgeEnv, LIBREPAPER_NEOVIM_CACHE: reviewCache });
    await transport.call("open", { slug, server: deployment.base, token });
    const live = await until("CLI sees tracked insertion", async () => {
      const { text } = await transport.call("read", { file: file.id });
      return text.includes(tracked) && text;
    });
    const from = live.indexOf(tracked);
    const to = from + tracked.length;
    assert.equal(live.slice(0, from) + live.slice(to), expectedSource);
    // Anchor the words inside the suggestion, leaving its leading space outside the anchor.
    const anchorFrom = from + 1;
    await transport.call("comment", {
      file: file.id,
      start: Buffer.byteLength(live.slice(0, anchorFrom)),
      end: Buffer.byteLength(live.slice(0, to)),
      exact: tracked.trim(),
      motivation: "review",
      body: "Comment on the tracked insertion.",
    });
    await transport.close();
    transport = null;

    const readReview = async (cache, source) => {
      const directory = join(cache, "sessions");
      const names = (await readdir(directory)).filter(name => name.endsWith(".loro"));
      assert.equal(names.length, 1);
      const doc = new LoroDoc();
      doc.import(await readFile(join(directory, names[0])));
      if (doc.getMap("files").get(file.id)?.toString() !== source) return false;
      const anchor = resolveAnchors(doc, file.id).find(item => item.exact === tracked.trim());
      if (!anchor) return false;
      return {
        anchor: [anchor.id, statusOf(doc, anchor), anchor.detached, anchor.from, anchor.to],
        changes: resolveChanges(doc, file.id),
        unsuggested: unsuggestedText(doc, file.id),
      };
    };
    const initialReview = await until("Neovim cache has the tracked insertion and anchor", () => readReview(bridgeCache, live));
    assert.deepEqual(initialReview.anchor.slice(1), ["exact", false, anchorFrom, to]);
    assert.equal(initialReview.changes.length, 1);
    assert.deepEqual([initialReview.changes[0].from, initialReview.changes[0].to], [from, to]);
    assert.equal(initialReview.unsuggested, expectedSource);
    const deletedReview = {
      anchor: [initialReview.anchor[0], "deleted", true, 0, 0],
      changes: [],
      unsuggested: expectedSource,
    };
    for (const [phase, source, review] of [
      ["tracked-delete", expectedSource, deletedReview],
      ["tracked-undo", live, initialReview],
      ["tracked-redo", expectedSource, deletedReview],
      ["tracked-restore", live, initialReview],
    ]) {
      await writeFile(phaseFile, phase + "\n");
      await waitMarker(phase, marker => marker === phase + "\n");
      assert.deepEqual(await readReview(bridgeCache, source), review, phase);
    }

    await writeFile(phaseFile, "save\n");
    await waitMarker("headless Neovim save", (marker) => marker.startsWith("saved\n"));
    const savedMarker = await readMarker();
    const converged = `["headless Neovim", "Browser peer edit", "Visual peer insertion"].every(text => document.querySelector(".pm-paper .ProseMirror")?.textContent.includes(text))`;
    await until("Visual peer sees all three edits after redo", () => visualPage.evaluate(converged));
    // Neovim also publishes presence on BufEnter. Distinguish its caret
    // from Visual before testing the two clients' departures separately.
    const cursorNames = `[...document.querySelectorAll(".cm-editor .loro-cursor")]
      .map(node => node.style.getPropertyValue("--name"))`;
    const onlyNeovim = `${cursorNames}.length === 1 && ${cursorNames}.includes('"Neovim trace"')`;
    await visualPage.evaluate("document.querySelector('.pm-paper .ProseMirror').focus()");
    await until("Visual and Neovim carets visible", () => page.evaluate(
      `${cursorNames}.length === 2 && ${cursorNames}.includes('"Neovim trace"')`
    ), 3000);
    await visualPage.evaluate("document.querySelector('.pm-paper .ProseMirror').blur()");
    await until("only Neovim remains after Visual blur", () => page.evaluate(onlyNeovim), 3000);
    await visualPage.close();
    visualPage = null;
    assert.match(savedMarker, /synced/);
    await writeFile(phaseFile, "continue\n");
    await until("browser source matches the recovered Neovim buffer", () => page.evaluate(`
      Array.from(document.querySelectorAll(".cm-content .cm-line"), line => line.textContent).join("\\n")
        === ${JSON.stringify(live)}
    `));

    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        nvimProcess.kill("SIGKILL");
        reject(new Error(`headless Neovim timed out: ${nvimOutput}`));
      }, 45000);
      nvimProcess.once("error", reject);
      nvimProcess.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    await waitMarker("headless Neovim final caret", (marker) => marker.startsWith("caret-ready\n"));
    await until("headless Neovim caret in browser", () => page.evaluate(
      `${cursorNames}.length === 1 && ${cursorNames}.includes('"Neovim final"')`
    ), 3000);
    await writeFile(phaseFile, "quit\n");
    const exit = await exited;
    assert.equal(exit.code, 0, `headless Neovim failed (${exit.signal}): ${nvimOutput}`);
    assert.match(nvimOutput, /headless Neovim bridge acceptance passed/);
    await until("headless Neovim edit in browser", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('headless Neovim')"));
    await until("headless Neovim caret cleared after quit", async () => {
      assert.deepEqual(await page.evaluate(cursorNames), []);
      return true;
    }, 3000);
    await page.close();
    page = null;
    await deployment.restart();
    const persisted = await fetch(new URL(`/api/documents/${slug}/source`, deployment.base), {
      headers: { cookie, "x-librepaper-client": "1" },
    });
    assert.equal(persisted.status, 200);
    assert.equal((await persisted.json()).source, live);
    const restartCache = join(bridgeCache, "restart-peer");
    transport = rpcProcess({ ...bridgeEnv, LIBREPAPER_NEOVIM_CACHE: restartCache });
    await transport.call("open", { slug, server: deployment.base, token });
    await transport.call("save");
    assert.deepEqual(await until("fresh bridge loads persisted review state",
      () => readReview(restartCache, live)), initialReview);
    await transport.close();
    transport = null;
    if (previousBridgeCli) {
      await unlink(deploymentExecutable);
      await symlink(previousBridgeCli, deploymentExecutable);
      await deployment.restart();
      page = await browser("chromium", join(profile, "browser"), 31000 + Math.floor(Math.random() * 10000));
      await page.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), deployment.browserBase);
      await page.navigate(new URL(`/docs/${slug}?edit=1`, deployment.browserBase).href);
      await until("previous browser build shows the exact persisted Source text", () => page.evaluate(`
        Array.from(document.querySelectorAll(".cm-content .cm-line"), line => line.textContent).join("\\n")
          === ${JSON.stringify(live)}
      `));
      transport = rpcProcess(bridgeEnv, [previousBridgeCli, "bridge"]);
      const previousProject = await transport.call("open", { slug, server: deployment.base, token });
      assert.equal(previousProject.slug, slug);
      const previousFiles = await transport.call("files");
      assert.equal(previousFiles.find((entry) => entry.id === file.id)?.path, file.path);
      const previousSource = await transport.call("read", { file: file.id });
      assert.equal(previousSource.text, live);
      await transport.close();
      transport = null;
    }
  } finally {
    if (nvimProcess && nvimProcess.exitCode === null && nvimProcess.signalCode === null) {
      nvimProcess.kill("SIGKILL");
      await new Promise((resolve) => nvimProcess.once("close", resolve));
    }
    await transport?.close().catch(() => {});
    await page?.close().catch(() => {});
    await visualPage?.close().catch(() => {});
    await deployment.stop();
    await rm(bridgeCache, { recursive: true, force: true });
    removeTemporary(profile);
  }
});
