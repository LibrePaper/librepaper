#!/usr/bin/env node
// Focused deployment parity for the Markdown Reader in Source and Visual modes.
// Run with absolute LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY paths,
// LIBREPAPER_TEST_POSTGRES_URL, and an artifact directory as the first argument.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "./browser-executable.mjs";
import { startDeployment, until } from "./deployment.mjs";

const [directory] = process.argv.slice(2);
const previous = process.env.LIBREPAPER_PREVIOUS_BINARY;
const candidate = process.env.LIBREPAPER_TEST_BINARY;
if (!directory || !previous || !candidate || !isAbsolute(previous) || !isAbsolute(candidate)) {
  throw new Error("Pass an artifact directory and set LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY to absolute executable paths.");
}
const output = resolve(directory);
const [referenceBinary, candidateBinary] = await Promise.all([realpath(previous), realpath(candidate)]);
assert.notEqual(referenceBinary, candidateBinary, "Use separate reference and candidate executables.");

const title = "Reader parity fixture";
const sourceParagraph = "The first paragraph.";
const visualParagraph = "A second paragraph.";
const source = `# ${title}\n\n${sourceParagraph}\n\n${visualParagraph}\n`;
const contextSettings = {
  viewport: { width: 1440, height: 1000 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  colorScheme: "light",
  reducedMotion: "reduce",
};
const previewSelector = 'iframe[title="Document"]';
const artifact = (path, data) => writeFile(join(output, path), data);
const describeSnapshot = (body, path) => ({
  digest: createHash("sha256").update(body.texts[path]).digest("hex"),
  treeDigest: body.sha ?? body.tree_sha ?? body.tree_digest ?? null,
});
const report = { context: contextSettings, runs: {}, comparisons: [] };

async function snapshot(deployment, slug) {
  const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Snapshot for ${slug} returned HTTP ${response.status}.`);
  return response.json();
}

async function exactSnapshot(deployment, slug, path, expected) {
  return until(`exact server source at ${path}`, async () => {
    const body = await snapshot(deployment, slug);
    return body.texts?.[path] === expected ? body : false;
  });
}

async function readyFrame(page, expectedParagraph) {
  const preview = page.frameLocator(previewSelector);
  await preview.getByText(expectedParagraph, { exact: true }).waitFor({ timeout: 60000 });
  await preview.locator("body").evaluate(() => document.fonts.ready.then(() => undefined));
  await page.locator("main.reader").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

function frameBoundary(page) {
  return page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function geometry(page, surface) {
  return page.evaluate(({ surface, previewSelector }) => {
    const selectors = {
      reader: "main.reader",
      editorPane: ".editorpane",
      surface,
      previewPane: "#reader-document",
      preview: previewSelector,
      visualSwitch: 'button[role="switch"][aria-label="Visual mode"]',
      fileMenu: '[data-menubar="file"]',
    };
    return Object.fromEntries(Object.entries(selectors).map(([name, selector]) => {
      const node = document.querySelector(selector);
      if (!node || !node.getClientRects().length) return [name, null];
      const { x, y, width, height } = node.getBoundingClientRect();
      return [name, { x, y, width, height, role: node.getAttribute("role"),
        label: node.getAttribute("aria-label"), checked: node.getAttribute("aria-checked") }];
    }));
  }, { surface, previewSelector });
}

async function captureFrame(page, runName, mode, surface) {
  const options = {
    animations: "disabled",
    caret: "hide",
    scale: "css",
    style: "*, *::before, *::after { transition: none !important; animation: none !important; }",
  };
  await page.evaluate(() => {
    document.activeElement?.blur();
    getSelection()?.removeAllRanges();
  });
  await page.mouse.move(0, 0);
  await frameBoundary(page);
  const boxes = await geometry(page, surface);
  const filename = `${runName}-${mode}.png`;
  const first = await page.screenshot(options);
  await artifact(filename, first);
  await frameBoundary(page);
  const second = await page.screenshot(options);
  await artifact(`${runName}-${mode}-repeat.png`, second);
  return { geometry: boxes, screenshot: filename, first, second };
}

async function captureRun(browser, runName, binary) {
  const run = report.runs[runName] = { binary, trace: [], pageErrors: [], consoleErrors: [], frames: {} };
  const frames = {};
  let deployment;
  let context;
  let page;
  try {
    deployment = await startDeployment({
      label: `stage24_${runName.replaceAll("-", "_")}`,
      binary,
      handle: "parity-reader",
      name: "Parity Reader",
    });
    if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `No executable at ${binary}`);
    const { slug } = await deployment.publish({ title, source_format: "markdown", source });
    run.trace.push("Published the fixture");
    const initial = await snapshot(deployment, slug);
    const entries = Object.entries(initial.texts || {});
    assert.equal(entries.length, 1, "one seeded text");
    const [[path, seeded]] = entries;
    assert.equal(seeded, source, "exact seeded source");
    const id = initial.files?.[path]?.id;
    assert.ok(id, "the seeded text has a stable file ID");
    run.source = { path, id, seeded: describeSnapshot(initial, path) };

    context = await browser.newContext(contextSettings);
    await context.addInitScript(() => localStorage.setItem("librepaper-editor-visual", "false"));
    await context.addCookies([{
      name: "librepaper_session",
      value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
      url: deployment.browserBase,
    }]);
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => run.pageErrors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") run.consoleErrors.push(message.text());
    });
    await page.goto(new URL(`/docs/${slug}`, deployment.browserBase).href);
    const toggle = page.getByRole("switch", { name: "Visual mode" });
    await toggle.waitFor();
    const edits = [
      { mode: "source", surface: ".cm-content", line: ".cm-line", before: sourceParagraph, suffix: " Source edit." },
      { mode: "visual", surface: ".pmv2-content", line: ".pmv2-content p", before: visualParagraph, suffix: " Visual edit." },
    ];
    let expected = source;
    for (const { mode, surface, line, before, suffix } of edits) {
      const checked = String(mode === "visual");
      if (await toggle.getAttribute("aria-checked") !== checked) await toggle.click();
      await page.locator(surface).waitFor();
      assert.equal(await toggle.getAttribute("aria-checked"), checked, `${mode} mode selected`);
      await readyFrame(page, before);
      await page.locator(line).filter({ hasText: before }).click();
      await page.keyboard.press("End");
      await page.keyboard.type(suffix);
      expected = expected.replace(before, before + suffix);
      const edited = await exactSnapshot(deployment, slug, path, expected);
      assert.equal(edited.files?.[path]?.id, id, `${mode} edit keeps the file ID`);
      run.source[mode] = describeSnapshot(edited, path);
      run.trace.push(`Edited in ${mode} and matched exact native source on the server`);
      await readyFrame(page, before + suffix);
      const frame = await captureFrame(page, runName, mode, surface);
      frames[mode] = frame;
      run.frames[mode] = { geometry: frame.geometry, screenshot: frame.screenshot, repeat: `${runName}-${mode}-repeat.png` };
      for (const element of ["reader", "editorPane", "surface", "previewPane", "preview", "visualSwitch", "fileMenu"]) {
        assert.ok(frame.geometry[element]?.width > 0 && frame.geometry[element]?.height > 0, `${mode}: ${element} is visible`);
      }
    }

    await context.close();
    context = null;
    await deployment.restart();
    const persisted = await exactSnapshot(deployment, slug, path, expected);
    assert.equal(persisted.files?.[path]?.id, id, "restart keeps the file ID");
    run.source.afterRestart = describeSnapshot(persisted, path);
    run.trace.push("Restarted the server and verified the exact durable source and file ID");
    assert.deepEqual(run.pageErrors, [], `${runName}: uncaught browser errors`);
    return frames;
  } catch (error) {
    run.failure = String(error);
    if (context && page && !page.isClosed()) {
      try {
        run.failureScreenshot = `${runName}-failure.png`;
        await page.screenshot({ path: join(output, run.failureScreenshot), timeout: 3000 });
      } catch { delete run.failureScreenshot; }
    }
    throw error;
  } finally {
    try { await context?.close(); }
    finally { await deployment?.stop?.(); }
  }
}

async function comparePixels(page, a, b) {
  if (a.equals(b)) return { changedPixels: 0, bounds: null };
  return page.evaluate(async ({ left, right }) => {
    async function load(png) {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return { width: image.width, height: image.height,
        pixels: new Uint32Array(context.getImageData(0, 0, image.width, image.height).data.buffer) };
    }
    const [a, b] = await Promise.all([load(left), load(right)]);
    if (a.width !== b.width || a.height !== b.height) {
      return { changedPixels: null, dimensions: [[a.width, a.height], [b.width, b.height]], bounds: null };
    }
    let changedPixels = 0;
    let minX = a.width, minY = a.height, maxX = -1, maxY = -1;
    for (let index = 0; index < a.pixels.length; index++) {
      if (a.pixels[index] === b.pixels[index]) continue;
      changedPixels++;
      const x = index % a.width;
      const y = Math.floor(index / a.width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    return { changedPixels, bounds: changedPixels ? { minX, minY, maxX, maxY } : null };
  }, { left: a.toString("base64"), right: b.toString("base64") });
}

let browser;
await mkdir(output, { recursive: true });
try {
  const executablePath = requireChromiumExecutable();
  browser = await chromium.launch({ executablePath, headless: true });
  report.chromium = { executablePath, version: browser.version() };
  const names = ["reference", "reference-repeat", "candidate"];
  const frames = {};
  for (const name of names) {
    frames[name] = await captureRun(browser, name, name === "candidate" ? candidateBinary : referenceBinary);
    console.log(`Stage 24 ${name} recorded Source and Visual frames and durable source.`);
  }
  const comparisonPage = await browser.newPage();
  for (const mode of ["source", "visual"]) {
    for (const name of names) {
      const frame = frames[name][mode];
      report.comparisons.push({ mode, left: frame.screenshot, right: `${name}-${mode}-repeat.png`,
        ...await comparePixels(comparisonPage, frame.first, frame.second) });
    }
    const reference = frames.reference[mode];
    for (const name of names.slice(1)) {
      const other = frames[name][mode];
      report.comparisons.push({
        mode, left: reference.screenshot, right: other.screenshot,
        geometryEqual: Object.keys(reference.geometry).every(key =>
          JSON.stringify(reference.geometry[key]) === JSON.stringify(other.geometry[key])),
        ...await comparePixels(comparisonPage, reference.first, other.first),
      });
    }
  }
  const failures = report.comparisons.filter(item => item.changedPixels !== 0 || item.geometryEqual === false);
  assert.deepEqual(failures, [], "Exact screenshot and geometry parity");
  console.log(`Stage 24 Source and Visual parity passed. Report: ${join(output, "report.json")}`);
} catch (error) {
  report.failure = String(error);
  throw error;
} finally {
  try { await artifact("report.json", `${JSON.stringify(report, null, 2)}\n`); }
  finally { await browser?.close(); }
}
