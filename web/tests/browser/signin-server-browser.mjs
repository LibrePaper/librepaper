// The desktop app's sign-in page offers another server; a browser does not.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const temp = mkdtempSync(join(tmpdir(), "librepaper-signin-server-browser-"));
const entry = join(temp, "entry.js"), out = join(temp, "build");
const bodies = [];
let server, provider, tab;
try {
  writeFileSync(entry, `
    import ${JSON.stringify(join(root, "web/src/styles/app.css"))};
    import SignIn from ${JSON.stringify(join(root, "web/src/components/SignIn.svelte"))};
    import { mount } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const path = String(url);
      if (path.includes('/__lp/')) return realFetch(url, init);
      if (path === '/api/me') return Response.json({ providers: [{ id: 'github', kind: 'github', label: 'GitHub' }, { id: 'entra', kind: 'entra', label: 'Contoso' }, { id: 'oidc-keycloak', kind: 'oidc', label: 'Example SSO' }] });
      return Response.json({});
    };
    mount(SignIn, { target: document.body });
  `);
  await build({ configFile: false, root: join(root, "web"), plugins: [tailwindcss(), svelte()],
    build: { outDir: out, emptyOutDir: true, minify: false, lib: { entry, formats: ["es"], fileName: () => "check.js", cssFileName: "librepaper-web" } }, logLevel: "error" });
  const shell = (desktop) => `<!doctype html><html lang="en" data-theme="librepaper"><head><meta charset="utf-8"><link rel="stylesheet" href="/librepaper-web.css"></head>
    <body>${desktop ? '<script>window.__LIBREPAPER_DESKTOP__ = Object.freeze({ base: location.origin + "/__lp/", version: "test" })</script>' : ""}<script type="module" src="/check.js"></script></body></html>`;
  server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const path = url.pathname;
    if (path === "/" || path === "/desktop/") {
      response.setHeader("cross-origin-opener-policy", "same-origin");
      response.setHeader("content-type", "text/html");
      response.end(shell(path === "/desktop/"));
      return;
    }
    if (path === "/auth/login/github") {
      response.writeHead(302, { location: `http://127.0.0.1:${provider.address().port}/authorize` }).end();
      return;
    }
    if (path === "/__lp/shell/servers" && request.method === "GET") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ current: "https://lab.example.org", servers: ["https://lab.example.org"] }));
      return;
    }
    if (path === "/__lp/shell/server" && request.method === "POST") {
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        const body = JSON.parse(raw || "{}");
        bodies.push(body);
        response.setHeader("content-type", "application/json");
        if (body.url === "https://bad") {
          response.statusCode = 400;
          response.end(JSON.stringify({ error: "Enter the server's address, starting with https://" }));
          return;
        }
        response.statusCode = 204;
        response.end();
      });
      return;
    }
    try { response.setHeader("content-type", path.endsWith(".css") ? "text/css" : "text/javascript"); response.end(readFileSync(join(out, path.split("/").pop()))); }
    catch { response.statusCode = 404; response.end(); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  // Model a provider page on a second origin, followed by a same-tab return.
  provider = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(`<!doctype html><a id="return" href="${origin}/?returned">Continue</a>`);
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const port = 31000 + Math.floor(Math.random() * 1000);
  tab = await browser("chromium", join(temp, "profile"), port);

  const setField = (value) => tab.evaluate(`(() => {
    const input = document.querySelector('form[data-switch-server] input.input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const submitForm = () => tab.evaluate("document.querySelector('form[data-switch-server]').requestSubmit()");

  // A browser shows the providers and no way to pick a server.
  await tab.navigate(`${origin}/`);
  await until("github provider", () => tab.evaluate("Boolean(document.querySelector('a[href^=\"/auth/login/github\"]'))"));
  await until("three providers", () => tab.evaluate("document.querySelectorAll('.signin-provider').length === 3"));
  assert.equal(await tab.evaluate("Boolean(document.querySelector('a[href^=\"/auth/login/github\"]'))"), true, "GitHub links to its own sign-in");
  assert.equal(await tab.evaluate("Boolean(document.querySelector('a[href^=\"/auth/login/oidc-keycloak\"]'))"), true, "a custom provider links to its own sign-in");
  // The labels come from the server, in the order it sends them.
  assert.equal(await tab.evaluate("Array.from(document.querySelectorAll('.signin-provider'), (link) => link.textContent.trim()).join('|')"), "Continue with GitHub|Continue with Contoso|Continue with Example SSO");
  assert.equal(await tab.evaluate("Boolean(document.querySelectorAll('.signin-provider')[2].querySelector('svg'))"), true, "a custom provider gets the key icon");
  assert.equal(await tab.evaluate("Boolean(document.querySelector('.signin-server-change'))"), false, "a browser offers no server choice");

  await tab.evaluate("document.querySelector('.signin-provider').click()");
  await until("provider in the same tab", () => tab.evaluate(`location.origin === 'http://127.0.0.1:${provider.address().port}' && !!document.querySelector('#return')`));
  await tab.evaluate("document.querySelector('#return').click()");
  await until("return to the isolated app", () => tab.evaluate(`location.href === '${origin}/?returned' && !!document.querySelector('.signin-provider')`));

  // The desktop app offers the choice in the switch dialog, which always lists
  // app.librepaper.org beside the servers the shell knows.
  await tab.navigate(`${origin}/desktop/`);
  await until("server choice", () => tab.evaluate("Boolean(document.querySelector('.signin-server-change'))"));
  await tab.evaluate("document.querySelector('.signin-server-change').click()");
  await until("server list", () => tab.evaluate("document.querySelectorAll('form[data-switch-server] input[type=radio]').length === 2"));
  assert.deepEqual(await tab.evaluate("Array.from(document.querySelectorAll('form[data-switch-server] input[type=radio]'), (radio) => radio.value)"),
    ["https://lab.example.org", "https://app.librepaper.org"], "the main server is listed after the known ones");
  assert.equal(await tab.evaluate("document.querySelector('form[data-switch-server] input[type=radio]:checked').value"), "https://lab.example.org", "the current server is preselected");

  // A bad address is refused by the shell, the reason is shown, and the dialog stays open.
  await setField("https://bad");
  await submitForm();
  await until("refusal shown", () => tab.evaluate("(document.querySelector('form[data-switch-server] [role=alert]')?.textContent || '').includes('starting with https://')"));

  // Picking the main server from the list hands its address to the shell.
  await setField("");
  await tab.evaluate("document.querySelector('form[data-switch-server] input[value=\"https://app.librepaper.org\"]').click()");
  await submitForm();
  await until("server request", () => bodies.some((body) => body.url === "https://app.librepaper.org"));
  assert.deepEqual(bodies.find((body) => body.url === "https://app.librepaper.org"), { url: "https://app.librepaper.org" });
} finally {
  await tab?.close();
  provider?.close();
  server?.close();
  removeTemporary(temp);
}
console.log("signin-server-browser: the sign-in page lists the providers the server sends; the desktop sign-in page opens the server switcher, which lists app.librepaper.org; a browser does not");
