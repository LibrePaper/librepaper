#!/usr/bin/env node
// Focused deployment parity for the Markdown Reader in Source and Visual modes.
// Run with absolute LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY paths,
// LIBREPAPER_TEST_POSTGRES_URL, and an artifact directory as the first argument.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "./browser-executable.mjs";
import { startDeployment, until } from "./deployment.mjs";

const [directory, variant] = process.argv.slice(2);
assert.ok(!variant || variant === "--source-edit-only", "Unknown trace variant");
const visualSuffix = variant ? "" : " Visual edit.";
const previous = process.env.LIBREPAPER_PREVIOUS_BINARY;
const candidate = process.env.LIBREPAPER_TEST_BINARY;
if (!directory || !previous || !candidate || !isAbsolute(previous) || !isAbsolute(candidate)) {
  throw new Error("Pass an artifact directory and set LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY to absolute executable paths.");
}
const output = resolve(directory);
const path = "document.md";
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
const narrowViewport = { width: 390, height: 844 };
const captureNames = ["source", "visual", "file-menu", "history-named", "narrow"];
const report = { variant: variant || "both-edits", context: contextSettings, narrowViewport, runs: {}, comparisons: [] };

async function describeBinary(input) {
  const path = await realpath(input);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { path, sha256: hash.digest("hex") };
}

async function exactSnapshot(deployment, slug, path, expected) {
  return until(`exact server source at ${path}`, async () => {
    const body = await deployment.snapshot(slug, AbortSignal.timeout(5000));
    return body.texts?.[path] === expected ? body : false;
  });
}

async function readyFrame(page, expectedParagraph) {
  const preview = page.frameLocator(previewSelector);
  await preview.getByText(expectedParagraph, { exact: true }).waitFor({ timeout: 60000 });
  await preview.locator("body").evaluate(() => document.fonts.ready.then(() => undefined));
  await page.locator("main.reader").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // The outer Reader can still cover the iframe after its content is ready.
  await page.locator("#reader-document.viewport > .cover").waitFor({ state: "hidden", timeout: 60000 });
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
      visualSwitch: '.editor-mode-picker button[data-mode="visual"], button[role="switch"][aria-label="Visual mode"]',
      fileMenu: '[data-menubar="file"]',
      historyPanel: "#sidebar-panel-history",
      narrowTabs: ".mobile-mode-switch",
    };
    const nodes = Object.entries(selectors).map(([name, selector]) => [name, document.querySelector(selector)]);
    const menuId = document.querySelector(selectors.fileMenu)?.getAttribute("aria-controls");
    nodes.push(["fileMenuPopup", menuId ? document.getElementById(menuId) : null]);
    return Object.fromEntries(nodes.map(([name, node]) => {
      if (!node || !node.getClientRects().length) return [name, null];
      const { x, y, width, height } = node.getBoundingClientRect();
      return [name, { x, y, width, height, role: node.getAttribute("role"),
        label: node.getAttribute("aria-label"), checked: node.getAttribute("aria-checked") ?? node.getAttribute("aria-pressed") }];
    }));
  }, { surface, previewSelector });
}

async function captureFrame(page, runName, mode, surface, { preserveFocus = false } = {}) {
  const options = {
    animations: "disabled",
    caret: "hide",
    scale: "css",
  };
  if (!preserveFocus) {
    await page.evaluate(() => {
      document.activeElement?.blur();
      getSelection()?.removeAllRanges();
    });
  }
  await page.mouse.move(0, 0);
  await frameBoundary(page);
  // Let Chromium finish applying screenshot focus and font styles before measurement.
  await page.screenshot(options);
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
      binary: binary.path,
      handle: "parity-reader",
      name: "Parity Reader",
    });
    if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `No executable at ${binary.path}`);
    const { slug } = await deployment.publish({ title, source_format: "markdown", source });
    run.trace.push("Published the fixture");
    const initial = await deployment.snapshot(slug, AbortSignal.timeout(5000));
    assert.deepEqual(initial.texts, { [path]: source }, "exact seeded source and path");
    const id = initial.files?.[path]?.id;
    assert.ok(id, "the seeded text has a stable file ID");
    run.source = { path, id, seeded: describeSnapshot(initial, path) };

    context = await browser.newContext(contextSettings);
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
    async function recordFrame(mode, surface, expectedVisible, options) {
      const frame = await captureFrame(page, runName, mode, surface, options);
      frames[mode] = frame;
      run.frames[mode] = { geometry: frame.geometry, screenshot: frame.screenshot, repeat: `${runName}-${mode}-repeat.png` };
      for (const element of expectedVisible) {
        assert.ok(frame.geometry[element]?.width > 0 && frame.geometry[element]?.height > 0, `${mode}: ${element} is visible`);
      }
    }

    const freeze = () => page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
    await freeze();
    const toggle = page.locator('.editor-mode-picker button[data-mode="visual"], button[role="switch"][aria-label="Visual mode"]');
    await toggle.waitFor();
    const modeButton = (mode) => page.locator(`.editor-mode-picker button[data-mode="${mode}"]`);
    const selectMode = async (mode) => {
      const selected = (await toggle.getAttribute("aria-pressed")) ?? (await toggle.getAttribute("aria-checked"));
      if (selected === String(mode === "visual")) return;
      if (await page.locator('.editor-mode-picker button[data-mode="visual"]').count()) await modeButton(mode).click();
      else await toggle.click();
    };
    const edits = [
      { mode: "source", surface: ".cm-content", line: ".cm-line", before: sourceParagraph, suffix: " Source edit." },
      { mode: "visual", surface: ".pmv2-content", line: ".pmv2-content p", before: visualParagraph, suffix: visualSuffix },
    ];
    let expected = source;
    for (const { mode, surface, line, before, suffix } of edits) {
      if (mode === "visual") {
        await page.evaluate(() => localStorage.setItem("librepaper-editor-visual", "true"));
        await page.reload();
        await freeze();
        await toggle.waitFor();
        run.trace.push("Reopened with Visual selected");
      }
      await selectMode(mode);
      await page.locator(surface).waitFor();
      const selected = (await toggle.getAttribute("aria-pressed")) ?? (await toggle.getAttribute("aria-checked"));
      assert.equal(selected, String(mode === "visual"), `${mode} mode selected`);
      await readyFrame(page, before);
      if (suffix) {
        await page.locator(line).filter({ hasText: before }).click();
        await page.keyboard.press("End");
        await page.keyboard.insertText(suffix);
      }
      expected = expected.replace(before, before + suffix);
      const edited = await exactSnapshot(deployment, slug, path, expected);
      assert.equal(edited.files?.[path]?.id, id, `${mode} edit keeps the file ID`);
      run.source[mode] = describeSnapshot(edited, path);
      run.trace.push(`${suffix ? "Edited" : "Opened"} in ${mode} and matched exact native source on the server`);
      await readyFrame(page, before + suffix);
      await recordFrame(mode, surface, ["reader", "editorPane", "surface", "previewPane", "preview", "visualSwitch", "fileMenu"]);
    }

    const fileMenu = page.locator('[data-menubar="file"]');
    await fileMenu.click();
    const menuId = await fileMenu.getAttribute("aria-controls");
    assert.ok(menuId, "File menu identifies its popup");
    await page.waitForFunction(id => {
      const menu = document.getElementById(id);
      return menu?.getAttribute("role") === "menu" && menu.getClientRects().length > 0;
    }, menuId);
    await recordFrame("file-menu", ".pmv2-content", ["reader", "fileMenu", "fileMenuPopup"], { preserveFocus: true });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector('[data-menubar="file"]')?.getAttribute("aria-expanded") !== "true");
    run.trace.push("Opened and closed the File menu");

    const activity = page.locator(".sidebar-activity");
    const panel = page.locator("#sidebar-panel-history");
    await activity.locator('[aria-label="History"]').click();
    await panel.getByRole("tab", { name: "Named", exact: true }).click();
    // Named has no wall-clock labels for this fixture. Wait for the server
    // response to display the empty state rather than snapshotting a spinner.
    await panel.getByText("No named versions yet. Name a version to find it here later.", { exact: true }).waitFor();
    await recordFrame("history-named", ".pmv2-content", ["reader", "historyPanel"]);
    await activity.locator('[aria-label="Files"]').click();
    await panel.waitFor({ state: "hidden" });
    run.trace.push("Opened History and waited for the Named versions response");

    await page.setViewportSize(narrowViewport);
    const narrowSource = page.locator('.mobile-mode-switch [data-mode="source"]');
    await narrowSource.click();
    await page.waitForFunction(() => {
      const tab = document.querySelector('.mobile-mode-switch [data-mode="source"][aria-selected="true"]');
      return document.documentElement.clientWidth === 390 && Boolean(tab);
    });
    await page.locator(".pmv2-content").getByText(visualParagraph + visualSuffix, { exact: true }).waitFor();
    await recordFrame("narrow", ".pmv2-content", ["reader", "editorPane", "surface", "narrowTabs"], { preserveFocus: true });
    run.trace.push("Opened the edited document in the narrow editor pane");

    await context.close();
    context = null;
    await deployment.restart();
    const persisted = await exactSnapshot(deployment, slug, path, expected);
    assert.equal(persisted.files?.[path]?.id, id, "restart keeps the file ID");
    run.source.afterRestart = describeSnapshot(persisted, path);
    run.trace.push("Restarted the server and verified the exact durable source and file ID");
    assert.deepEqual(run.consoleErrors, [], `${runName} browser console errors`);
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
  const [referenceBinary, candidateBinary] = await Promise.all([describeBinary(previous), describeBinary(candidate)]);
  report.binaries = { reference: referenceBinary, candidate: candidateBinary };
  assert.notEqual(referenceBinary.sha256, candidateBinary.sha256, "Reference and candidate executables must have different bytes.");

  const executablePath = requireChromiumExecutable();
  browser = await chromium.launch({ executablePath, headless: true });
  report.chromium = { executablePath, version: browser.version() };
  const names = ["reference", "reference-repeat", "candidate"];
  const frames = {};
  for (const name of ["candidate", "reference", "reference-repeat"]) {
    frames[name] = await captureRun(browser, name, name === "candidate" ? candidateBinary : referenceBinary);
    console.log(`Stage 24 ${name} recorded five parity frames and durable source.`);
  }
  const comparisonPage = await browser.newPage();
  for (const mode of captureNames) {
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
  console.log(`Stage 24 Reader parity passed. Report: ${join(output, "report.json")}`);
} catch (error) {
  report.failure = String(error);
  throw error;
} finally {
  try { await artifact("report.json", `${JSON.stringify(report, null, 2)}\n`); }
  finally { await browser?.close(); }
}
