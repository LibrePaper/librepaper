// Real Reader Visual review workflow across the supported source formats.
// Requires a built server binary, Chromium, a disposable PostgreSQL URL, and
// the local LaTeX mirror (or MIRROR pointing at it).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../helpers/ephemeral-mirror.mjs";
import { deploymentBinary, sessionCookie, startDeployment, until } from "../helpers/deployment.mjs";
import { publishWriting } from "../../../tools/pm/writing-fixtures.mjs";
import { checkWritingPeer } from "../../../tools/pm/writing-peer.mjs";
import { checkWriting } from "../../../tools/pm/writing-session.mjs";
import { checkReaderComments } from "../../../tools/pm/reader-comments.mjs";
import { checkMobile } from "../../../tools/pm/reader-mobile.mjs";
import { checkIncluded } from "../../../tools/pm/reader-include.mjs";
import { checkAdjacent } from "../../../tools/pm/review-adjacent.mjs";
import { checkRemoteReviewAnchor, checkDeletedReviewAnchor } from "../../../tools/pm/review-gap-browser.mjs";
import { checkReaderStale } from "../../../tools/pm/reader-stale.mjs";
import { checkReaderSync } from "../../../tools/pm/reader-sync.mjs";
import { checkLinked, linkedSource } from "../../../tools/pm/reader-linked.mjs";
import { checkReaderReview } from "../../../tools/pm/reader-review.mjs";
import { checkReaderTracking } from "../../../tools/pm/reader-tracking.mjs";
import { checkReaderPeer } from "../../../tools/pm/reader-peer.mjs";
import { checkReaderSuggest } from "../../../tools/pm/reader-suggest.mjs";
import { checkV2Orphans } from "../../../tools/pm/v2-orphans-browser.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const binary = process.argv[2] || deploymentBinary();
const mirrorInput = process.argv[3] || process.env.MIRROR || join(root, "../wasm-latex/mirror");
const allFormats = ["latex", "typst", "markdown", "quarto", "html", "org"];
const formats = process.env.LIBREPAPER_E2E_FORMATS
  ? process.env.LIBREPAPER_E2E_FORMATS.split(",").map(format => format.trim()).filter(Boolean)
  : allFormats;
assert.ok(formats.length > 0 && formats.every(format => allFormats.includes(format)), `LIBREPAPER_E2E_FORMATS must be a comma-separated subset of ${allFormats.join(", ")}`);
let mirror = null;
let deployment = null;
let browser = null;

function sourceFor(format, {structured = false} = {}) {
  const list = structured
    ? (format === "latex"
      ? "\\begin{itemize}\n\\item Structured list sentence.\n\\end{itemize}\n"
      : "- Structured list sentence.\n")
    : "";
  if (format === "latex") return String.raw`\documentclass{article}
\begin{document}
\section{Review}

The first paragraph.

A second paragraph.
${structured ? `\n${list}` : ""}\end{document}
`;
  if (format === "html") return "<h1>Review</h1>\n<p>The first paragraph.</p>\n<p>A second paragraph.</p>\n" +
    (structured ? "<ul><li>Structured list sentence.</li></ul>\n" : "");
  const listGap = structured ? "\n" : "";
  if (format === "org") return `* Review\n\nThe first paragraph.\n\nA second paragraph.\n${listGap}${list}`;
  if (format === "typst") return `= Review\n\nThe first paragraph.\n\nA second paragraph.\n${listGap}${list}`;
  if (format === "quarto") return `---\ntitle: Visual review\nformat: html\n---\n\n# Review\n\nThe first paragraph.\n\nA second paragraph.\n${listGap}${list}`;
  return `# Review\n\nThe first paragraph.\n\nA second paragraph.\n${listGap}${list}`;
}

try {
  const mirrorUrl = /^https:\/\//i.test(mirrorInput)
    ? mirrorInput.replace(/\/?$/, "/")
    : (mirror = await ephemeralMirror(mirrorInput)).latexUrl;
  const assetMirror = new URL("../../", mirrorUrl).href;
  deployment = await startDeployment({
    label: "visual_review_browser",
    binary,
    handle: "visual-reviewer",
    name: "Visual Reviewer",
    // Reviewing all six formats publishes more than the default 30 projects per hour.
    advanced: `[assets]\nmirror = ${JSON.stringify(assetMirror)}\n\n[limits]\npublisher_uploads_per_hour = 100\n`,
  });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}`);

  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, ignoreHTTPSErrors: true });
  await context.addInitScript(() => localStorage.setItem("librepaper-editor-visual", "true"));
  await context.addCookies([{
    name: "librepaper_session",
    value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  const page = await context.newPage();
  const peerId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: "github:visual-review-peer", handle: "visual-review-peer", displayName: "Visual Review Peer",
  });
  const peerCookie = sessionCookie({
    dataDirectory: deployment.data, accountId: peerId, handle: "visual-review-peer", name: "Visual Review Peer",
  });
  const peerContext = await browser.newContext({ viewport: { width: 1500, height: 1000 }, ignoreHTTPSErrors: true });
  await peerContext.addInitScript(() => localStorage.setItem("librepaper-editor-visual", "true"));
  await peerContext.addCookies([{ name: "librepaper_session", value: peerCookie.slice(peerCookie.indexOf("=") + 1), url: deployment.browserBase }]);
  const peer = await peerContext.newPage();
  const peerErrors = [];
  peer.on("pageerror", error => peerErrors.push(error.message));
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const wasmDirectory = join(root, "web/wasm");
  const serveWasm = async route => {
    const path = new URL(route.request().url()).pathname;
    // Bundled Visual compilers must use the exact binaries from this build.
    if (path.startsWith("/assets/")) return route.continue();
    const name = basename(path);
    const file = join(wasmDirectory, name);
    if (!existsSync(file)) return route.continue();
    return route.fulfill({
      status: 200,
      contentType: "application/wasm",
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(file),
    });
  };
  await page.route("**/*.wasm", serveWasm);
  await peer.route("**/*.wasm", serveWasm);

  async function share(slug, role) {
    const response = await fetch(new URL(`/api/documents/${slug}/share`, deployment.base), {
      method: "POST",
      headers: { "content-type": "application/json", cookie: deployment.cookie, "x-librepaper-client": "1" },
      body: JSON.stringify({ create: { kind: "link", role, name: "Review peer", until: "1d" } }),
    });
    const body = await response.json();
    assert.ok(response.ok, `share ${role}: ${response.status} ${JSON.stringify(body)}`);
    const url = new URL(body.created.url, deployment.browserBase);
    return new URL(url.pathname + url.search + url.hash, deployment.browserBase).href;
  }

  async function snapshot(slug) {
    const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
      headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
    });
    const body = await response.json();
    assert.ok(response.ok, `snapshot ${slug}: ${response.status} ${JSON.stringify(body)}`);
    return body.texts || {};
  }

  for (const format of formats) {
    const requireVisual = async (...clients) => {
      const selector = ".pm-paper .compiler-visual[aria-readonly=false]";
      for (const client of clients) {
        // A newly opened project may restore the account's Source preference.
        const visual = client.locator('.editor-mode-picker button[data-mode="visual"]:visible');
        await visual.waitFor({ state: "visible", timeout: 60000 });
        if (await visual.getAttribute("aria-pressed") !== "true") await visual.click();
        await client.locator(selector).waitFor({ state: "visible", timeout: 60000 });
      }
    };

    async function checkSuggestions() {
      const suggestion = await deployment.publish({ title: `Visual suggestion ${format}`, source_format: format, source: sourceFor(format, {structured: true}) });
      const suggestUrl = await share(suggestion.slug, "suggest");
      await page.goto(new URL(`/docs/${suggestion.slug}`, deployment.browserBase).href);
      await peer.goto(suggestUrl);
      await requireVisual(page, peer);
      await checkReaderSuggest(page, peer, format);
      await requireVisual(page, peer);
    }

    const trackingOnly = process.env.LIBREPAPER_TRACKING_ONLY === "1";
    if (trackingOnly || format === "html" || format === "org") {
      const source = sourceFor(format);
      const paper = await deployment.publish({ title: `Visual tracking ${format}`, source_format: format, source });
      await page.goto(new URL(`/docs/${paper.slug}`, deployment.browserBase).href);
      await requireVisual(page);
      await checkReaderTracking(page, format, "A second paragraph.");
      await until(`${format} tracked accept and reject persist`, async () =>
        Object.values(await snapshot(paper.slug)).includes(source.replace("A second paragraph.", "A second paragraph. Accepted")), 60000);
      console.log(format, "tracked accept and reject passed");
      if (!trackingOnly) {
        await checkSuggestions();
        console.log(format, "suggestions passed");
      }
      continue;
    }
    if (process.env.LIBREPAPER_PM_V2_ORPHANS === "1") {
      const paper = await deployment.publish({ title: `V2 review ${format}`, source_format: format, source: sourceFor(format) });
      await page.goto(new URL(`/docs/${paper.slug}`, deployment.browserBase).href);
      await requireVisual(page);
      await checkV2Orphans(page);
      console.log(format, "V2 orphan review passed");
      continue;
    }
    if (process.env.LIBREPAPER_PM_STALE_PREVIEW === "1") {
      await checkReaderStale(page, deployment, format, async (slug, expected) => {
        await until(`${format} stale preview source`, async () => Object.values(await snapshot(slug)).some(text => text === expected));
      });
      console.log(format, "stale preview passed");
      continue;
    }
    const nativeWriting = format === "latex" || format === "typst";
    const prose = "# Background\n\nThis section provides context for the study.\n\n# Identification\n\nSuppose that $X$ is observed.\n";
    const project = nativeWriting ? await publishWriting(deployment, format, format === "typst" ? "protected-peer" : "custom")
      : await deployment.publish({ title: "Collaborative writing", source_format: format, source: prose });
    await page.goto(new URL(`/docs/${project.slug}`, deployment.browserBase).href);
    await peer.goto(await share(project.slug, "editor"));
    await requireVisual(page, peer);
    await checkWritingPeer(page, peer, nativeWriting ? project.source : prose, format, async () => {
      const texts = await snapshot(project.slug);
      return nativeWriting ? texts[format === "latex" ? "main.tex" : "main.typ"]
        : Object.values(texts).find(text => text.includes("This section provides context"));
    });
    await requireVisual(page, peer);
    console.log(format, "peer writing passed");
    if (nativeWriting) await checkWriting(page, deployment, format, snapshot);
    await checkReaderComments(page, deployment, format);
    await requireVisual(page);
    console.log(format, "hidden comments passed");
    if (nativeWriting) {
      await checkIncluded(page, deployment, format);
      await requireVisual(page);
      console.log(format, "included file passed");
    }
    const navigation = await deployment.publish({title: `Navigation ${format}`, source_format: format, source: linkedSource(format)});
    await page.goto(new URL(`/docs/${navigation.slug}`, deployment.browserBase).href);
    await requireVisual(page);
    await checkLinked(page, format);
    await requireVisual(page);
    await checkMobile(page, format);
    await requireVisual(page);
    console.log(format, "linked navigation passed");
    const document = await deployment.publish({ title: `Visual review ${format}`, source_format: format, source: sourceFor(format) });
    const editorUrl = await share(document.slug, "editor");
    await page.goto(new URL(`/docs/${document.slug}`, deployment.browserBase).href);
    await requireVisual(page);
    await checkReaderSync(page, format, async () =>
      Object.values(await snapshot(document.slug)).find(text => text.includes("The first paragraph.")));
    const edited = await checkReaderReview(page, format);
    await until(`${format} edit persisted`, async () =>
      Object.values(await snapshot(document.slug)).some(text => text.includes(edited)), 60000);
    const texts = await snapshot(document.slug);
    assert.ok(Object.values(texts).some(text => text.includes("The first paragraph.")));
    assert.ok(Object.values(texts).some(text => text.includes(edited)));
    await peer.goto(editorUrl);
    await requireVisual(page, peer);
    await checkDeletedReviewAnchor(page, peer, format, async () =>
      Object.values(await snapshot(document.slug)).find(text => text.includes("A second paragraph.")));
    await checkReaderTracking(page, format);
    await checkReaderPeer(page, peer, format);
    await checkRemoteReviewAnchor(page, peer, format);
    await checkAdjacent(page, peer, format, async () =>
      Object.values(await snapshot(document.slug)).find(text => text.includes("A second paragraph.")));
    await requireVisual(page, peer);
    await checkSuggestions();
    console.log(format, "review, tracking and preview passed");
  }

  assert.deepEqual(errors, [], "Reader reports no uncaught page errors");
  assert.deepEqual(peerErrors, [], "Peer Reader reports no uncaught page errors");
  await context.close();
  await peerContext.close();
} finally {
  await browser?.close();
  await deployment?.stop();
  if (mirror?.server) await new Promise(resolveClose => mirror.server.close(resolveClose));
  if (mirror?.tls) await import("node:fs/promises").then(({ rm }) => rm(mirror.tls, { recursive: true, force: true }));
}
