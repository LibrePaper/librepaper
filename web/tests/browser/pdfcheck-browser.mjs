// PDF/UA checks in a real browser: the pinned page.wasm loads in its worker
// through the digest check, a tagged PDF with alt text and a table header
// passes, a figure without alt text is reported as one error, the caller's
// bytes stay attached after the call, and a check with no module offered
// resolves to one warning instead of rejecting.
//
// The fixtures are Typst sources, compiled once and committed:
//   accessible.pdf: #set document(title: "T") / #set text(lang: "en") / = Heading / Some text. /
//     #figure(image("x.svg", alt: "Empty"), caption: [Cap]) /
//     #table(columns: 2, table.header[A][B], [1], [2]), compiled with `typst compile --pdf-standard ua-1`
//   missing-alt.pdf: #set document(title: "T") / #set text(lang: "en") / = Hi / #image("x.svg"),
//     compiled with plain `typst compile`
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";
import { removeTemporary, stopBrowserProcess } from "../helpers/browser-driver.mjs";

const root = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const wasmPath = join(root, "web/wasm/page.wasm");
if (!existsSync(wasmPath)) {
  console.log("pdfcheck-browser: web/wasm/page.wasm missing, skipped");
  process.exit(0);
}
const temporary = mkdtempSync(join(tmpdir(), "librepaper-pdfcheck-check-"));
const output = join(temporary, "build"), profile = join(temporary, "chrome"), entry = join(temporary, "entry.js");
const port = 23000 + Math.floor(Math.random() * 1000);
const fixtures = join(root, "web/tests/fixtures/pdfcheck");
// The worker checks the module against the digest in its URL, as the mirror lays it out.
const pageBytes = readFileSync(wasmPath);
const pageUrl = `/wasm/${createHash("sha256").update(pageBytes).digest("hex")}/page.wasm`;
const imports = (path) => JSON.stringify(join(root, path));
writeFileSync(entry, [
  "import { checkPdf } from " + imports("web/src/lib/pdfcheck/client.js") + ";",
  `globalThis.LIBREPAPER_MODULES = { page: ${JSON.stringify(pageUrl)} };`,
  "const fixture = async (name) => new Uint8Array(await (await fetch('/fixtures/' + name)).arrayBuffer());",
  "window.check = async (name, format = 'pdf') => { const bytes = await fixture(name); const before = bytes.byteLength; const diagnostics = await checkPdf(bytes, { format }); return { diagnostics, before, after: bytes.byteLength }; };",
  "window.unsetPageModule = () => { delete globalThis.LIBREPAPER_MODULES.page; return true; };",
].join("\n"));
let server, browser, socket;
try {
  await build({ configFile: false, root: join(root, "web"), plugins: [svelte()], logLevel: "error", build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "pdfcheck-check.js" } } });
  server = createServer((request, response) => {
    if (request.url === pageUrl) { response.setHeader("Content-Type", "application/wasm"); response.end(pageBytes); return; }
    const pdf = request.url.startsWith("/fixtures/") ? join(fixtures, request.url.slice("/fixtures/".length)) : null;
    if (pdf && existsSync(pdf)) { response.setHeader("Content-Type", "application/pdf"); response.end(readFileSync(pdf)); return; }
    const file = join(output, request.url.slice(1));
    if (request.url !== "/" && existsSync(file)) { response.setHeader("Content-Type", "text/javascript"); response.end(readFileSync(file)); }
    else { response.setHeader("Content-Type", "text/html"); response.end("<body><script type=\"module\" src=\"/pdfcheck-check.js\"></script></body>"); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const httpPort = server.address().port;
  browser = spawn(requireChromiumExecutable(), ["--headless=new", "--no-sandbox", "--disable-gpu", "--user-data-dir=" + profile, "--remote-debugging-port=" + port, "about:blank"], { stdio: "ignore", detached: true });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let info;
  for (let attempt = 0; attempt < 100; attempt++) { try { info = await fetch("http://127.0.0.1:" + port + "/json").then((r) => r.json()); break; } catch { await wait(50); } }
  const page = info?.find((target) => target.type === "page");
  if (!page) throw new Error("Chromium did not expose a page target");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0; const pending = new Map();
  socket.addEventListener("message", (event) => { const message = JSON.parse(event.data); const resolve = pending.get(message.id); if (resolve) { pending.delete(message.id); resolve(message); } });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const message = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (message.result?.exceptionDetails) throw new Error(JSON.stringify(message.result.exceptionDetails)); return message.result.result.value; };
  const until = async (expression, ok, attempts = 600) => { let value; for (let attempt = 0; attempt < attempts; attempt++) { value = await evaluate(expression); if (ok(value)) return value; await wait(50); } return value; };
  await send("Page.navigate", { url: "http://127.0.0.1:" + httpPort + "/" });
  await until("typeof check === 'function'", Boolean, 100);

  // The worker starts, fetches page.wasm, and checks it by digest on the first call.
  const accessible = await evaluate("check('accessible.pdf')");
  assert.deepEqual(accessible.diagnostics, [], "a tagged PDF/UA PDF with alt text and a table header has no failures");
  console.log("pdfcheck-browser: accessible.pdf resolves to no diagnostics");

  const missing = await evaluate("check('missing-alt.pdf', 'typst')");
  assert.equal(missing.diagnostics.length, 1, "a figure without alt text is one diagnostic: " + JSON.stringify(missing.diagnostics));
  assert.equal(missing.diagnostics[0].severity, "error");
  assert.match(missing.diagnostics[0].details[0].message, /Figure/, "the technical detail names the figure");
  assert.match(missing.diagnostics[0].details[0].message, /\/Alt/, "the technical detail names the missing /Alt");
  assert.equal(missing.diagnostics[0].accessibility, true);
  assert.equal(missing.diagnostics[0].details[0].rule, "ISO 14289-1:2014:7.3:1");
  assert.ok(missing.diagnostics[0].hints.some((hint) => /alt:/i.test(hint)));
  console.log("pdfcheck-browser: missing-alt.pdf reports one error for the figure without /Alt");

  assert.equal(missing.after, missing.before, "the caller's bytes are not detached by checkPdf");
  assert.equal(accessible.after, accessible.before, "the caller's bytes are not detached by checkPdf");
  console.log("pdfcheck-browser: the caller's bytes stay attached after the check");

  // With no module offered, the check resolves to a warning instead of rejecting.
  assert.equal(await evaluate("unsetPageModule()"), true);
  const unavailable = await evaluate("check('accessible.pdf')");
  assert.equal(unavailable.diagnostics.length, 1, "a check with no module is one diagnostic: " + JSON.stringify(unavailable.diagnostics));
  assert.equal(unavailable.diagnostics[0].severity, "warning");
  console.log("pdfcheck-browser: with no page module offered, the check resolves to one warning");
} finally { socket?.close(); await stopBrowserProcess(browser); server?.close(); removeTemporary(temporary); }
