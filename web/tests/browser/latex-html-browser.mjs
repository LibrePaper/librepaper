// Actual LaTeXML WASM through the application's adapter. Standalone checks
// can overlay freshly built engines; bundled application checks use the
// published mirror unchanged.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync, readdirSync, symlinkSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join, extname } from "node:path";
import { tmpdir } from "node:os";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { ephemeralMirror } from "../helpers/ephemeral-mirror.mjs";
import { postgresTestDatabase } from "../helpers/postgres-test.mjs";

const root = resolve(import.meta.dirname, "../../..");
const engineRoot = resolve(process.env.LATEXML_DIST || join(root, "../wasm-latex/wasm-build/dist"));
const mirror = resolve(process.env.MIRROR || join(root, "../wasm-latex/mirror"));
const usePublishedMirror = Boolean(process.env.LIBREPAPER_BIN) || process.env.LATEXML_USE_MIRROR === "1";
const hostedMirrorUrl = process.env.LATEXML_MIRROR_URL?.replace(/\/?$/, "/");
if (hostedMirrorUrl && !/^https:\/\//i.test(hostedMirrorUrl)) throw new Error("LATEXML_MIRROR_URL must use HTTPS");
if ((!hostedMirrorUrl && !usePublishedMirror && !existsSync(engineRoot)) || (!hostedMirrorUrl && !existsSync(mirror))) {
  console.log("latex-html-browser: no wasm-latex engine build or mirror next to this checkout; skipping (build wasm-latex, or set LATEXML_DIST and LATEXML_MIRROR_URL)");
  process.exit(0);
}
// The local mirror is served over HTTPS from a throwaway self-signed cert,
// which openssl mints; a hosted mirror needs none.
if (!hostedMirrorUrl && spawnSync("openssl", ["version"], { stdio: "ignore" }).error) {
  console.log("latex-html-browser: no openssl for the HTTPS mirror; skipping (install openssl, or set LATEXML_MIRROR_URL)");
  process.exit(0);
}
// A hosted mirror is a release URL (`<asset-mirror>latex/<id>/`); a local one is
// a directory holding exactly one `<sha256>` release directory.
const localIds = hostedMirrorUrl ? [] : readdirSync(mirror, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)).map((entry) => entry.name);
if (!hostedMirrorUrl && localIds.length !== 1) throw new Error(`expected exactly one <sha256> release directory in ${mirror}, found ${localIds.length}`);
const release = structuredClone(hostedMirrorUrl
  ? await (await fetch(new URL("release.json", hostedMirrorUrl))).json()
  : JSON.parse(readFileSync(join(mirror, localIds[0], "release.json"), "utf8")));
// Exercise the actual deployment release when checking an assembled mirror.
// Otherwise overlay freshly built artifacts for engine development.
const legacyRelease = "legacy-release";
const useMirror = Boolean(hostedMirrorUrl) || usePublishedMirror;
const engineFiles = [
  "latexml.worker.js", "latexml.js", "latexml.wasm", "kpse-resolve.js", "bundle-mode.js", "latexml.css",
  "LaTeXML.css", "LaTeXML-blue.css", "LaTeXML-marginpar.css", "LaTeXML-navbar-left.css", "LaTeXML-navbar-right.css",
  "ltx-amsart.css", "ltx-apj.css", "ltx-article.css", "ltx-book.css", "ltx-listings.css",
  "ltx-report.css", "ltx-svjour.css", "ltx-ulem.css", "latexml.build.json",
];
if (useMirror) {
  assert.ok(release.engines.latexml, "the deployment mirror must advertise LaTeXML");
} else {
  // The synthetic release lists the freshly built engine files by their bare
  // names, as a published release does: `createHtmlCompiler` requires the worker
  // to be one of `spec.files`, and every path resolves against the release
  // directory. The overlay below symlinks the engine files into that directory,
  // so this is the same layout as a published release without copying its
  // large WASM files.
  release.engines.latexml = { worker: "latexml.worker.js", files: engineFiles };
  release.files = { ...release.files, ...Object.fromEntries(engineFiles.map((name) => {
    const bytes = readFileSync(join(engineRoot, name));
    return [name, { url: name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }];
  })) };
}
const contentTypes = { ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".css": "text/css" };
let mirrorRoot = mirror;
let mirrorServer = null;
let mirrorBase = hostedMirrorUrl;
let overlay = null;
if (!hostedMirrorUrl) {
  // Keep development overlays isolated from the assembled mirror. Symlinks
  // avoid copying several gigabytes while the HTTPS server still exposes a
  // normal static mirror layout to a cross-origin browser.
  if (!useMirror) {
    overlay = mkdtempSync(join(tmpdir(), "librepaper-latexml-mirror-"));
    const overlayRelease = join(overlay, localIds[0]);
    mkdirSync(overlayRelease);
    for (const name of readdirSync(join(mirror, localIds[0]))) {
      if (name !== "release.json" && !engineFiles.includes(name)) symlinkSync(join(mirror, localIds[0], name), join(overlayRelease, name));
    }
    for (const name of engineFiles) symlinkSync(join(engineRoot, name), join(overlayRelease, name));
    writeFileSync(join(overlayRelease, "release.json"), JSON.stringify(release));
    mirrorRoot = overlay;
  }
  mirrorServer = await ephemeralMirror(mirrorRoot);
  mirrorBase = mirrorServer.latexUrl;
}
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname === "/") {
      // The adapter's modules arrive one request each, about two thousand with
      // the message catalogue, so the default 250-entry resource timing buffer
      // fills before the mirror is read and the cold-fetch check sees nothing.
      res.setHeader("content-type", "text/html");
      res.end('<!doctype html><meta charset="utf-8"><script>performance.setResourceTimingBufferSize(100000)</script><script type="module">import {compile,cancel} from "/src/lib/latex/html.js";window.compile=compile;window.cancel=cancel;</script>');
      return;
    }
    let directory, relative;
    if (pathname.startsWith("/src/")) { directory = join(root, "web/src"); relative = pathname.slice(5); }
    else { res.writeHead(404).end(); return; }
    const path = resolve(directory, relative);
    if (!path.startsWith(`${directory}/`)) { res.writeHead(403).end(); return; }
    res.setHeader("content-type", contentTypes[extname(path)] || "application/octet-stream");
    res.end(readFileSync(path));
  } catch (error) { res.writeHead(404).end(error.message); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const scratch = mkdtempSync(join(tmpdir(), "librepaper-latexml-browser-"));
const appData = join(scratch, "app-data");
mkdirSync(appData, { recursive: true });
let tab;
let app;
let postgres;
let appLog = "";

function appSession(accountId) {
  const key = Buffer.from(readFileSync(join(appData, "secrets", "session.key"), "utf8").trim(), "hex");
  const generation = "1";
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(`github|browser-test|${accountId}|${generation}||Browser Test|${expires}`).toString("base64url");
  const signature = createHmac("sha256", key).update(`session-v2\0${payload}`).digest("base64url");
  return { value: `v2.${payload}.${signature}`, generation };
}
try {
  process.env.LIBREPAPER_BROWSER_IGNORE_CERT_ERRORS = "1";
  tab = await browser(process.env.BROWSER || "chromium", join(scratch, "profile"), 19000 + Math.floor(Math.random() * 1000));
  await tab.navigate(base);
  await until("adapter ready", () => tab.evaluate("typeof window.compile === 'function'"));
  if (!useMirror) {
    // Trust only this synthetic fixture's exact bytes; the normal verifier
    // still authenticates every metadata response before parsing it.
    const fixtureDigest = createHash("sha256").update(JSON.stringify(release)).digest("hex");
    await tab.evaluate(`import("/src/lib/latex/release-auth.js").then(({_testing}) => _testing.inject({digest: ${JSON.stringify(fixtureDigest)}}))`);
  }
  const source = String.raw`\documentclass{article}
\usepackage{amsmath,graphicx}
\newcommand{\greeting}{First}
\begin{document}
\section{Browser conversion}
\greeting{} live paragraph.
\input{parts/section}
\begin{equation}\label{eq:test} y=\frac{x^2}{2}\end{equation}
See equation~\eqref{eq:test}.
\includegraphics[width=0.12\linewidth]{pixel.png}
\newcommand{\largerimage}{\includegraphics[width=0.24\linewidth]{pixel.png}}
\largerimage
\begin{minipage}{0.5\linewidth}
\includegraphics[width=0.24\linewidth]{pixel.png}
\end{minipage}
\end{document}`;
  const png = Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJXcAAAAASUVORK5CYII=", "base64"));
  async function render(text, chapter = "Included chapter content.", settings = {}, warm = false, extraTexts = {}) {
    const tree = { main: "main.tex", texts: { "main.tex": text, ...extraTexts, ...(chapter === null ? {} : { "parts/section.tex": chapter }) } };
    await tab.evaluate(`window.result = null; window.failure = null;
      window.compile({...${JSON.stringify(tree)},assets:{'pixel.png':Uint8Array.from(${JSON.stringify(png)})}}, {base:${JSON.stringify(mirrorBase)},settings:${JSON.stringify(settings)},warm:${warm}})
      .then(value=>window.result=value,error=>window.failure=error.message); true`);
    await until("LaTeXML conversion", () => tab.evaluate("window.result !== null || window.failure !== null"), 245000);
    const error = await tab.evaluate("window.failure");
    assert.equal(error, null);
    return JSON.parse(await tab.evaluate("JSON.stringify(window.result)"));
  }
  const first = await render(source);
  assert.equal(first.ok, true, first.log);
  assert.doesNotMatch(first.log || "", /no precompiled kernel dump found/, "the release must embed its kernel snapshots");
  assert.match(first.html, /First\s*(?:<[^>]+>\s*)*live paragraph/);
  assert.match(first.html, /Included chapter content/);
  assert.match(first.html, /<math\b/);
  assert.match(first.html, /data:image\/png;base64,/);
  await tab.evaluate(`(() => { const frame = document.createElement('iframe'); frame.id = 'rendered-image-check'; frame.srcdoc = ${JSON.stringify(first.html)}; document.body.append(frame); })()`);
  await until("rendered HTML image", () => tab.evaluate(`(() => { const image = document.querySelector('#rendered-image-check')?.contentDocument?.querySelector('img'); return image?.complete && image.naturalWidth > 0; })()`));
  const widths = await tab.evaluate(`Array.from(document.querySelector('#rendered-image-check').contentDocument.querySelectorAll('img.ltx_graphics')).map(image => image.getBoundingClientRect().width)`);
  assert.equal(widths.length, 3);
  assert.ok(widths[0] > 1, JSON.stringify(widths));
  assert.ok(Math.abs(widths[1] - 2 * widths[0]) <= 2, JSON.stringify(widths));
  assert.ok(Math.abs(widths[2] - widths[0]) <= 2, JSON.stringify(widths));
  assert.match(first.html, /<style\b/);
  const coldResources = await tab.evaluate("performance.getEntriesByType('resource').map(e => e.name)");
  assert.ok(coldResources.some((url) => url.startsWith(mirrorBase)), `cold HTML compile did not fetch verified assets from ${mirrorBase}`);
  assert.ok(!coldResources.some((url) => new URL(url).pathname.startsWith("/mirror/")), "HTML harness proxied compiler assets through its page origin");
  const fetched = await tab.evaluate(`performance.getEntriesByType('resource').filter(e => e.name.startsWith(${JSON.stringify(mirrorBase)})).length`);
  const second = await render(source.replace("{First}", "{Second}"));
  assert.equal(second.ok, true, second.log);
  assert.match(second.html, /Second\s*(?:<[^>]+>\s*)*live paragraph/);
  assert.doesNotMatch(second.html, /First live paragraph/);
  const warmFetched = await tab.evaluate(`performance.getEntriesByType('resource').filter(e => e.name.startsWith(${JSON.stringify(mirrorBase)})).length`);
  assert.equal(warmFetched, fetched, "warm edits reuse already downloaded packages");

  // Exercise the opt-in preview path with a stable preamble and included file.
  // The timings are reported as measurements only: WASM startup and CI load vary.
  const previewPrime = await render(source, "Included chapter content.", {}, true);
  assert.equal(previewPrime.ok, true, previewPrime.log);
  assert.match(previewPrime.html, /Included chapter content/);
  assert.match(previewPrime.html, /<math\b/);
  assert.match(previewPrime.html, /data:image\/png;base64,/);
  const warmBodyTimes = [];
  const fullConversionTimes = [];
  for (let index = 0; index < 3; index++) {
    const edited = source.replace("live paragraph", `body revision ${index} live paragraph`);
    const warmResult = await render(edited, "Included chapter content.", {}, true);
    assert.equal(warmResult.ok, true, warmResult.log);
    assert.match(warmResult.html, new RegExp(`body revision ${index} live paragraph`));
    warmBodyTimes.push(warmResult.seconds);
  }
  const changedPreamble = source.replace("\\newcommand{\\greeting}{First}", "\\newcommand{\\greeting}{Updated}");
  const changedMacro = await render(changedPreamble, "Included chapter content.", {}, true);
  assert.equal(changedMacro.ok, true, changedMacro.log);
  assert.match(changedMacro.html, /Updated\s*(?:<[^>]+>\s*)*live paragraph/);
  const changedInclude = await render(changedPreamble, "Changed included chapter content.", {}, true);
  assert.equal(changedInclude.ok, true, changedInclude.log);
  assert.match(changedInclude.html, /Changed included chapter content/);
  assert.doesNotMatch(changedInclude.html, /Included chapter content/);
  for (const chapter of ["Repeated included revision one.", "Repeated included revision two.", "Included chapter content."]) {
    const included = await render(changedPreamble, chapter, {}, true);
    assert.equal(included.ok, true, included.log);
    assert.doesNotMatch(included.log || "", /warmed preamble in/, "included body edits must reuse the preamble");
    assert.ok(included.html.includes(chapter), "included body changes and reverts use current bytes");
  }
  const manual = await render(changedPreamble, "Manual full included revision.", {}, false);
  assert.equal(manual.ok, true, manual.log);
  assert.match(manual.html, /Manual full included revision/);
  const externalPreamble = String.raw`\documentclass{article}
\input{config}
\begin{document}\externalword{} nested definition.\end{document}`;
  for (const word of ["Alpha", "Beta", "Alpha"]) {
    const external = await render(externalPreamble, null, {}, true, {
      "config.tex": String.raw`\input{nested/settings}`,
      "nested/settings.tex": `\\newcommand{\\externalword}{${word}}`,
    });
    assert.equal(external.ok, true, external.log);
    assert.match(external.log || "", /warmed preamble in/, "nested preamble input changes must rebuild");
    assert.match(external.html, new RegExp(`${word}\\s*(?:<[^>]+>\\s*)*nested definition`));
  }
  const missing = await render(changedPreamble, null, {}, true);
  assert.doesNotMatch(missing.html || "", /[Ii]ncluded chapter content/, "deleted inputs must not survive a worker reuse");
  assert.ok(!missing.ok || /section|missing|not found/i.test(missing.log), "missing input must be diagnosed");
  for (let index = 0; index < 3; index++) {
    const edited = source.replace("live paragraph", `body revision ${index} live paragraph`);
    const fullResult = await render(edited, "Included chapter content.", {}, false);
    assert.equal(fullResult.ok, true, fullResult.log);
    assert.match(fullResult.html, new RegExp(`body revision ${index} live paragraph`));
    fullConversionTimes.push(fullResult.seconds);
  }
  console.log(`latex-html-browser: repeated body edits ${warmBodyTimes.map(seconds => seconds.toFixed(2)).join(", ")}s; full conversions ${fullConversionTimes.map(seconds => seconds.toFixed(2)).join(", ")}s`);

  const bookDirectory = join(root, "web/src/templates/book/latex");
  const bookTexts = Object.fromEntries([
    "chapters/01-introduction.tex", "chapters/02-methods.tex", "chapters/03-results.tex", "chapters/appendix.tex", "references.bib",
  ].map(path => [path, readFileSync(join(bookDirectory, path), "utf8")]));
  const bookSource = readFileSync(join(bookDirectory, "main.tex"), "utf8")
    .replace("{{title}}", "Browser benchmark").replace("{{author}}", "Browser author");
  const bookPrime = await render(bookSource, null, {}, true, bookTexts);
  assert.equal(bookPrime.ok, true, bookPrime.log);
  for (const kind of ["main", "chapter"]) {
    const timings = [];
    for (let index = 0; index < 3; index++) {
      const marker = `Book ${kind} revision ${index}.`;
      const texts = { ...bookTexts };
      let main = bookSource;
      if (kind === "main") main = main.replace("This book collects", `${marker} This book collects`);
      else texts["chapters/01-introduction.tex"] += `\n${marker}\n`;
      const result = await render(main, null, {}, true, texts);
      assert.equal(result.ok, true, result.log);
      assert.ok(result.html.includes(marker), `${kind} edit must render current bytes`);
      if (kind === "chapter") assert.doesNotMatch(result.log || "", /warmed preamble in/);
      timings.push(Math.round(result.seconds * 1000));
    }
    console.log(`latex-html-browser: book ${kind} edits ${timings.join(", ")} ms`);
  }
  const mixedBody = Array.from({ length: 120 }, (_, index) =>
    `${("Mixed prose for a long document with several displayed equations. ").repeat(17)}\n\n\\[\\frac{x_${index}^2+1}{y+2}\\]\n\n`).join("");
  const longSource = `\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n${mixedBody}\nLong document final marker.\n\\end{document}`;
  await render(longSource, null, {}, true);
  const mixed = await render(longSource.replace("Mixed prose", "Edited prose"), null, {}, true);
  assert.equal(mixed.ok, true, mixed.log);
  assert.match(mixed.html, /Long document final marker/);
  console.log(`latex-html-browser: long mixed document ${Math.round(mixed.seconds * 1000)} ms`);

  console.log(`latex-html-browser: HTML, MathML, images, includes, warm edits and file deletion passed (cold ${first.seconds.toFixed(2)}s; warm ${second.seconds.toFixed(2)}s)`);

  if (legacyRelease) {
    const result = await render(source, "Included chapter content.", { release: legacyRelease });
    assert.equal(result.ok, true, "legacy release settings are ignored by the current HTML renderer");
    console.log("latex-html-browser: legacy release settings ignored by current HTML renderer");
  }
  if (process.env.LIBREPAPER_BIN) {
    postgres = postgresTestDatabase("latexml_browser");
    const port = 22000 + Math.floor(Math.random() * 1000);
    const appBase = `http://localhost:${port}`;
    const configPath = join(appData, "config.toml");
    writeFileSync(configPath, [
      "[server]", `address = "127.0.0.1:${port}"`, "",
      "[storage]", `directory = ${JSON.stringify(appData)}`, 'database_url = { env = "LIBREPAPER_DATABASE_URL" }', "fsync = false", 'object_store = "filesystem"', "",
      "[auth.github]", 'client_id = { env = "DEV_GITHUB_CLIENT_ID" }', 'client_secret = { env = "DEV_GITHUB_CLIENT_SECRET" }', 'publishers = ["*"]', "",
      "[access]", "anonymous_comments = true", "",
      "[assets]", `mirror = ${JSON.stringify(new URL("../../", mirrorBase).href)}`, "",
    ].join("\n"));
    const env = { ...process.env, LIBREPAPER_DATABASE_URL: postgres.url, DEV_GITHUB_CLIENT_ID: "test-client", DEV_GITHUB_CLIENT_SECRET: "test-secret" };
    app = spawn(resolve(process.env.LIBREPAPER_BIN), ["admin", "serve", "--config", configPath], { env, stdio: ["ignore", "ignore", "pipe"] });
    app.stderr.on("data", (bytes) => { appLog += bytes; });
    await until("app startup", async () => {
      if (app.exitCode !== null) throw new Error(appLog);
      return (await fetch(`${appBase}/api/config`)).ok;
    });
    const accountId = postgres.seedRegisteredAccount({ provider: "github", subject: "github:browser-test", handle: "browser-test", displayName: "Browser Test" });
    const session = appSession(accountId);
    await tab.setCookie("librepaper_session", session.value, appBase);
    await tab.navigate(appBase);
    await until("app page", () => tab.evaluate(`location.origin === ${JSON.stringify(appBase)} && document.readyState === 'complete'`));
    const appSource = String.raw`\documentclass{article}\begin{document}First app paragraph. $y=x^2$\end{document}`;
    const body = JSON.stringify({ title: "LaTeXML preview", source_format: "latex", source: appSource });
    const created = JSON.parse(await tab.evaluate(`(async () => {
      const response = await fetch('/api/documents', {method:'POST',headers:{'content-type':'application/json','x-librepaper-client':'1'},body:${JSON.stringify(body)}});
      return JSON.stringify({status:response.status,body:await response.json()});
    })()`));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { slug } = created.body;
    // HTML is the current default preview for LaTeX.
    await tab.resize(1300, 900);
    await tab.navigate(`${appBase}/docs/${slug}`);
    await until("initial HTML frame", () => tab.evaluate(`document.querySelector('iframe')?.src.includes('/raw/')`));
    await until("initial HTML preview", async () => (await tab.text()).includes("First app paragraph"), 245000);
    async function choose(label) {
      await tab.evaluate(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='View' && b.getClientRects().length).click()`);
      await until(`${label} menu item`, () => tab.evaluate(`Array.from(document.querySelectorAll('[role="menuitem"]')).some(e=>e.textContent.replace('✓','').trim()===${JSON.stringify(label)} && e.getClientRects().length)`));
      await tab.evaluate(`(() => {
        const item = Array.from(document.querySelectorAll('[role="menuitem"]')).find(e=>e.textContent.replace('✓','').trim()===${JSON.stringify(label)} && e.getClientRects().length);
        item.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerType:'mouse',button:0}));
        item.click();
      })()`);
    }
    for (const marker of ["Second app paragraph", "Third app paragraph"]) {
      await tab.insert(appSource.replace("First app paragraph", marker), true);
      await until(marker, async () => (await tab.text()).includes(marker), 245000);
    }
    await tab.navigate(`${appBase}/docs/${slug}`);
    await until("remembered HTML", () => tab.evaluate(`document.querySelector('iframe')?.src.includes('/raw/')`));
    await until("remembered content", async () => (await tab.text()).includes("Third app paragraph"), 245000);
    await choose("PDF");
    await until("PDF frame", () => tab.evaluate(`document.querySelector('iframe').src.includes('/pdf/')`));
    console.log("latex-html-browser: PostgreSQL document creation, successive edits, default HTML preview and PDF route switch passed");
  }
} catch (error) {
  if (appLog) console.error("Application log:\n", appLog);
  if (tab) {
    console.error("Page at failure:", await tab.evaluate("JSON.stringify({text:document.body.innerText,frames:Array.from(document.querySelectorAll('iframe')).map(f=>f.src),storage:{...localStorage}})").catch(() => "unavailable"));
  }
  throw error;
} finally {
  await tab?.close();
  app?.kill();
  postgres?.drop();
  await new Promise((done) => server.close(done));
  if (mirrorServer) {
    mirrorServer.server.closeAllConnections();
    await new Promise((done) => mirrorServer.server.close(done));
    rmSync(mirrorServer.tls, { recursive: true, force: true });
  }
  if (overlay) rmSync(overlay, { recursive: true, force: true });
  removeTemporary(scratch);
}
