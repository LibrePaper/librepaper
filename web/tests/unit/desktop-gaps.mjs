import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as client from "../../src/lib/desktop/client.js";

const BASE = "lp-local://localhost/";
const LOCAL = `${BASE}librepaper/local/`;
const ORIGIN = "https://campus.example";
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalFetch = globalThis.fetch;

afterEach(() => {
  client._testing.reset();
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else delete globalThis.window;
});

function desktop(fetch) {
  globalThis.window = {
    __LIBREPAPER_DESKTOP__: { base: BASE, version: "3.5.0", protocol: { oldest: 3, current: "3.5.0" } },
  };
  globalThis.fetch = fetch;
  client._testing.inject({ fetch, location: () => new URL(`${ORIGIN}/docs/paper`) });
}

test("assistant renewal sends the replacement grant for the existing conversation", async () => {
  const link = `${ORIGIN}/docs/paper`;
  desktop(async (url, init) => {
    assert.equal(url, `${LOCAL}assistant/renew`);
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), {
      link, conversation: "review-1", agent_token: "replacement-grant",
    });
    return Response.json({ running: true });
  });
  assert.deepEqual(await client.renewAssistant({
    link, conversation: "review-1", agentToken: "replacement-grant",
  }), { running: true });
});

test("assistant status accepts a conversation with no attached runner", async () => {
  const link = `${ORIGIN}/docs/paper`;
  desktop(async (url, init) => {
    assert.equal(url, `${LOCAL}assistant/status`);
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { link, conversation: "review-2" });
    return Response.json({ running: false });
  });
  assert.deepEqual(await client.assistantStatus({ link, conversation: "review-2" }), { running: false });
});

test("backup authorization ignores completion after the account changes in flight", async () => {
  let current = true;
  let complete;
  const completionRequested = Promise.withResolvers();
  desktop(async (url, init) => {
    if (url === `${LOCAL}backups/authorize`) {
      return Response.json({ user_code: "ABCD-EFGH", authorization_id: "auth-1" });
    }
    assert.equal(url, `${LOCAL}backups/authorize/complete`);
    assert.deepEqual(JSON.parse(init.body), { account_id: "account-a", authorization_id: "auth-1" });
    return new Promise((resolve) => {
      complete = resolve;
      completionRequested.resolve();
    });
  });
  const result = client.authorizeBackups("account-a", async () => {}, () => current);
  const rejected = assert.rejects(result, { name: "Canceled" });
  await Promise.race([completionRequested.promise, result]);
  current = false;
  complete(Response.json({ authorized: true }));
  await rejected;
});

test("backup scheduling persists the account and interval when turned off", async () => {
  desktop(async (url, init) => {
    assert.equal(url, `${LOCAL}backups`);
    assert.equal(init.method, "PUT");
    assert.deepEqual(JSON.parse(init.body), {
      account_id: "account-a", enabled: false, frequency_minutes: 60,
    });
    return Response.json({ enabled: false, frequency_minutes: 60 });
  });
  assert.deepEqual(await client.updateBackups("account-a", { enabled: false, frequency_minutes: 60 }), {
    enabled: false, frequency_minutes: 60,
  });
});

test("a failed rescan preserves cached tools until invalidation fetches them again", async () => {
  const calls = [];
  const previous = { renderers: { "quarto.html": { found: true } } };
  const refreshed = { renderers: { "quarto.html": { found: false } } };
  desktop(async (url, init) => {
    calls.push([init.method, url]);
    if (calls.length === 2) return Response.json({ error: "Service offline" }, { status: 502 });
    return Response.json(calls.length === 1 ? previous : refreshed);
  });
  assert.deepEqual(await client.capabilities(), previous);
  await assert.rejects(client.capabilities({ rescan: true }), { name: "Unreachable" });
  assert.deepEqual(await client.capabilities(), previous);
  client.forgetCapabilities();
  assert.deepEqual(await client.capabilities(), refreshed);
  assert.deepEqual(calls, [
    ["GET", `${LOCAL}capabilities`],
    ["POST", `${LOCAL}capabilities/rescan`],
    ["GET", `${LOCAL}capabilities`],
  ]);
});

test("the server chooser falls back to the page origin when the shell route is unavailable", async () => {
  desktop(async (url) => {
    assert.equal(url, `${BASE}shell/servers`);
    return new Response(null, { status: 404 });
  });
  assert.deepEqual(await client.listServers(), {
    current: ORIGIN, servers: [ORIGIN, "https://app.librepaper.org"],
  });
});

test("the server chooser keeps configured servers and offers the default once", async () => {
  desktop(async () => Response.json({
    current: ORIGIN, servers: [ORIGIN, "", null, ORIGIN, "https://app.librepaper.org"],
  }));
  assert.deepEqual(await client.listServers(), {
    current: ORIGIN, servers: [ORIGIN, "https://app.librepaper.org"],
  });
});

test("an unavailable native updater falls back to downloading", async () => {
  const calls = [];
  desktop(async (url, init) => {
    calls.push([url, init.method]);
    return new Response("Update service unavailable", { status: 503 });
  });
  assert.equal(await client.checkForUpdate(), "download");
  assert.deepEqual(calls, [[`${BASE}shell/check-update`, "POST"]]);
});

test("the Run directory reports only usable figure paths", async () => {
  desktop(async (url, init) => {
    assert.equal(url, `${LOCAL}run-directory/has`);
    assert.equal(init.method, "POST");
    assert.deepEqual(JSON.parse(init.body), { project: "paper", paths: ["figures/sales.png", "draft.png"] });
    return Response.json({ present: ["figures/sales.png", null] });
  });
  assert.deepEqual(await client.runDirectoryHas("paper", ["figures/sales.png", "draft.png"]), ["figures/sales.png"]);
});

test("a duplicate path across text and assets prevents render submission", async () => {
  const calls = [];
  desktop(async (url) => { calls.push(url); });
  await assert.rejects(client.runRender({
    tree: { main: "chapter/main.tex", texts: { "chapter/main.tex": "text" }, assets: { "chapter\\main.tex": new Uint8Array() } },
    format: "latex",
    output: "pdf",
  }), /duplicate project path: chapter\/main\.tex/);
  assert.deepEqual(calls, []);
});
