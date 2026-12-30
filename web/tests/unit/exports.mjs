import assert from "node:assert/strict";
import { EXPORT_TARGETS, exportAvailability, exportFile, madeLocally, unrunCells } from "../../src/lib/reader/exports.js";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";

// The Typst adapter lists figures only once its parser is loaded.
await loadTypstSyntaxForTests();

const all = (...formats) => (format) => formats.includes(format);

// Availability: every format against every target.
{
  const rich = { converter: true, compiler: all("latex", "typst", "markdown", "quarto") };
  for (const format of ["latex", "typst", "markdown", "quarto", "html"]) {
    for (const target of EXPORT_TARGETS) {
      assert.deepEqual(exportAvailability(format, target, rich), { ok: true }, `${format} to ${target}`);
    }
  }
  for (const format of ["text", ""]) {
    for (const target of EXPORT_TARGETS) assert.equal(exportAvailability(format, target, rich).ok, false);
  }
  const noConverter = { converter: false, compiler: all("latex", "typst", "markdown", "quarto") };
  assert.equal(exportAvailability("latex", "pdf", noConverter).ok, true);
  assert.equal(exportAvailability("latex", "docx", noConverter).ok, false);
  assert.equal(exportAvailability("typst", "html", noConverter).ok, true);
  assert.equal(exportAvailability("typst", "docx", noConverter).ok, false);
  assert.equal(exportAvailability("markdown", "html", noConverter).ok, true);
  assert.equal(exportAvailability("markdown", "pdf", noConverter).ok, false);
  assert.equal(exportAvailability("html", "html", noConverter).ok, true);
  assert.equal(exportAvailability("html", "pdf", noConverter).ok, false);
  assert.equal(exportAvailability("html", "docx", noConverter).ok, false);
  const noLatex = { converter: true, compiler: all("typst", "markdown", "quarto") };
  for (const target of EXPORT_TARGETS) assert.equal(exportAvailability("latex", target, noLatex).ok, false);
  assert.equal(exportAvailability("typst", "pdf", noLatex).ok, true);
  // Markdown to PDF needs the Typst renderer, not the Markdown one.
  const onlyMarkdown = { converter: true, compiler: all("markdown") };
  assert.equal(exportAvailability("markdown", "pdf", onlyMarkdown).ok, false);
  assert.equal(exportAvailability("markdown", "docx", onlyMarkdown).ok, true);
  const reason = exportAvailability("typst", "pdf", { converter: true, compiler: all() }).reason;
  assert.equal(typeof reason, "string");
  assert.equal(exportAvailability("latex", "rtf", rich).ok, false);
}

// Org renders to HTML; its Word file goes through Pandoc. Its PDF goes through Pandoc and LaTeX, or Pandoc and Typst without a LaTeX compiler.
{
  const org = { converter: true, compiler: all("org", "latex") };
  for (const target of EXPORT_TARGETS) assert.deepEqual(exportAvailability("org", target, org), { ok: true }, `org to ${target}`);
  assert.deepEqual(exportAvailability("org", "pdf", { converter: true, compiler: all("org", "typst") }), { ok: true }, "org PDF through Typst");
  assert.equal(exportAvailability("org", "pdf", { converter: true, compiler: all("org") }).ok, false, "no LaTeX and no Typst, no Org PDF");
  assert.equal(exportAvailability("org", "pdf", { converter: false, compiler: all("org", "latex", "typst") }).ok, false, "no converter, no Org PDF");
  assert.equal(exportAvailability("org", "docx", { converter: false, compiler: all("org") }).ok, false);
  assert.equal(exportAvailability("org", "html", { converter: true, compiler: all("latex", "typst") }).ok, false, "the HTML page needs the Org renderer");
}

// A format that renders on this computer offers the files its command makes, whatever this browser can render.
{
  // A deployment with no browser LaTeX, and the converter.
  const noLatex = { converter: true, compiler: all("typst", "markdown", "quarto") };
  assert.equal(exportAvailability("latex", "pdf", noLatex).ok, false, "no browser LaTeX and no local build");
  assert.deepEqual(exportAvailability("latex", "pdf", { ...noLatex, local: true }), { ok: true }, "the local command makes the PDF");
  // Run code off, or the format set to the browser, is the browser rule as it was.
  assert.equal(exportAvailability("latex", "pdf", { ...noLatex, local: false }).ok, false);
  // The LaTeX command makes a PDF only, so the HTML page and the Word file follow the browser rule.
  assert.equal(exportAvailability("latex", "html", { ...noLatex, local: true }).ok, false);
  assert.equal(exportAvailability("latex", "docx", { ...noLatex, local: true }).ok, false);
  const withLatex = { converter: true, compiler: all("latex", "typst", "markdown", "quarto") };
  assert.equal(exportAvailability("latex", "html", { ...withLatex, local: true }).ok, true);
  assert.equal(exportAvailability("latex", "docx", { ...withLatex, local: true }).ok, true);
  assert.equal(exportAvailability("latex", "docx", { converter: false, compiler: all("latex"), local: true }).ok, false, "a Word file needs the converter when the command does not make it");
  // The Typst commands (Calepin) make a PDF and an HTML page; the Word file follows the browser rule.
  assert.equal(exportAvailability("typst", "pdf", { converter: true, compiler: all("latex"), local: true }).ok, true);
  assert.equal(exportAvailability("typst", "html", { converter: true, compiler: all("latex"), local: true }).ok, true);
  assert.equal(exportAvailability("typst", "docx", { converter: true, compiler: all("latex"), local: true }).ok, false);
  // Quarto has no browser engine on a deployment without one, and its commands make every output.
  const bare = { converter: false, compiler: all() };
  for (const target of EXPORT_TARGETS) {
    assert.equal(exportAvailability("quarto", target, bare).ok, false, `quarto to ${target} in the browser`);
    assert.deepEqual(exportAvailability("quarto", target, { ...bare, local: true }), { ok: true }, `quarto to ${target} on this computer`);
    assert.deepEqual(exportAvailability("markdown", target, { ...bare, local: true }), { ok: true }, `markdown to ${target} on this computer`);
  }
  // Authored HTML has no command: its Word file and PDF follow the browser rule.
  assert.equal(exportAvailability("html", "pdf", { ...bare, local: true }).ok, false);
  assert.equal(exportAvailability("html", "docx", { ...bare, local: true }).ok, false);
  assert.equal(exportAvailability("html", "html", { ...bare, local: true }).ok, true);
  // Only what the app's table lists is made there. A command that declares more makes more.
  const pdfOnly = { latex: ["pdf"], quarto: ["pdf"] };
  assert.equal(exportAvailability("quarto", "html", { ...bare, local: true, outputs: pdfOnly }).ok, false);
  assert.equal(exportAvailability("quarto", "docx", { ...bare, local: true, outputs: pdfOnly }).ok, false);
  assert.equal(exportAvailability("quarto", "pdf", { ...bare, local: true, outputs: pdfOnly }).ok, true);
  const withDocx = { latex: ["pdf", "docx"] };
  assert.equal(exportAvailability("latex", "docx", { ...noLatex, local: true, outputs: withDocx }).ok, true);
  assert.equal(exportAvailability("latex", "html", { ...noLatex, local: true, outputs: withDocx }).ok, false);
  // Text is never exportable, even from a local build.
  assert.equal(exportAvailability("text", "pdf", { ...bare, local: true, outputs: { text: ["pdf"] } }).ok, false);
  // The export and the menu share one answer.
  assert.equal(madeLocally("latex", "pdf", true), true);
  assert.equal(madeLocally("latex", "pdf", false), false);
  assert.equal(madeLocally("latex", "html", true), false);
  assert.equal(madeLocally("quarto", "docx", true), true);
  assert.equal(madeLocally("html", "pdf", true), false);
}

const pdfBytes = Uint8Array.of(37, 80, 68, 70);
const docxBytes = Uint8Array.of(80, 75);
const makeRun = () => {
  const calls = [];
  const run = async (options, files) => {
    calls.push({ options, files });
    const output = options.to === "docx" ? docxBytes : new TextEncoder().encode("#set page()\n");
    return { output, warnings: [], stderr: "" };
  };
  run.calls = calls;
  return run;
};
const makeRender = (result) => {
  const calls = [];
  const render = async (tree, title, options) => {
    calls.push({ tree, title, options });
    return typeof result === "function" ? result(tree, options) : result;
  };
  render.calls = calls;
  return render;
};
const base = { title: "Paper", slug: "paper", preview: null, previewCurrent: false };
const mdTree = { main: "doc/main.md", texts: { "doc/main.md": "x" }, assets: { "doc/f.png": Uint8Array.of(1) } };

// A current preview of the right kind is reused without rendering.
{
  const render = makeRender({});
  const file = await exportFile({ ...base, target: "pdf", format: "typst", tree: mdTree, preview: { kind: "pdf", bytes: pdfBytes }, previewCurrent: true, render, run: makeRun() });
  assert.equal(file.name, "paper.pdf");
  assert.equal(file.blob.type, "application/pdf");
  assert.equal(render.calls.length, 0);
  const html = await exportFile({ ...base, target: "html", format: "markdown", tree: mdTree, preview: { kind: "html", html: "<p>x</p>" }, previewCurrent: true, render, run: makeRun() });
  assert.equal(html.name, "paper.html");
  assert.equal(await html.blob.text(), "<p>x</p>");
  assert.equal(render.calls.length, 0);
  // A stale preview is not reused.
  const stale = makeRender({ pdf: pdfBytes, diagnostics: [] });
  await exportFile({ ...base, target: "pdf", format: "latex", tree: mdTree, preview: { kind: "pdf", bytes: Uint8Array.of(9) }, previewCurrent: false, render: stale, run: makeRun() });
  assert.equal(stale.calls.length, 1);
}

// PDF routes.
{
  const render = makeRender({ pdf: pdfBytes, diagnostics: [] });
  await exportFile({ ...base, target: "pdf", format: "latex", tree: mdTree, render, run: makeRun() });
  assert.deepEqual(render.calls[0].options, { format: "pdf", project: "", exact: true });
  await exportFile({ ...base, target: "pdf", format: "quarto", tree: mdTree, render, run: makeRun() });
  assert.deepEqual(render.calls[1].options, { format: "pdf", project: "", buildPreferences: { backend: "browser", output: "pdf" }, exact: true });
  // Authored HTML goes through Pandoc to Typst, and the Typst tree is rendered.
  const run = makeRun();
  const htmlTree = { main: "site/index.html", texts: { "site/index.html": "<p>x</p>" }, assets: {} };
  const file = await exportFile({ ...base, target: "pdf", format: "html", tree: htmlTree, render, run });
  assert.equal(run.calls[0].options.from, "html");
  assert.equal(render.calls[2].tree.main, "site/index.pandoc.typ");
  assert.equal(file.name, "paper.pdf");
}

// A local export sends the tree as given: no run figures, no placeholders.
{
  const render = makeRender({ pdf: Uint8Array.of(1), diagnostics: [] });
  const tree = { main: "doc/main.qmd", texts: { "doc/main.qmd": "![a](plot.png)\n" }, assets: {} };
  const file = await exportFile({ ...base, target: "pdf", format: "quarto", tree, local: true, resultsFiles: [{ path: "doc/plot.png", base64: "AA==" }], render, run: makeRun() });
  assert.deepEqual(file.missing, []);
  assert.deepEqual(render.calls[0].tree.assets, {});
}

// A target the command does not make falls back to the browser, so it is filled even when local.
{
  const render = makeRender({ html: "<p>made</p>", diagnostics: [] });
  const tree = { main: "doc/main.typ", texts: { "doc/main.typ": "#image(\"plot.png\")\n" }, assets: {} };
  await exportFile({ ...base, target: "docx", format: "typst", tree, local: true, resultsFiles: [{ path: "doc/plot.png", base64: "AA==" }], render, run: makeRun() }).catch(() => {});
  assert.ok("doc/plot.png" in render.calls[0].tree.assets, "the run's figure is in the tree");
}

// HTML routes.
{
  const render = makeRender({ html: "<p>made</p>", diagnostics: [] });
  const typst = await exportFile({ ...base, target: "html", format: "typst", tree: mdTree, render, run: makeRun() });
  assert.deepEqual(render.calls[0].options, { format: "html", project: "", exact: true });
  assert.equal(await typst.blob.text(), "<p>made</p>");
  await exportFile({ ...base, target: "html", format: "markdown", tree: mdTree, render, run: makeRun() });
  assert.equal(render.calls[1].options.buildPreferences.output, "html");
  assert.equal(render.calls[1].options.exact, true);
  // Authored HTML is exported verbatim, with nothing rendered.
  const untouched = makeRender({});
  const authored = await exportFile({
    ...base, target: "html", format: "html",
    tree: { main: "a.html", texts: { "a.html": "<h1>source</h1>" }, assets: {} },
    preview: { kind: "html", html: "<p>painted</p>" }, previewCurrent: true, render: untouched, run: makeRun(),
  });
  assert.equal(await authored.blob.text(), "<h1>source</h1>");
  assert.equal(untouched.calls.length, 0);
}

// DOCX: math spans are rewritten and the HTML is written beside main.
{
  const html = '<p>a <span data-math-style="inline">x &lt; y</span></p><span data-math-style="display">\\frac{1}{2}</span>';
  const render = makeRender({ html, diagnostics: [] });
  const run = makeRun();
  const file = await exportFile({ ...base, target: "docx", format: "markdown", tree: mdTree, render, run });
  assert.equal(file.name, "paper.docx");
  assert.match(file.blob.type, /wordprocessingml/);
  const { options, files } = run.calls[0];
  assert.equal(options.from, "html");
  assert.equal(options.to, "docx");
  assert.deepEqual(options["input-files"], ["doc/main.pandoc.html"]);
  assert.deepEqual(options["resource-path"], ["doc"]);
  assert.equal(files["doc/main.pandoc.html"],
    '<p>a <math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow></mrow><annotation encoding="application/x-tex">x &lt; y</annotation></semantics></math></p>' +
    '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics><mrow></mrow><annotation encoding="application/x-tex">\\frac{1}{2}</annotation></semantics></math>');
  assert.equal(files["doc/main.md"], "x");
  assert.deepEqual(files["doc/f.png"], Uint8Array.of(1));
  // Authored HTML is converted from its own source.
  const authoredRun = makeRun();
  await exportFile({ ...base, target: "docx", format: "html", tree: { main: "a.html", texts: { "a.html": "<p>hi</p>" }, assets: {} }, render: makeRender({}), run: authoredRun });
  assert.equal(authoredRun.calls[0].files["a.pandoc.html"], "<p>hi</p>");
}

// A failed render rejects with a sentence.
{
  const render = makeRender({ html: null, pdf: null, diagnostics: [{ severity: "error", message: "unknown variable" }, { message: "later" }] });
  await assert.rejects(
    exportFile({ ...base, target: "pdf", format: "typst", tree: mdTree, render, run: makeRun() }),
    { message: "The PDF could not be made: unknown variable" },
  );
  await assert.rejects(
    exportFile({ ...base, target: "html", format: "latex", tree: mdTree, render, run: makeRun() }),
    /^Error: The HTML page could not be made: unknown variable$/,
  );
  await assert.rejects(
    exportFile({ ...base, target: "pdf", format: "typst", tree: mdTree, render: makeRender({ pdf: null }), run: makeRun() }),
    { message: "The PDF could not be made." },
  );
}

// A PDF built from another captured tree cannot cross the export boundary.
{
  const render = makeRender((source) => ({
    pdf: pdfBytes,
    compiledTree: { ...source, texts: { ...source.texts, [source.main]: "different input" } },
  }));
  await assert.rejects(
    exportFile({ ...base, target: "pdf", format: "latex", tree: mdTree, render, run: makeRun() }),
    { message: "The PDF could not be made." },
  );
}

// An export with the desktop build on takes each file the format has a command for from that command.
{
  const qmdTree = { main: "a.qmd", texts: { "a.qmd": "# t" }, assets: {} };
  const local = async (target, result) => {
    const render = makeRender(result);
    const run = makeRun();
    const file = await exportFile({ ...base, slug: "t", target, format: "quarto", tree: qmdTree, project: "slug-x", render, run, local: true });
    assert.equal(run.calls.length, 0);
    assert.deepEqual(render.calls[0].options, {
      format: target,
      project: "slug-x",
      exact: true,
      buildPreferences: { backend: "local", output: target },
    });
    return file;
  };
  const pdf = await local("pdf", { ok: true, pdf: pdfBytes });
  assert.equal(pdf.name, "t.pdf");
  assert.deepEqual(new Uint8Array(await pdf.blob.arrayBuffer()), pdfBytes);
  const html = await local("html", { ok: true, html: "<p>hi</p>" });
  assert.equal(html.name, "t.html");
  assert.equal(await html.blob.text(), "<p>hi</p>");
  const docx = await local("docx", { ok: true, artifact: docxBytes, artifactKind: "docx" });
  assert.equal(docx.name, "t.docx");
  assert.deepEqual(new Uint8Array(await docx.blob.arrayBuffer()), docxBytes);
  await assert.rejects(
    local("pdf", { ok: false, failure: { message: "quarto: boom" } }),
    /quarto: boom/,
  );
  // Without the desktop build the browser route is taken.
  const render = makeRender({ pdf: pdfBytes });
  await exportFile({ ...base, target: "pdf", format: "quarto", tree: qmdTree, render, run: makeRun() });
  assert.deepEqual(render.calls[0].options, {
    format: "pdf",
    project: "",
    exact: true,
    buildPreferences: { backend: "browser", output: "pdf" },
  });
}

// A format with a command only for some outputs takes the browser route for the rest.
{
  const texTree = { main: "a.tex", texts: { "a.tex": "x" }, assets: {} };
  const render = makeRender({ ok: true, pdf: pdfBytes, html: "<p>hi</p>" });
  const run = makeRun();
  const pdf = await exportFile({ ...base, slug: "t", target: "pdf", format: "latex", tree: texTree, project: "slug-x", render, run, local: true });
  assert.equal(pdf.name, "t.pdf");
  assert.deepEqual(render.calls[0].options, { format: "pdf", project: "slug-x", exact: true, buildPreferences: { backend: "local", output: "pdf" } });
  await exportFile({ ...base, slug: "t", target: "html", format: "latex", tree: texTree, project: "slug-x", render, run, local: true });
  assert.deepEqual(render.calls[1].options, { format: "html", project: "slug-x", exact: true });
  assert.equal(run.calls.length, 0);
}

// Cells that a browser export leaves unrun.
{
  const source = "# t\n\n```{r}\n1\n```\n\n```{python}\n2\n```\n\n```\nplain\n```\n";
  assert.equal(unrunCells("quarto", { main: "a.qmd", texts: { "a.qmd": source } }), 2);
  assert.equal(unrunCells("latex", { main: "a.tex", texts: { "a.tex": source } }), 0);
}

// A LaTeX Word file is Pandoc's JSON of the page, tidied, then written to Word.
{
  const page = {
    "pandoc-api-version": [1, 23, 1, 2],
    meta: {},
    blocks: [
      { t: "Header", c: [1, ["t", ["ltx_title", "ltx_title_document"], []], [{ t: "Str", c: "Probe" }]] },
      { t: "Para", c: [{ t: "Str", c: "Body" }] },
    ],
  };
  const calls = [];
  const run = async (options, files) => {
    calls.push({ options, files });
    const output = options.to === "json" ? new TextEncoder().encode(JSON.stringify(page)) : docxBytes;
    return { output, warnings: [], stderr: "" };
  };
  const render = makeRender({ html: "<p>x</p>", diagnostics: [] });
  const tree = { main: "doc/main.tex", texts: { "doc/main.tex": "x" }, assets: {} };
  const file = await exportFile({ ...base, target: "docx", format: "latex", tree, render, run });
  assert.equal(file.name, "paper.docx");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.from, "html");
  assert.equal(calls[0].options.to, "json");
  assert.deepEqual(calls[0].options["input-files"], ["doc/main.pandoc.html"]);
  assert.equal(calls[1].options.from, "json");
  assert.equal(calls[1].options.to, "docx");
  assert.deepEqual(calls[1].options["input-files"], ["doc/main.pandoc.json"]);
  assert.deepEqual(calls[1].options["resource-path"], ["doc"]);
  const sent = JSON.parse(calls[1].files["doc/main.pandoc.json"]);
  assert.deepEqual(sent.meta.title, { t: "MetaInlines", c: [{ t: "Str", c: "Probe" }] });
  assert.deepEqual(sent.blocks, [{ t: "Para", c: [{ t: "Str", c: "Body" }] }]);
}

// A Word file takes the images of an HTML page as files beside it, not as data URLs.
{
  const bytesOf = (base64) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const svg = btoa("<svg/>");
  const html = `<p><img src="data:image/png;base64,${png}"><img src='data:image/png;base64,${png}'><img src="data:image/svg+xml;base64,${svg}"></p>`;
  const tree = { main: "doc/main.html", texts: { "doc/main.html": html }, assets: {} };
  const run = makeRun();
  const file = await exportFile({ ...base, target: "docx", format: "html", tree, render: makeRender({}), run });
  assert.match(file.blob.type, /wordprocessingml/);
  const { options, files } = run.calls[0];
  assert.deepEqual(options["resource-path"], ["doc"]);
  assert.deepEqual(files["doc/librepaper-image-1.png"], bytesOf(png));
  assert.deepEqual(files["doc/librepaper-image-2.svg"], bytesOf(svg));
  assert.equal(files["doc/librepaper-image-3.png"], undefined);
  assert.equal(files["doc/main.pandoc.html"], '<p><img src="librepaper-image-1.png"><img src=\'librepaper-image-1.png\'><img src="librepaper-image-2.svg"></p>');
  assert.equal(files["doc/main.pandoc.html"].includes("data:"), false);
}
