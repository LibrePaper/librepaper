// From web/ run Q2_ROOT=/path/containing/pkg node tools/q2/saved-results.mjs.
// Set LP_Q2_VISUAL=1 and use the provenance-enabled Q2 pkg to test Visual edits.
// Requires Chromium, Quarto CLI, R with knitr, and Jupyter with matplotlib.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { loroAlias } from "../../tests/helpers/loro.mjs";
import { splitResults, tagCells } from "../../src/lib/quarto-results.js";
import { q2BridgeAssets } from "./assets.mjs";

const main = "paper.qmd";
const chapter = "_chapter.qmd";
const root = process.env.Q2_ROOT;
assert.ok(root, "Set Q2_ROOT to the directory containing the Q2 pkg folder");
const pkg = join(root, "pkg");
const visual = process.env.LP_Q2_VISUAL === "1";
const worker = "/q2-preview-worker.js";
const assets = await q2BridgeAssets();
assets.set(worker, await readFile(new URL("./q2-preview-worker.js", import.meta.url)));
for (const name of ["wasm_quarto_hub_client.js", "wasm_quarto_hub_client_bg.wasm"]) {
  assets.set("/pkg/" + name, await readFile(join(pkg, name)));
}

const bundle = await build({
  root: resolve(import.meta.dirname, "../.."),
  configFile: false,
  plugins: [svelte()],
  resolve: { alias: loroAlias },
  publicDir: false,
  logLevel: "warn",
  define: {
    "import.meta.env.LP_Q2_WORKER": JSON.stringify(worker),
    "import.meta.env.LP_Q2_VISUAL": JSON.stringify(visual),
  },
  build: {
    write: false,
    target: "es2022",
    rollupOptions: {
      input: resolve(import.meta.dirname, "saved-results-client.js"),
      preserveEntrySignatures: "strict",
      output: { entryFileNames: "client.js" },
    },
  },
});
for (const item of [bundle].flat().flatMap(result => result.output)) {
  assets.set("/" + item.fileName, item.type === "chunk" ? item.code : item.source);
}
assets.set("/", "<!doctype html><body></body>");

function fixture(language) {
  const r = language === "r";
  const chunks = [
    ["text", r ? 'cat("trial-result-", 37 * 19, sep = "")' : 'print("trial-result-" + str(37 * 19))'],
    ["plot", r ? 'plot(c(1, 2), c(3, 4))' : 'import matplotlib.pyplot as plt\nplt.plot([1, 2], [3, 4])\nplt.show()'],
    ["table", r
      ? 'cat("<table><tbody><tr><td>trial-row</td></tr></tbody></table>")'
      : 'from IPython.display import HTML, display\ndisplay(HTML("<table><tbody><tr><td>trial-row</td></tr></tbody></table>"))'],
  ];
  const [cell, plot, table] = chunks.map(([label, code]) => [
    "```{" + language + "}", "#| label: " + label, ...(label === "text" ? [] : ["#| echo: false"]),
    ...(r && label === "table" ? ["#| output: asis"] : []), code, "```",
  ].join("\n"));
  const intro = [
    "---", "title: Q2 saved-results trial", ...(r ? ["engine: knitr"] : ["jupyter: python3"]),
    "format: html", "---", "", "## Native Q2 heading", "",
    "Original prose. Café 🚲. Inline value is `" + (r ? "r" : "{python}") + " 31 * 17`. Inline trailing prose.",
  ].join("\n");
  const before = "Before the chapter.";
  const after = "After the chapter.";
  const chapterBlock = r ? "{{< include " + chapter + " >}}" : table;
  const tail = [before, chapterBlock, after].join("\n\n");
  return {
    texts: {
      [main]: [intro, cell, plot, tail, ""].join("\n\n"),
      ...(r ? { [chapter]: ["Café 🚲. Included chapter prose.", table, "Chapter closing prose.", ""].join("\n\n") } : {}),
    },
    reordered: [intro, plot, cell, tail, ""].join("\n\n"),
  };
}

async function run(files) {
  const source = files[main];
  const cwd = await mkdtemp(join(tmpdir(), "lp-q2-saved-results-"));
  try {
    const tagged = tagCells({ main, texts: files });
    for (const [path, text] of Object.entries(tagged.texts)) await writeFile(join(cwd, path), text);
    execFileSync("quarto", ["render", main, "--embed-resources", "--standalone", "--to", "html"], {
      cwd, timeout: 120_000, stdio: ["ignore", "ignore", "inherit"],
    });
    const html = await readFile(join(cwd, "paper.html"), "utf8");
    const split = await splitResults(html, source, { path: main, files });
    assert.ok(split.ok, split.reason);
    assert.deepEqual(split.record.cells.map(cell => cell.label), ["text", "plot", "table"]);
    assert.equal(split.record.inlines?.length, 1);
    assert.match(split.record.inlines[0].html, /527/);
    return { ...split.record, note: "Saved locally" };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

const served = new Set();
const server = createServer((request, response) => {
  const path = new URL(request.url, "http://127.0.0.1").pathname;
  if (!assets.has(path)) return response.writeHead(404).end();
  served.add(path);
  response.setHeader("Content-Type", path === "/" ? "text/html" :
    path.endsWith(".wasm") ? "application/wasm" : "text/javascript");
  response.setHeader("Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src data:; style-src 'self' 'unsafe-inline'");
  response.end(assets.get(path));
});

const browser = await chromium.launch({
  executablePath: process.env.BROWSER || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
});
try {
  await new Promise((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ready);
  });
  const origin = "http://127.0.0.1:" + server.address().port;
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(origin);
  for (const language of ["r", "python"]) {
    const { texts, reordered } = fixture(language);
    const source = texts[main];
    const record = await run(texts);
    const original = JSON.stringify(record);
    const render = (text, saved, direct = false, config = {}) => page.evaluate(async input => {
      const { render } = await import("/client.js");
      return render(input);
    }, { main, texts: { ...texts, ...config, [main]: text }, record: saved, direct });

    const fresh = await render(source, record);
    // The same saved execution record is consumed by the local HTML renderer
    // and by the direct Q2 draft path.  Keep this parity assertion here so a
    // desktop-only output regression cannot hide behind the browser wrapper.
    const directFresh = await render(source, record, true);
    assert.deepEqual(
      { outputs: directFresh.outputs, inline: directFresh.inline, png: directFresh.png, table: directFresh.table },
      { outputs: fresh.outputs, inline: fresh.inline, png: fresh.png, table: fresh.table },
      "local and direct saved-results output diverged",
    );
    assert.equal(fresh.houseStyle, true);
    assert.match(fresh.prose, /Native Q2 heading/);
    assert.match(fresh.prose, /Inline value is 527/);
    assert.equal(fresh.prose.match(/trial-result-703/g)?.length, 1);
    assert.equal(fresh.prose.match(/37 \* 19/g)?.length, 1, "echoed source should appear once");
    assert.deepEqual(fresh.inline, ["527"]);
    assert.equal(fresh.note, 1);
    assert.equal(fresh.png, 1);
    assert.equal(fresh.table, true);
    assert.equal(fresh.stale, 0);

    const projectConfig = "project:\n  type: default\n  render: ['**/*.qmd']\n";
    const configured = (metadata) => render(source, record, false, {
      "_quarto.yml": projectConfig + metadata,
    });
    const hidden = await configured("execute:\n  include: false # hide cells entirely\n");
    assert.match(hidden.prose, /Native Q2 heading/);
    assert.doesNotMatch(hidden.prose, /trial-result-703|37 \* 19|trial-row/);
    assert.deepEqual(hidden.outputs, []);
    assert.equal(hidden.png, 0);
    assert.equal(hidden.table, false);

    const noEcho = await configured("execute: {echo: false}\n");
    assert.doesNotMatch(noEcho.prose, /37 \* 19/);
    assert.deepEqual(noEcho.outputs, fresh.outputs);

    const noOutput = await configured("execute:\n  output: false\n");
    assert.match(noOutput.prose, /37 \* 19/);
    assert.doesNotMatch(noOutput.prose, /trial-result-703/);
    // The knitr table's local output: asis overrides the project default.
    assert.deepEqual(noOutput.outputs, language === "r" ? [fresh.outputs[2]] : []);
    assert.equal(noOutput.png, 0);
    assert.equal(noOutput.table, language === "r");

    const restored = await configured("execute:\n  include: true\n");
    assert.deepEqual(restored.outputs, fresh.outputs);
    assert.equal(restored.stale, 0);

    if (visual) {
      const expected = [
        "Inline value is",
        "Inline trailing prose",
        "Before the chapter",
        "After the chapter",
      ];
      const probes = [{ active: main, expected }];
      if (language === "r") {
        probes.push({ active: chapter, expected: ["Included chapter prose", "Chapter closing prose"] });
      }
      for (const probe of probes) {
        const edits = await page.evaluate(async input => {
          const { visualEdits } = await import("/client.js");
          return visualEdits(input);
        }, { main, texts, record, ...probe });
        for (const [index, original] of probe.expected.entries()) {
          const from = texts[probe.active].indexOf(original);
          assert.ok(from >= 0);
          assert.deepEqual(edits[index], {
            file: probe.active, from, to: from + original.length,
            text: texts[probe.active].slice(0, from) + "Edited" + texts[probe.active].slice(from + original.length),
          });
        }
      }
    }

    const revised = source.replace("Original prose.", "Revised prose.");
    const prose = await render(revised, record);
    assert.match(prose.prose, /Revised prose/);
    assert.deepEqual(prose.outputs, fresh.outputs);
    assert.equal(prose.stale, 0);

    const moved = await render(reordered, record);
    assert.deepEqual(moved.outputs, [fresh.outputs[1], fresh.outputs[0], fresh.outputs[2]]);
    assert.equal(moved.stale, 0);
    assert.equal(moved.png, 1);

    if (language === "r") {
      assert.equal(record.cells[2].path, chapter);
      const repeated = source + "\n\n{{< include " + chapter + " >}}\n";
      assert.equal(await render(repeated, record, true), null);
      const edited = await render(revised.replace("Before the chapter.", "New lead-in.")
        .replace("After the chapter.", "New closing prose."), record);
      assert.match(edited.prose, /New lead-in\..*Included chapter prose\..*trial-row.*New closing prose\./);
      assert.deepEqual(edited.outputs, fresh.outputs);
      assert.equal(edited.stale, 0);
    }

    const changedInline = await render(source.replace("31 * 17", "31 * 23"), record);
    assert.deepEqual(changedInline.inline, []);
    assert.doesNotMatch(changedInline.prose, /Inline value is (?:527|713)/);
    assert.deepEqual(changedInline.outputs, fresh.outputs);

    const changed = revised.replace("37 * 19", "37 * 23");
    const stale = await render(changed, record);
    assert.equal(stale.stale, 1);
    assert.equal(stale.prose.match(/trial-result-703/g)?.length, 1);
    assert.equal(stale.prose.match(/trial-result-851/g)?.length ?? 0, 0,
      "stale output must not be replaced before a fresh local render");
    assert.deepEqual(stale.outputs.slice(1), fresh.outputs.slice(1),
      "unrelated saved outputs changed while one cell was stale");

    const replacement = await run({ ...texts, [main]: changed });
    const refreshed = await render(changed, replacement);
    assert.equal(refreshed.stale, 0);
    assert.equal(refreshed.prose.match(/trial-result-851/g)?.length, 1);
    assert.doesNotMatch(refreshed.prose, /trial-result-703/);
    assert.equal(refreshed.outputs[0].includes("trial-result-851"), true,
      "fresh local execution did not invalidate the changed cell output");
    assert.equal(refreshed.outputs[0].includes("trial-result-703"), false,
      "fresh local execution retained the stale changed-cell output");

    const removed = await render(changed, null);
    assert.doesNotMatch(removed.prose, /trial-result-851/);
    assert.equal(removed.table, false);
    assert.deepEqual(removed.outputs, []);
    assert.equal(removed.png, 0);

    const hostile = structuredClone(record);
    hostile.cells[0].html += '<p onclick="throw 1">benign saved text</p><script>throw 1</script><iframe src="https://example.invalid/"></iframe><img src="https://example.invalid/asset.png" onerror="throw 1"><a href="javascript:throw%201">unsafe link</a>';
    const cleaned = await render(source, hostile);
    assert.equal(cleaned.hostile, false);
    assert.match(cleaned.prose, /benign saved text/);
    const authoredMarker = source + '\n\n<div class="cell-output">Spoofed output</div>\n';
    assert.equal(await render(authoredMarker, record, true), null);
    assert.equal(JSON.stringify(record), original);
    console.log(language + " saved results passed");
  }
  assert.ok(served.has(worker), "Q2 worker never loaded");
  assert.ok(served.has("/pkg/wasm_quarto_hub_client_bg.wasm"), "Q2 WASM never loaded");
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise(ready => server.close(ready));
}
