// Opt-in, deployed Reader with the patched Q2 package embedded in the web build.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { chromium } from "playwright-core";
import { deploymentBinary, startDeployment, until } from "../../tests/helpers/deployment.mjs";

const main = "paper.qmd";
const chapter = "_chapter.qmd";
const texts = {
  [main]: [
    "---\nbibliography: refs.bib\n---",
    "## Survey notes",
    "Main coastal prose.",
    "The result agrees with [@smith2020].",
    "![Paper figure](figure.png){#fig-paper}",
    "Reference to @fig-paper.",
    "{{< include _chapter.qmd >}}",
  ].join("\n\n") + "\n",
  [chapter]: "## Included chapter\n\nMontréal 😀 chapter prose.\n",
  "_quarto.yml": 'project:\n  render: ["**/*.qmd"]\nformat:\n  html:\n    theme: none\n',
  "refs.bib": "@article{smith2020, author={Jane Smith}, title={Relevant study}, journal={Journal}, year={2020}}\n",
};
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jHsQAAAAASUVORK5CYII=", "base64");
const timeout = 12_000;
let browser, deployment;

async function publish() {
  const body = new FormData();
  body.append("title", "Q2 collaborative Reader");
  for (const [path, text] of Object.entries(texts)) body.append("file", new Blob([text]), path);
  body.append("file", new Blob([png], { type: "image/png" }), "figure.png");
  const response = await fetch(deployment.base + "/api/documents", {
    method: "POST", body, headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
  });
  const result = await response.json();
  assert.equal(response.status, 201, JSON.stringify(result));
  return result.slug;
}

async function open(slug) {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1000 }, ignoreHTTPSErrors: true, serviceWorkers: "block" });
  await context.addCookies([{
    name: "librepaper_session", value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = resolve(import.meta.dirname, "../../wasm", basename(url.pathname));
    if (file.endsWith(".wasm") && existsSync(file)) return route.fulfill({
      path: file, contentType: "application/wasm", headers: { "access-control-allow-origin": "*" },
    });
    return /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)$/.test(url.hostname) ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  await page.addInitScript(() => {
    window.q2RenderedPaths = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        if (String(url).includes("q2-preview-worker.js")) this.addEventListener("message", ({ data }) => {
          if (data?.result?.records?.length) window.q2RenderedPaths.push(...data.result.paths);
        });
      }
    };
  });
  await page.goto(deployment.browserBase + "/docs/" + slug, { waitUntil: "domcontentloaded" });
  await page.locator('.layout-picker [data-layout="split"]').click();
  await page.locator('.editor-mode-picker [data-mode="visual"]').click();
  const visual = page.locator(".compiler-visual[aria-readonly=false]:visible");
  await visual.getByText("Montréal 😀 chapter prose.", { exact: true }).waitFor();
  await until("patched Q2 provenance for the main document", () => page.evaluate(
    path => window.q2RenderedPaths.some(value => value === path || value.endsWith("/" + path)), main,
  ), timeout);
  await until("patched Q2 provenance for the included chapter", () => page.evaluate(
    path => window.q2RenderedPaths.some(value => value === path || value.endsWith("/" + path)), chapter,
  ), timeout);
  const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
  return { page, visual, preview };
}

async function assertRendered(locators, ...markers) {
  for (const root of locators) {
    for (const marker of markers) await root.getByText(marker, { exact: true }).waitFor({ timeout });
    await root.getByText(/Smith.*2020/).first().waitFor({ timeout });
    await root.locator("p").filter({ hasText: /Reference to\s+Figure\s+1/ }).waitFor({ timeout });
  }
}

async function typeInside({ page, visual }, original, needle, insert) {
  const target = visual.getByText(original, { exact: true });
  await target.scrollIntoViewIfNeeded();
  const { x, y } = await target.evaluate((element, needle) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const at = node.data.indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    }
    throw new Error("Missing editable text run " + needle);
  }, needle);
  await page.mouse.click(x, y);
  await page.keyboard.type(insert);
  return original.replace(needle, insert + needle);
}

async function assertSaved(slug, expected) {
  const snapshot = await until("byte-exact collaborative source", async () => {
    const { texts } = await deployment.snapshot(slug);
    return Object.entries(expected).every(([path, text]) => texts[path] === text) && texts;
  }, timeout);
  assert.deepEqual(snapshot, expected);
}

try {
  process.env.LP_RENDER_CACHE = "1";
  deployment = await startDeployment({ label: "q2_collaboration", binary: process.argv[2] || deploymentBinary() });
  if (!deployment?.browserBase) throw Error(deployment?.unavailable || "Missing test binary");
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
  });
  const slug = await publish();
  await assertSaved(slug, texts);
  const [writer, peer] = await Promise.all([open(slug), open(slug)]);
  const panes = [writer.visual, writer.preview, peer.visual, peer.preview];
  const mainProse = "Main coastal prose.";
  const chapterProse = "Montréal 😀 chapter prose.";
  await assertRendered(panes, mainProse, chapterProse);

  const editedMain = await typeInside(writer, mainProse, "coastal", "north ");
  const expected = { ...texts, [main]: texts[main].replace(mainProse, editedMain) };
  await assertSaved(slug, expected);
  await assertRendered(panes, editedMain, chapterProse);

  await peer.page.locator('.explorer-row[data-tip="_chapter.qmd"]').click();
  const visualMode = peer.page.locator('.editor-mode-picker [data-mode="visual"]');
  if (await visualMode.getAttribute("aria-pressed") !== "true") await visualMode.click();
  const editedChapter = await typeInside(peer, chapterProse, "chapter", "harbour ");
  expected[chapter] = texts[chapter].replace(chapterProse, editedChapter);
  await assertSaved(slug, expected);
  await assertRendered([writer.visual, writer.preview], editedMain, editedChapter);
  await peer.page.locator('.explorer-row[data-tip="paper.qmd"]').click();
  if (await visualMode.getAttribute("aria-pressed") !== "true") await visualMode.click();
  await assertRendered([peer.visual, peer.preview], editedMain, editedChapter);
  console.log("Q2 Reader collaborative edits passed in both Visual and Preview panes");
} finally {
  await browser?.close();
  await deployment?.stop?.();
}
