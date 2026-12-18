import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { browser, removeTemporary, until } from "../tests/helpers/browser-driver.mjs";
import { deploymentBinary, startDeployment } from "../tests/helpers/deployment.mjs";

const repository = resolve(import.meta.dirname, "../..");
const bridge = join(repository, "web/editors/bridge.mjs");

function rpcProcess() {
  const bun = process.env.BUN || "bun";
  const child = spawn(bun, [bridge], { cwd: repository, stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  let nextId = 0;
  const pending = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const lineEnd = buffer.indexOf("\n");
      const line = buffer.slice(0, lineEnd);
      buffer = buffer.slice(lineEnd + 1);
      if (!line.trim()) continue;
      const frame = JSON.parse(line);
      if (!Object.hasOwn(frame, "id")) continue;
      const job = pending.get(frame.id);
      if (!job) continue;
      pending.delete(frame.id);
      if (frame.error) job.reject(new Error(frame.error));
      else job.resolve(frame.result);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  return {
    child,
    call,
    async close() {
      for (const { reject } of pending.values()) reject(new Error("bridge closed"));
      pending.clear();
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("close", resolve));
    },
  };
}

test("real bridge, Neovim-facing RPC, and browser edits converge on a deployment", async (t) => {
  if (!existsSync(bridge)) return t.skip("bridge.mjs is supplied by the transport implementation");
  const bun = process.env.BUN || "bun";
  if (spawnSync(bun, ["--version"], { stdio: "ignore" }).status !== 0) return t.skip("Bun is not installed");
  const nvim = process.env.NVIM || "nvim";
  if (spawnSync(nvim, ["--version"], { stdio: "ignore" }).status !== 0) return t.skip("Neovim is not installed");
  const binary = process.env.LIBREPAPER_TEST_BINARY || deploymentBinary();
  if (!existsSync(binary)) return t.skip("set LIBREPAPER_TEST_BINARY to run the deployment acceptance test");

  const deployment = await startDeployment({ label: "nvim_bridge", binary });
  if (!deployment || deployment.unavailable) return t.skip(deployment?.unavailable || "deployment unavailable");
  const profile = await mkdtemp(join(tmpdir(), "librepaper-nvim-bridge-browser-"));
  const cookie = deployment.cookie;
  let page;
  let transport;
  try {
    const paper = await deployment.publish({
      title: "Neovim bridge acceptance",
      source_format: "markdown",
      source: "# Bridge acceptance\n\nThe browser and Neovim share this source.\n",
    });
    const slug = paper.slug;
    const share = await fetch(new URL(`/api/documents/${slug}/share`, deployment.base), {
      method: "POST",
      headers: { "content-type": "application/json", "x-librepaper-client": "1", cookie },
      body: JSON.stringify({ create: { kind: "token", role: "edit", name: "Neovim acceptance", until: "1d" } }),
    });
    const shareText = await share.text();
    assert.equal(share.status, 200, shareText);
    const token = JSON.parse(shareText).created?.token;
    assert.ok(token, "the deployment minted an edit token for the bridge");

    page = await browser("chromium", join(profile, "browser"), 31000 + Math.floor(Math.random() * 10000));
    await page.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), deployment.browserBase);
    await page.navigate(new URL(`/docs/${slug}`, deployment.browserBase).href);
    await until("browser editor", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('share this source')"));

    transport = rpcProcess();
    const project = await transport.call("open", { slug, server: deployment.base, token, name: "Neovim acceptance" });
    assert.equal(project.slug, slug);
    const files = await transport.call("files");
    const file = files.find((entry) => entry.path === "document.md");
    assert.ok(file, "bridge lists the published source file");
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
    await page.insert("and Neovim", true);
    await until("browser edit in bridge", async () => (await transport.call("read", { file: file.id })).text.includes("and Neovim"));

    const history = await fetch(new URL(`/api/documents/${slug}/history/current`, deployment.base), {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-librepaper-client": "1", cookie },
      body: JSON.stringify({ label: "Bridge and browser", request_id: crypto.randomUUID() }),
    });
    const historyText = await history.text();
    assert.equal(history.status, 200, historyText);
    assert.ok(JSON.parse(historyText).sha, "the synchronized source can be named in history");
    const comments = await fetch(new URL(`/api/documents/${slug}/comments`, deployment.base), {
      headers: { "x-librepaper-client": "1", cookie },
    });
    const commentsText = await comments.text();
    assert.equal(comments.status, 200, commentsText);
    assert.ok(Array.isArray(JSON.parse(commentsText).comments), "browser comment state remains available");
    assert.ok(bridgeEdit.rev > before.rev);

    // Exercise the actual Neovim runtime in a separate process. Its plugin
    // starts its own bridge transport, opens the shared source buffer, and
    // changes that buffer; the browser remains the observable peer.
    await transport.close();
    transport = null;
    const headless = join(repository, "editors/neovim/tests/headless.lua");
    const nvimProcess = spawn(nvim, ["--headless", "-u", "NONE", "-l", headless], {
      cwd: repository,
      env: {
        ...process.env,
        LIBREPAPER_NVIM_RUNTIME: join(repository, "editors/neovim"),
        LIBREPAPER_BRIDGE: bridge,
        LIBREPAPER_BUN: bun,
        LIBREPAPER_SERVER: deployment.base,
        LIBREPAPER_TOKEN: token,
        LIBREPAPER_NEVIM_SLUG: slug,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let nvimOutput = "";
    nvimProcess.stdout.setEncoding("utf8").on("data", (chunk) => { nvimOutput += chunk; });
    nvimProcess.stderr.setEncoding("utf8").on("data", (chunk) => { nvimOutput += chunk; });
    const exit = await new Promise((resolve, reject) => {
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
    assert.equal(exit.code, 0, `headless Neovim failed (${exit.signal}): ${nvimOutput}`);
    assert.match(nvimOutput, /headless Neovim bridge acceptance passed/);
    await until("headless Neovim edit in browser", () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('headless Neovim')"));
  } finally {
    await transport?.close().catch(() => {});
    await page?.close().catch(() => {});
    await deployment.stop();
    removeTemporary(profile);
  }
});
