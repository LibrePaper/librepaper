#!/usr/bin/env node
// node tools/pm/v2-browser-suite.mjs [core clipboard ime reuse metadata span stable]
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "../../web/tests/helpers/browser-executable.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// These checks use window.pmV2Demo. Bridge, peers, figure and figuretex require
// the real app/session harness and belong to prosemirror-browser.mjs instead.
const standalone = {
  core: ["v2-browser.mjs", "checkV2"],
  task: ["v2-task-browser.mjs", "checkV2Task"],
  pencil: ["v2-pencil-browser.mjs", "checkV2Pencil"],
  reference: ["v2-reference-browser.mjs", "checkV2Reference"],
  clipboard: ["v2-clipboard-browser.mjs", "checkV2Clipboard"],
  rich: ["v2-rich-clipboard-browser.mjs", "checkV2RichClipboard"],
  ime: ["v2-ime-browser.mjs", "checkV2Ime"],
  reuse: ["v2-reuse-browser.mjs", "checkV2Reuse"],
  metadata: ["v2-metadata-browser.mjs", "checkV2Metadata"],
  span: ["v2-span-browser.mjs", "checkV2Span"],
  paragraphs: ["v2-paragraph-span-browser.mjs", "checkV2ParagraphSpan"],
  stable: ["v2-stable-browser.mjs", "checkV2Stable"],
  fieldless: ["v2-fieldless-browser.mjs", "checkV2Fieldless"],
  split: ["v2-split-browser.mjs", "checkV2Split"],
  softbreak: ["v2-softbreak-browser.mjs", "checkV2SoftBreaks"],
  around: ["v2-around-browser.mjs", "checkV2Around"],
  access: ["v2-source-access-browser.mjs", "checkV2SourceAccess"],
  makecell: ["v2-makecell-browser.mjs", "checkV2Makecell"],
  ownership: ["v2-ownership-browser.mjs", "checkV2Ownership"],
  gridspans: ["v2-grid-spans-browser.mjs", "checkV2GridSpans"],
  headerSpace: ["v2-header-space-browser.mjs", "checkV2HeaderSpace"],
};
export const standaloneCases = Object.freeze(Object.keys(standalone));

/** Start a private dev server and browser; each check gets a fresh context. */
export async function runV2BrowserSuite({ cases = standaloneCases, executablePath = requireChromiumExecutable(),
  headless = true, timeout = 120000, report = result => console.log(JSON.stringify(result)) } = {}) {
  if (!Array.isArray(cases) || !cases.length || new Set(cases).size !== cases.length ||
      cases.some(name => !Object.hasOwn(standalone, name))) throw new Error(`Choose distinct cases: ${standaloneCases.join(", ")}`);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("Timeout must be positive");
  let server, browser;
  const results = [];
  try {
    server = await createServer({ configFile: resolve(here, "vite.config.js"), root: here, logLevel: "error",
      server: { host: "127.0.0.1", port: 0, strictPort: true, fs: { allow: [resolve(here, "../..")] } } });
    await server.listen();
    const address = server.httpServer?.address();
    assert.equal(Boolean(address && typeof address !== "string"), true, "Vite did not bind a local TCP port");
    const url = `http://127.0.0.1:${address.port}/v2.html`;
    browser = await chromium.launch({ executablePath, headless });
    for (const name of cases) {
      const [file, exported] = standalone[name];
      const check = (await import(new URL(file, import.meta.url)))[exported];
      assert.equal(typeof check, "function", `${name}: missing ${exported}`);
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 },
        permissions: ["clipboard-read", "clipboard-write"] });
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(timeout);
      page.setDefaultNavigationTimeout(timeout);
      page.on("pageerror", error => errors.push(error.stack || error.message));
      const started = performance.now();
      try {
        await page.goto(url);
        await page.waitForFunction(() => Boolean(window.pmV2Demo));
        await check(page);
        assert.deepEqual(errors, [], `${name}: uncaught browser errors`);
        const result = { case: name, status: "passed", ms: Math.round(performance.now() - started) };
        results.push(result);
        report(result);
      } catch (error) {
        report({ case: name, status: "failed", ms: Math.round(performance.now() - started),
          error: error.message, pageErrors: errors });
        throw new Error(`${name}: ${error.message}${errors.length ? "\nBrowser errors:\n" + errors.join("\n") : ""}`, { cause: error });
      } finally {
        await context.close();
      }
    }
    return results;
  } finally {
    try { await browser?.close(); }
    finally { await server?.close(); }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--list") console.log(standaloneCases.join("\n"));
  else if (args.includes("--help")) console.log(`Usage: node tools/pm/v2-browser-suite.mjs [${standaloneCases.join(" ")}]\nNo case arguments runs every standalone case. App-only trials use web/tests/browser/prosemirror-browser.mjs.`);
  else runV2BrowserSuite({ cases: args.length ? args : standaloneCases }).catch(error => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
