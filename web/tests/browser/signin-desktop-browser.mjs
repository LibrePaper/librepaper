// Desktop sign-in goes through the system browser: the page asks the shell, waits, takes a pasted code, and the browser's hand-off page shows the code.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, pause, until, removeTemporary } from "../helpers/browser-driver.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-signin-desktop-browser-"));
const entry = join(temp, "entry.js"), out = join(temp, "build");
const requests = [];
const providerSets = {
  one: [{ id: "github", kind: "github", label: "GitHub" }],
  two: [{ id: "github", kind: "github", label: "GitHub" }, { id: "oidc-x", kind: "oidc", label: "Example SSO" }],
};
let shellMissing = false;
let attemptFails = false;
let openExpired = false;
let server, tab;
try {
  writeFileSync(entry, `
    import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
    import SignIn from ${JSON.stringify(join(root, "web/src/components/SignIn.svelte"))};
    import { mount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const path = String(url);
      if (path.includes('/__lp/') || path === '/api/auth/desktop/attempt') return realFetch(url, init);
      if (path === '/api/me') return Response.json({ providers: window.__providers });
      return Response.json({});
    };
    mount(SignIn, { target: document.body });
  `);
  await build({ configFile: false, root: join(root, "web"), plugins: [tailwindcss(), svelte()],
    build: { outDir: out, emptyOutDir: true, minify: false, lib: { entry, formats: ["es"], fileName: () => "check.js", cssFileName: "librepaper-web" } }, logLevel: "error" });
  const shell = (desktop, providers) => `<!doctype html><html lang="en" data-theme="librepaper"><head><meta charset="utf-8"><link rel="stylesheet" href="/librepaper-web.css"></head>
    <body>${desktop ? '<script>window.__LIBREPAPER_DESKTOP__ = Object.freeze({ base: location.origin + "/__lp/", version: "test" })</script>' : ""}<script>window.__providers = ${JSON.stringify(providers)}</script><script type="module" src="/check.js"></script></body></html>`;
  server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const path = url.pathname;
    const reply = (status) => { response.statusCode = status; response.end(); };
    if (path === "/auth/login" || path === "/auth/desktop/done") {
      response.setHeader("content-type", "text/html");
      response.setHeader("cross-origin-opener-policy", "same-origin");
      response.end(shell(url.searchParams.get("app") === "1", providerSets[url.searchParams.get("providers")] ?? []));
      return;
    }
    if (path === "/auth/login/github") {
      response.setHeader("content-type", "text/html");
      response.end('<!doctype html><p id="provider">provider</p>');
      return;
    }
    if (path.startsWith("/__lp/shell/") || path === "/api/auth/desktop/attempt") {
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        const body = raw ? JSON.parse(raw) : null;
        const client = request.headers["x-librepaper-client"];
        requests.push({ method: request.method, path, body, ...(path === "/api/auth/desktop/attempt" ? { client } : {}) });
        if (path === "/api/auth/desktop/attempt" && request.method === "POST") reply(attemptFails || client !== "shell" ? 403 : 204);
        else if (path === "/__lp/shell/sign-in" && request.method === "POST") {
          if (shellMissing) reply(404);
          else {
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ challenge: "d".repeat(64) }));
          }
        }
        else if (path === "/__lp/shell/sign-in/open" && request.method === "POST") reply(openExpired ? 409 : 204);
        else if (path === "/__lp/shell/sign-in/cancel" && request.method === "POST") reply(204);
        else if (path === "/__lp/shell/sign-in/finish" && request.method === "POST") {
          reply(body?.code === "a".repeat(64) ? 204 : body?.code === "b".repeat(64) ? 409 : body?.code === "e".repeat(64) ? 500 : 400);
        } else reply(404);
      });
      return;
    }
    try { response.setHeader("content-type", path.endsWith(".css") ? "text/css" : "text/javascript"); response.end(readFileSync(join(out, path.split("/").pop()))); }
    catch { reply(404); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const port = 31000 + Math.floor(Math.random() * 1000);
  tab = await browser("chromium", join(temp, "profile"), port);

  const hasLinks = () => tab.evaluate("document.querySelectorAll('a.signin-provider[href^=\"/auth/login/\"]').length > 0");
  const clickGithub = () => tab.evaluate("document.querySelector('a.signin-provider[href^=\"/auth/login/github\"]').click()");
  const waiting = () => tab.evaluate("document.body.textContent.includes('Continue in your browser')");
  const alertText = () => tab.evaluate("document.querySelector('[role=alert]')?.textContent.trim() ?? ''");
  const pathname = () => tab.evaluate("location.pathname");
  const pasteCode = (value) => tab.evaluate(`(() => {
    const input = document.querySelector('#signin-finish-code');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.form.requestSubmit();
  })()`);
  const startWaiting = async () => {
    await tab.navigate(`${origin}/auth/login?app=1&providers=two&next=%2Fdocs`);
    await until("provider links", hasLinks);
    await clickGithub();
    await until("waiting state", waiting);
  };
  const signedIn = "document.body.textContent.includes(\"You're signed in\")";

  // 1. The desktop app asks the shell to open the browser, then waits.
  requests.length = 0;
  await startWaiting();
  assert.deepEqual(requests, [
    { method: "POST", path: "/__lp/shell/sign-in", body: { provider: "github", next: "/docs" } },
    { method: "POST", path: "/api/auth/desktop/attempt", body: { challenge: "d".repeat(64) }, client: "shell" },
    { method: "POST", path: "/__lp/shell/sign-in/open", body: null },
  ], "the provider is started, registered with the server, then the browser opens, in that order");
  assert.equal(await hasLinks(), false, "no provider links remain while waiting");

  // 2. A pasted code is trimmed and lowercased before it is sent to the shell.
  requests.length = 0;
  await pasteCode(`  ${"A".repeat(64)} `);
  await until("finish request", () => requests.some((request) => request.path === "/__lp/shell/sign-in/finish"));
  assert.deepEqual(requests.find((request) => request.path === "/__lp/shell/sign-in/finish"), { method: "POST", path: "/__lp/shell/sign-in/finish", body: { code: "a".repeat(64) } });

  // 3. A code the shell no longer knows ends the wait and brings the providers back.
  requests.length = 0;
  await startWaiting();
  await pasteCode("b".repeat(64));
  await until("expired message", () => alertText().then((text) => text === "That sign-in has expired. Start again."));
  await until("provider links back", hasLinks);
  assert.equal(await waiting(), false, "the waiting state ends after an expired code");

  // 4. A malformed code is refused here and never sent.
  requests.length = 0;
  await startWaiting();
  await pasteCode("xyz");
  await until("invalid message", () => alertText().then((text) => text === "That code is not valid."));
  assert.equal(requests.filter((request) => request.path === "/__lp/shell/sign-in/finish").length, 0, "a malformed code is not sent to the shell");

  // 5. Cancel tells the shell and shows the providers again.
  requests.length = 0;
  await startWaiting();
  await tab.evaluate("document.querySelector('.signin-text-button').click()");
  await until("provider links back after cancel", hasLinks);
  assert.deepEqual(requests.filter((request) => request.path === "/__lp/shell/sign-in/cancel"), [{ method: "POST", path: "/__lp/shell/sign-in/cancel", body: null }], "cancel reaches the shell");

  // 6. An older app without the shell route falls back to signing in inside this window.
  requests.length = 0;
  shellMissing = true;
  await tab.navigate(`${origin}/auth/login?app=1&providers=two&next=%2Fdocs`);
  await until("provider links", hasLinks);
  await clickGithub();
  await until("fallback navigation", () => pathname().then((path) => path === "/auth/login/github"));
  assert.equal(await tab.evaluate("location.search"), "?next=%2Fdocs", "the fallback keeps the next address");
  shellMissing = false;

  // 7. The desktop app never leaves the page by itself, even with one provider.
  await tab.navigate(`${origin}/auth/login?app=1&providers=one`);
  await until("provider link", hasLinks);
  await pause(1000);
  assert.equal(await pathname(), "/auth/login", "the desktop app waits for a click");
  assert.equal(await hasLinks(), true, "the provider link is still shown");

  // 8. A browser with one provider goes straight to it. The page leaves before
  // its own load would be reported, so the navigation starts from the page.
  await tab.evaluate(`location.href = ${JSON.stringify(`${origin}/auth/login?providers=one&next=%2Fdocs`)}`);
  await until("provider sign-in", () => pathname().then((path) => path === "/auth/login/github"));
  assert.equal(await tab.evaluate("location.search"), "?next=%2Fdocs", "the browser keeps the next address");

  // 9. Signing out stays on the page, even with one provider.
  await tab.navigate(`${origin}/auth/login?providers=one&signed_out=1`);
  await until("signed out message", () => tab.evaluate("document.body.textContent.includes('You are signed out.')"));
  await pause(1000);
  assert.equal(await pathname(), "/auth/login", "a signed-out browser stays on the sign-in page");

  // 10. The hand-off page shows the code and the app link, and no providers.
  const code = "c".repeat(64);
  const attempt = "f".repeat(64);
  await tab.navigate(`${origin}/auth/desktop/done?providers=two&code=${code}&attempt=${attempt}`);
  await until("hand-off", () => tab.evaluate(signedIn));
  assert.equal(await tab.evaluate("document.querySelector('#signin-handoff-code').readOnly"), true, "the code field is readonly");
  assert.equal(await tab.evaluate("document.querySelector('#signin-handoff-code').value"), code, "the code field shows the code");
  const appLink = await tab.evaluate("document.querySelector('a[href^=\"librepaper://\"]').getAttribute('href')");
  assert.equal(appLink, `librepaper://signin?origin=${encodeURIComponent(origin)}&code=${code}&attempt=${attempt}`, "the app link carries the origin, code and attempt");
  assert.ok(appLink.includes(`&attempt=${"f".repeat(64)}`), "the app link carries the attempt");
  assert.equal(await hasLinks(), false, "the hand-off page shows no provider links");
  await pause(500);
  assert.equal(await pathname(), "/auth/desktop/done", "the hand-off page stays put");

  // The hand-off needs the attempt as well as the code: without it, the choices are shown.
  await tab.navigate(`${origin}/auth/desktop/done?providers=two&code=${code}`);
  await until("provider links", hasLinks);
  assert.equal(await tab.evaluate(signedIn), false, "a code without an attempt shows no hand-off");

  // 11. A malformed code is not shown; the sign-in choices are.
  await tab.navigate(`${origin}/auth/desktop/done?providers=two&code=nothex`);
  await until("provider links", hasLinks);
  assert.equal(await tab.evaluate(signedIn), false, "a malformed code shows no hand-off");

  // 12. When the server refuses the attempt, the browser never opens and the providers stay.
  requests.length = 0;
  attemptFails = true;
  await tab.navigate(`${origin}/auth/login?app=1&providers=two&next=%2Fdocs`);
  await until("provider links", hasLinks);
  await clickGithub();
  await until("could not reach message", () => alertText().then((text) => text === "Could not reach the app. Try again."));
  assert.equal(await hasLinks(), true, "the provider links stay after a refused attempt");
  await pause(300);
  assert.equal(requests.filter((request) => request.path === "/__lp/shell/sign-in/open").length, 0, "the browser does not open after a refused attempt");
  attemptFails = false;

  // 13. In the waiting state, "Open the browser again" only reopens the browser.
  await startWaiting();
  requests.length = 0;
  await tab.evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Open the browser again').click()");
  await until("browser reopened", () => requests.some((request) => request.path === "/__lp/shell/sign-in/open"));
  await pause(300);
  assert.deepEqual(requests, [{ method: "POST", path: "/__lp/shell/sign-in/open", body: null }], "reopening sends only the open request");
  assert.equal(await waiting(), true, "the waiting state stays after reopening");

  // 14. A code the shell cannot finish shows the could-not-reach message, and the paste input is usable again.
  requests.length = 0;
  await pasteCode("e".repeat(64));
  await until("could not reach message", () => alertText().then((text) => text === "Could not reach the app. Try again."));
  assert.equal(await tab.evaluate("document.querySelector('#signin-finish-code').disabled"), false, "the paste input is enabled again");

  // 15. Reopening an expired sign-in ends the wait and brings the providers back.
  await startWaiting();
  openExpired = true;
  await tab.evaluate("[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Open the browser again').click()");
  await until("expired message", () => alertText().then((text) => text === "That sign-in has expired. Start again."));
  await until("provider links back after expiry", hasLinks);
  assert.equal(await waiting(), false, "the waiting state ends when the reopened sign-in has expired");
  openExpired = false;
} finally {
  await tab?.close();
  server?.close();
  removeTemporary(temp);
}
console.log("signin-desktop-browser: the desktop sign-in page hands off to the system browser, takes a pasted code, and falls back to the old app; a browser goes straight to a lone provider; the hand-off page shows the code");
