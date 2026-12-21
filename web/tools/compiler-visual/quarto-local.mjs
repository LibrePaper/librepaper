// Run with Node after generating web/src/lib/paraglide. Only the fixtures
// below execute. This exercises the desktop HTML command and result pairing.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitResults, tagCells } from "../../src/lib/quarto-results.js";

import { quartoSidecar, QUARTO_SIDECAR } from "../../src/lib/engines/quarto.js";
import { call, handOver, validateExports } from "../../src/lib/renderer-wasm.js";

const modulePath = process.env.LIBREPAPER_MARKDOWN_WASM || new URL("../../wasm/markdown.wasm", import.meta.url);
const { instance } = await WebAssembly.instantiate(await readFile(modulePath), {});
const wasm = validateExports(instance.exports, String(modulePath));
const main = "paper.qmd";

async function draft(source, record, expected, stale = false) {
  const files = { [main]: source };
  const sidecar = await quartoSidecar(source, { path: main, files, results: record });
  assert.deepEqual(sidecar.outputs.map(o => o.stale), [false, stale]);
  handOver(wasm, { main, texts: { ...files, [QUARTO_SIDECAR]: JSON.stringify(sidecar) } });
  const page = call(wasm, "compile", source, "Local Quarto trial");
  assert.ok(page.ok, JSON.stringify(page.diagnostics));
  assert.equal(page.kind, "html");
  const body = page.text.split(/<body\b[^>]*>/i).at(-1);
  assert.match(body, /visibleoperand/);
  assert.doesNotMatch(body, /hiddenoperand/);
  const results = body.replace(/<[^>]*>/g, " ").match(/\b(?:949|703|851)\b/g);
  assert.deepEqual(results, ["949", expected]);
  assert.equal(/class="[^"]*cell-output-stale/.test(body), stale);
  if (source.includes("Revised prose.")) assert.match(body, /Revised prose\./);
}

const refresh = process.argv.includes("--cache-refresh");
for (const engine of ["r", "python"]) {
  const cwd = await mkdtemp(join(tmpdir(), "lp-quarto-" + engine + "-"));
  let previous;
  try {
    for (const factor of [19, 23]) {
      const source = [
        "---", "execute:", "  cache: true", "---", "",
        "```{" + engine + "}", "#| label: visible", "visibleoperand = 73", "print(visibleoperand * 13)", "```", "",
        "```{" + engine + "}", "#| label: hidden", "#| echo: false",
        "hiddenoperand = 37", "print(hiddenoperand * " + factor + ")", "```", "",
      ].join("\n");
      if (previous) await draft(source, previous, "703", true);
      const files = { [main]: source };
      const tagged = tagCells({ main, texts: files });
      await writeFile(join(cwd, main), tagged.texts[main]);
      const args = ["render", main, "--to", "html", "--embed-resources", "--standalone"];
      if (previous && refresh) args.push("--cache-refresh");
      const start = performance.now();
      execFileSync("quarto", args, { cwd, timeout: 120000, stdio: ["ignore", "ignore", "inherit"] });
      const ms = Math.round(performance.now() - start);
      const html = await readFile(join(cwd, "paper.html"), "utf8");
      assert.match(html, /visibleoperand/, "visible cell should echo");
      assert.doesNotMatch(html, /hiddenoperand/, "echo false leaked source");
      const split = await splitResults(html, source, { path: main, files });
      assert.ok(split.ok, split.reason);
      const record = JSON.parse(JSON.stringify(split.record));
      const cells = record.cells;
      assert.deepEqual(cells.map(c => c.label), ["visible", "hidden"]);
      const output = cells.map(c => c.html.replace(/<[^>]+>/g, "").trim().replace(/^\[1\]\s*/, ""));
      assert.deepEqual(output, ["949", String(37 * factor)]);
      if (previous) {
        assert.equal(previous.cells[0].fingerprint, cells[0].fingerprint);
        assert.notEqual(previous.cells[1].fingerprint, cells[1].fingerprint);
      }
      await draft(source, record, output[1]);
      await draft(source.replace("\n\n", "\n\nRevised prose.\n\n"), record, output[1]);
      console.log(JSON.stringify({ engine, ms, refresh: args.includes("--cache-refresh"), output,
        drafts: previous ? ["stale", "fresh", "prose"] : ["fresh", "prose"] }));
      previous = record;
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
