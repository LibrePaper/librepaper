import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { browser, removeTemporary, until } from "../helpers/browser-driver.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const temporary = mkdtempSync(join(tmpdir(), "librepaper-pdfcheck-panel-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const imp = (path) => JSON.stringify(join(root, path));
writeFileSync(entry, `
import { mount } from ${imp("node_modules/svelte/src/index-client.js")};
import Diagnostics from ${imp("src/components/reader/Diagnostics.svelte")};
mount(Diagnostics, { target: document.body, props: {
  entry: "paper.typ",
  diagnostics: [
    { severity: "error", file: "chapter.typ", line: 4, message: "Unknown name" },
    { severity: "error", accessibility: true, message: "Missing image descriptions",
      hints: ["Describe what the figure shows."],
      details: [{ rule: "ISO 14289-1:2014:7.3:1", message: "Figure without alternative text on page 3" }] },
  ],
  // The editor's own checks: the first one repeats what the compile said.
  checks: [
    { severity: "error", file: "chapter.typ", line: 4, column: 1, message: "Unknown name" },
    { severity: "warning", file: "chapter.typ", line: 9, column: 3, message: "No label named fig:ab" },
  ],
} });
`);

let server, page;
try {
  await build({
    configFile: false, root, plugins: [svelte()], logLevel: "error",
    build: { outDir: output, lib: { entry, formats: ["es"], fileName: () => "panel.js" } },
  });
  const bundle = readFileSync(join(output, "panel.js"));
  server = createServer((request, response) => {
    if (request.url === "/panel.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle);
    } else {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end('<!doctype html><html lang="en"><body><script type="module" src="/panel.js"></script></body></html>');
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  page = await browser("chromium", join(temporary, "profile"), 24000 + Math.floor(Math.random() * 10000));
  await page.navigate(`http://127.0.0.1:${server.address().port}/`);
  const section = ".diagnostics-body > details";
  await until("accessibility section", () => page.evaluate(`Boolean(document.querySelector("${section}"))`), 10000);
  const text = (selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).innerText`);

  const panel = await text(".diagnostics-body");
  assert.match(panel, /Errors \(1\)/);
  assert.match(panel, /Unknown name/);
  assert.match(panel, /chapter\.typ:4/);
  assert.match(panel, /In chapter\.typ \(1\)[\s\S]*No label named fig:ab[\s\S]*chapter\.typ:9:3[\s\S]*Errors \(1\)/);
  assert.equal(panel.match(/Unknown name/g).length, 1, "a check that the compile also reported is listed once");
  const accessibility = await text(section);
  assert.match(accessibility, /PDF accessibility.*\(1\)/);
  assert.match(accessibility, /Missing image descriptions/);
  assert.match(accessibility, /Describe what the figure shows/);
  assert.doesNotMatch(accessibility, /Unknown name|paper\.typ|page 3/);

  await page.evaluate(`document.querySelector("${section} details > summary").click()`);
  const expanded = await text(section);
  assert.match(expanded, /ISO 14289-1:2014:7\.3:1/);
  assert.match(expanded, /Figure without alternative text on page 3/);
} finally {
  await page?.close();
  await new Promise((resolve) => server ? server.close(resolve) : resolve());
  await removeTemporary(temporary);
}
