import assert from "node:assert/strict";
import { archiveProject, archiveSelection, expandArchives } from "../../src/lib/project-upload.js";
const config = {
  extensions: [".md", ".html", ".qmd", ".tex", ".typ"],
  text_extensions: [".md", ".html", ".qmd", ".tex", ".typ", ".bib", ".csv", ".json", ".yml"],
  asset_extensions: [".png", ".pdf"], derived_extensions: [".aux", ".log"],
  log_quota_bytes: 10000, storage: { per_owner: 10000 }, max_files: 200,
};
const entries = (files) => Object.entries(files).map(([path, value]) => ({ path, bytes: typeof value === "string" ? new TextEncoder().encode(value) : value }));
const project = (files) => archiveProject(entries(files), config);
const select = (value, opening = value.opening, limits = config) => archiveSelection(value, opening, limits);

const latex = project({ "paper/main.tex": "Title", "paper/refs.bib": "References", "paper/fig.png": new Uint8Array([1,2]), "paper/main.pdf": "generated", "paper/main.aux": "aux", "paper/.git/config": "private", "__MACOSX/._main.tex": "metadata" });
assert.equal(latex.opening, "main.tex");
assert.equal(latex.root, "paper", "the wrapper folder is reported and stripped");
assert.deepEqual(select(latex).files.map((file) => file.path), ["main.tex", "refs.bib", "fig.png"]);
assert.ok(select(latex).skipped.includes("main.pdf"));
assert.deepEqual(latex.candidates, ["main.tex"]);
const ambiguous = project({ "one.md": "First", "two.md": "Second", "refs.bib": "References" });
assert.equal(ambiguous.opening, "one.md", "the first document at the top opens");
assert.equal(ambiguous.root, "", "no wrapper folder means no root");
assert.deepEqual(ambiguous.candidates, ["one.md", "two.md"]);
assert.equal(select(ambiguous).files.length, 3);
const nested = project({ "chapters/paper.tex": "Text", "fig.png": "Image" });
assert.equal(nested.opening, "chapters/paper.tex", "a nested document opens when nothing is at the top");
assert.deepEqual(nested.candidates, ["chapters/paper.tex"]);
assert.equal(select(nested).files.length, 2);
// The opening file decides which generated PDF is left out: the one beside it.
const documents = project({ "a.tex": "First", "b.tex": "Second", "a.pdf": "generated", "b.pdf": new Uint8Array([5]) });
assert.equal(documents.opening, "a.tex");
assert.deepEqual(select(documents).files.map((file) => file.path), ["a.tex", "b.tex", "b.pdf"]);
assert.deepEqual(select(documents).skipped, ["a.pdf"]);
assert.throws(() => project({ "refs.bib": "References" }), /no supported document/);
assert.throws(() => project({ "main.md": "a", "MAIN.md": "b" }), /share one name/);

const quarto = project({ "main.qmd": "# Source", "main.html": "Generated", "main.md": "Generated", "refs.bib": "References", "data.csv": "private", "_freeze/result.json": "cache", "_site/index.html": "generated", "figure.png": new Uint8Array([3,4]) });
assert.equal(quarto.opening, "main.qmd");
assert.deepEqual(select(quarto).files.map((file) => file.path), ["main.qmd", "refs.bib", "figure.png"]);
const scripts = project({ "main.qmd": "# Source", "analysis.R": "fit()", "model.py": "fit()", "fit.jl": "fit()" });
assert.deepEqual(select(scripts).files.map((file) => file.path), ["main.qmd"], "scripts stay out of an uploaded Quarto project");
const siblings = project({ "paper.qmd": "# Source", "paper.html": "Generated", "notes.typ": "Typst", "appendix.tex": "LaTeX", "page.html": "Page", "_freeze/x.json": "cache", "data.docx": "binary" });
assert.deepEqual(select(siblings, "paper.qmd").files.map((file) => file.path), ["paper.qmd", "notes.typ", "appendix.tex", "page.html"]);
const explicit = project({ "main.qmd": "# Source", "data.csv": "shared", ".librepaper-share.json": '{"include":["data.csv"]}' });
assert.ok(select(explicit).files.some((file) => file.path === "data.csv"));
assert.throws(() => select(project({ "main.qmd": "# Source", ".librepaper-share.json": '{"include":["missing.csv"]}' })), /missing/);
assert.throws(() => project({ "main.qmd": "# Source", ".librepaper-share.json": '{"include":"data.csv"}' }), /include list/);
assert.throws(() => select(latex, latex.opening, { ...config, max_files: 2 }), /hold 2 files/);
assert.throws(() => select(project({ "main.md": new Uint8Array([255]) })), /UTF-8/);
// A ZIP dropped into a project's explorer becomes the files inside it, with
// the wrapper folder stripped and the rendered output left behind, and the
// folders it needs named parents first. Nothing asks which file to open: the
// project keeps its own.
{
  const archive = { file: "archive bytes", path: "paper.zip" };
  const plain = { file: "figure bytes", path: "extra.png" };
  const opened = await expandArchives([archive, plain], config, async (file, limits) => {
    assert.equal(file, "archive bytes");
    assert.equal(limits.maxBytes, config.log_quota_bytes + config.storage.per_owner);
    return entries({
      "paper/main.qmd": "# Source",
      "paper/main.html": "Generated",
      "paper/chapters/one.qmd": "# One",
      "paper/fig/plot.png": new Uint8Array([1, 2]),
      "paper/_freeze/cache.json": "cache",
    });
  });
  assert.deepEqual(opened.files.map((item) => item.path), ["main.qmd", "chapters/one.qmd", "fig/plot.png", "extra.png"]);
  assert.deepEqual(opened.folders, ["chapters", "fig"]);
  assert.deepEqual(opened.roots, ["paper"]);
  assert.ok(opened.skipped.includes("main.html"), "rendered output is reported as skipped");
  assert.ok(opened.skipped.includes("_freeze/cache.json"), "generated folders are reported as skipped");
  assert.equal(opened.files.at(-1).file, "figure bytes", "a file that is not an archive is passed through untouched");
  assert.equal(opened.files[0].file.name, "main.qmd", "each extracted file is named by its own basename");
}

// An archive whose candidates are ambiguous still imports: the drop is about
// the files, and the destination project keeps its own open file.
{
  const opened = await expandArchives([{ file: null, path: "two.zip" }], config, async () =>
    entries({ "one.md": "First", "two.md": "Second" }));
  assert.deepEqual(opened.files.map((item) => item.path), ["one.md", "two.md"]);
}

// A refusal inside the archive refuses the import whole, before anything is
// written.
{
  await assert.rejects(
    expandArchives([{ file: null, path: "bad.zip" }], config, async () => entries({ "refs.bib": "References" })),
    /no supported document/,
  );
}

// A file the rules do not keep (a script, a figure format, a Makefile) is left
// out and the rest of the archive is imported. A malformed name still refuses it.
{
  const latexOmitted = project({ "main.tex": "Title", "refs.bib": "References", "plot.py": "plot()", "fig.eps": "figure", "Makefile": "all:" });
  const chosen = select(latexOmitted);
  assert.deepEqual(chosen.files.map((file) => file.path), ["main.tex", "refs.bib"]);
  assert.deepEqual(chosen.skipped.sort(), ["Makefile", "fig.eps", "plot.py"]);
  assert.throws(() => select(project({ "main.tex": "Title", "a//b.py": "plot()" })), /a\/\/b\.py/);
}

// The archive's omitted list names what the person is told about, without the
// OS and version-control metadata that is dropped silently.
{
  const opened = await expandArchives([{ file: null, path: "paper.zip" }], config, async () =>
    entries({ "main.tex": "Title", "plot.py": "plot()", ".DS_Store": "metadata" }));
  assert.deepEqual(opened.files.map((item) => item.path), ["main.tex"]);
  assert.deepEqual(opened.omitted, ["plot.py"]);
  assert.ok(opened.skipped.includes("plot.py"));
  assert.ok(opened.skipped.includes(".DS_Store"));
}

console.log("project-upload: opening file, wrapper folders, exclusions, Quarto sharing, separate limits, explorer imports, and omitted files passed");
