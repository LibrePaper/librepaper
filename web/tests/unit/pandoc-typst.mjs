import assert from "node:assert/strict";
import { generatedDiagnostics, pandocPath, pandocWarningDiagnostics, typstTree } from "../../src/lib/pandoc/typst.js";
import { startBuild } from "../../src/lib/build-steps.js";
import { m } from "../../src/lib/paraglide/messages.js";

const calls = [];
const run = async (options, files) => {
  calls.push({ options, files });
  return { output: new TextEncoder().encode("#set page()\n"), warnings: [], stderr: "" };
};
const last = () => calls.at(-1);

// The Typst source sits beside the main file and is the new main.
{
  const tree = {
    main: "paper/main.md",
    texts: { "paper/main.md": "# Title\n", "paper/refs.bib": "@book{a}" },
    assets: { "paper/fig.png": Uint8Array.of(1) },
    urls: { "paper/fig.png": "blob:x" },
  };
  const out = await typstTree(tree, { from: "markdown", run });
  assert.equal(out.main, "paper/main.pandoc.typ");
  assert.equal(out.texts["paper/main.pandoc.typ"], "#set page()\n");
  assert.equal(out.texts["paper/main.md"], "# Title\n");
  assert.equal(out.assets, tree.assets);
  assert.deepEqual(out.urls, tree.urls);
  const { options, files } = last();
  assert.equal(options.from, "markdown");
  assert.equal(options.to, "typst");
  assert.equal(options.standalone, true);
  assert.deepEqual(options["input-files"], ["paper/main.md"]);
  assert.deepEqual(options["resource-path"], ["paper"]);
  assert.equal(options.citeproc, undefined);
  assert.equal(options.variables["header-includes"], "#set bibliography(title: none)");
  assert.equal("bibliographystyle" in options.variables, false);
  assert.deepEqual(Object.keys(files).sort(), ["paper/fig.png", "paper/main.md", "paper/refs.bib"]);
}

// A document at the root resolves from ".".
{
  const out = await typstTree({ main: "main.qmd", texts: { "main.qmd": "hi" }, assets: {} }, { from: "markdown", run });
  assert.equal(out.main, "main.pandoc.typ");
  assert.deepEqual(last().options["resource-path"], ["."]);
}

// An existing file is never overwritten.
{
  const tree = { main: "a/main.md", texts: { "a/main.md": "x", "a/main.pandoc.typ": "mine" }, assets: { "a/main.pandoc-2.typ": Uint8Array.of(1) } };
  assert.equal(pandocPath(tree, "typ"), "a/main.pandoc-3.typ");
  const out = await typstTree(tree, { from: "markdown", run });
  assert.equal(out.main, "a/main.pandoc-3.typ");
  assert.equal(out.texts["a/main.pandoc.typ"], "mine");
}

// Weavon's WebAssembly build titles the abstract in English, so a French or other paper gets its own heading.
{
  const title = async (front) => {
    await typstTree({ main: "main.md", texts: { "main.md": `---\n${front}\n---\n\nBody\n` }, assets: {} }, { from: "markdown", run });
    return last().options.variables["abstract-title"];
  };
  assert.equal(await title("lang: fr\nabstract: Un résumé."), "Résumé");
  assert.equal(await title("lang: fr-CA\nabstract: Un résumé."), "Résumé");
  assert.equal(await title("lang: fr\nabstract: Un résumé.\nabstract-title: Synthèse"), undefined, "the author's own title is left to the document");
  assert.equal(await title("lang: en\nabstract: An abstract."), undefined);
  assert.equal(await title("lang: fr\ntitle: Sans résumé"), undefined);
}

// The style comes from `csl` before `bibliography-style`.
{
  const style = async (front) => {
    await typstTree({ main: "main.md", texts: { "main.md": `---\n${front}\n---\n\nBody\n` }, assets: {} }, { from: "markdown", run });
    return last().options.variables.bibliographystyle;
  };
  assert.equal(await style("csl: apa\nbibliography-style: ieee"), "apa");
  assert.equal(await style("bibliography-style: ieee"), "ieee");
  assert.equal(await style("title: Plain"), undefined);
}

// HTML input has no front matter and reads from "html".
{
  const out = await typstTree({ main: "site/index.html", texts: { "site/index.html": "<p>x</p>" }, assets: {} }, { from: "html", run });
  assert.equal(out.main, "site/index.pandoc.typ");
  assert.equal(last().options.from, "html");
  assert.equal("bibliographystyle" in last().options.variables, false);
}

// Pandoc's warnings come back on the tree; none is placed on a line.
{
  const warnings = [{ type: "CiteprocWarning", verbosity: "WARNING", message: "citation nokey not found", pretty: "Citeproc: citation nokey not found" }];
  const warned = async () => ({ output: new TextEncoder().encode("#set page()\n"), warnings, stderr: "" });
  const out = await typstTree({ main: "main.md", texts: { "main.md": "x" }, assets: {} }, { from: "markdown", run: warned });
  assert.deepEqual(out.pandocWarnings, warnings);
  const none = await typstTree({ main: "main.md", texts: { "main.md": "x" }, assets: {} }, { from: "markdown", run });
  assert.deepEqual(none.pandocWarnings, []);
}

// Pandoc warnings become warning diagnostics on the user's document, with no line.
{
  const warnings = [
    { type: "DuplicateIdentifier", verbosity: "WARNING", contents: "intro", source: "main.md", line: 12, column: 1, pretty: "Duplicate identifier 'intro' at main.md line 12 column 1" },
    { type: "CiteprocWarning", verbosity: "WARNING", message: "citation nokey not found", pretty: undefined },
    { type: "SomethingElse", verbosity: "INFO" },
    { type: "Bare", verbosity: "WARNING" },
  ];
  const out = pandocWarningDiagnostics(warnings, "paper/main.md");
  assert.deepEqual(out, [
    { severity: "warning", message: "Duplicate identifier 'intro' at main.md line 12 column 1", hints: [], file: "paper/main.md", line: 0, column: 0, end_line: 0, end_column: 0, source: "pandoc", code: "DuplicateIdentifier" },
    { severity: "warning", message: "citation nokey not found", hints: [], file: "paper/main.md", line: 0, column: 0, end_line: 0, end_column: 0, source: "pandoc", code: "CiteprocWarning" },
    { severity: "warning", message: "Bare", hints: [], file: "paper/main.md", line: 0, column: 0, end_line: 0, end_column: 0, source: "pandoc", code: "Bare" },
  ]);
  assert.deepEqual(pandocWarningDiagnostics(undefined, "main.md"), []);
}

// Typst errors in the generated file move to the user's document; "" and the generated path both count.
{
  const generated = "paper/main.pandoc.typ";
  const diagnostics = [
    { severity: "error", message: "unknown variable: foo", hints: ["check spelling"], file: "", line: 7, column: 3, end_line: 7, end_column: 6 },
    { severity: "error", message: "file not found", hints: [], file: generated, line: 0, column: 0, end_line: 0, end_column: 0 },
    { severity: "error", message: "bad image", hints: [], file: "paper/chapter.typ", line: 4, column: 1, end_line: 4, end_column: 2 },
  ];
  const out = generatedDiagnostics(diagnostics, { generated, source: "paper/main.md" });
  assert.deepEqual(out[0], {
    severity: "error",
    message: "unknown variable: foo",
    hints: [m.renderers_generated_typst_hint({ line: 7 }), "check spelling"],
    file: "paper/main.md",
    line: 0,
    column: 0,
    end_line: 0,
    end_column: 0,
  });
  assert.equal(out[1].file, "paper/main.md");
  assert.deepEqual(out[1].hints, [m.renderers_generated_typst_hint_noline()]);
  assert.equal(out[2], diagnostics[2]);
  // Not placed by the compiler at all: moved to the document, with no hint.
  const unplaced = generatedDiagnostics([{ severity: "error", message: "x", hints: [], file: "", line: 0 }], { generated, source: "main.md" })[0];
  assert.equal(unplaced.file, "main.md");
  assert.deepEqual(unplaced.hints, []);
}

// The conversion is a Pandoc step; its warnings are counted on that step.
{
  const warned = async () => ({
    output: new TextEncoder().encode("x"),
    warnings: [{ verbosity: "WARNING", message: "a" }, { verbosity: "INFO", message: "b" }, { verbosity: "WARNING", message: "c" }],
    stderr: "",
  });
  const steps = startBuild("pdf");
  await typstTree({ main: "a.md", texts: { "a.md": "hi" }, assets: {} }, { from: "markdown", run: warned, steps });
  const [step, ...rest] = steps.list();
  assert.equal(rest.length, 0);
  assert.equal(step.kind, "pandoc");
  assert.equal(step.status, "done");
  assert.equal(step.reason, m.pandoc_step_warnings({ count: 2 }));
  steps.finish();

  const clean = startBuild("pdf");
  await typstTree({ main: "a.md", texts: { "a.md": "hi" }, assets: {} }, { from: "markdown", run, steps: clean });
  assert.equal(clean.list()[0].reason, "");
  clean.finish();

  const broken = startBuild("pdf");
  await assert.rejects(typstTree({ main: "a.md", texts: {}, assets: {} }, { from: "markdown", run: async () => { throw new Error("boom"); }, steps: broken }));
  assert.equal(broken.list()[0].status, "failed");
  assert.equal(broken.list()[0].reason, "boom");
  broken.finish();
}

// Before Pandoc's module has started, an engine step says it is loading. The
// conversion step begins when the start arrives, and the engine step ends.
{
  const steps = startBuild("pdf");
  let start = null;
  const waiting = (options, files, { onstart }) => new Promise((resolve) => {
    start = () => {
      onstart();
      resolve({ output: new TextEncoder().encode("#set page()\n"), warnings: [], stderr: "" });
    };
  });
  const pending = typstTree({ main: "a.md", texts: { "a.md": "hi" }, assets: {} }, { from: "markdown", run: waiting, steps, loaded: () => false });
  const [engine] = steps.list();
  assert.equal(engine.kind, "engine");
  assert.equal(engine.status, "running");
  assert.equal(engine.label, m.wait_stage_loading_engine({ engine: "Weavon" }));
  start();
  await pending;
  const list = steps.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].kind, "engine");
  assert.equal(list[0].status, "done");
  assert.equal(list[1].kind, "pandoc");
  assert.equal(list[1].status, "done");
  steps.finish();
}

// A failure before the start leaves the engine step failed, and no conversion step runs.
{
  const steps = startBuild("pdf");
  const failing = async () => { throw new Error("download failed"); };
  await assert.rejects(typstTree({ main: "a.md", texts: { "a.md": "hi" }, assets: {} }, { from: "markdown", run: failing, steps, loaded: () => false }), { message: "download failed" });
  const list = steps.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].kind, "engine");
  assert.equal(list[0].status, "failed");
  assert.equal(list[0].reason, "download failed");
  steps.finish();
}
