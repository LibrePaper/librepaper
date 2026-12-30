// What a document can be exported as, and how each file is made.
//
// Every source format offers a PDF, an HTML page and a Word file, produced in
// this browser. LaTeX and Typst compile to PDF and render to HTML; Markdown,
// Quarto and authored HTML render to HTML and reach a PDF through Weavon and
// Typst. Org renders to HTML and reaches a PDF through Weavon and LaTeX, or
// through Weavon and Typst where there is no LaTeX compiler; the Org text is
// first rewritten by pandoc/org.js. A Word file is Weavon's reading of the HTML
// page; for LaTeX that page is tidied first (pandoc/latexml.js). Nothing here
// touches the DOM, and nothing is fetched or uploaded: the Reader supplies the
// tree it already holds.
//
// A Quarto export runs on this computer whenever the desktop app has a Run
// directory set, since an export is itself an explicit request. Other formats
// follow the Run code switch, as the preview does: with it on in the desktop
// app and the format set to this computer, a file the format has a command for
// comes from that command, even where this browser has no renderer for it, and
// otherwise it takes the browser route, which does not run code cells.

import { converterAvailable } from "../pandoc/client.js";
import { dirOf, pandocPath, typstTree } from "../pandoc/typst.js";
import { orgLatexTree } from "../pandoc/latex.js";
import { latexmlForWord, latexmlHtmlForPandoc } from "../pandoc/latexml.js";
import { compilerAvailable } from "../renderers.js";
import { LOCAL_OUTPUTS } from "../desktop/client.js";
import { parseQuarto } from "../engines/quarto.js";
import { docxFile, inlineBlobUrls, inlineFigureReferences } from "./downloads.js";
import { figureSyntaxReady, referencedFigures } from "../figure-references.js";
import { fillFigures, placeholderUrl } from "../missing-figures.js";
import { m } from "../paraglide/messages.js";

export const EXPORT_TARGETS = ["pdf", "html", "docx"];

const MARKDOWN_PDF = { backend: "browser", output: "pdf" };
const MARKDOWN_HTML = { backend: "browser", output: "html" };

/// How many executable code cells a Quarto main file holds, which a browser
/// export leaves unrun.
export function unrunCells(format, tree) {
  if (format !== "quarto") return 0;
  const source = tree.texts?.[tree.main];
  if (typeof source !== "string") return 0;
  return parseQuarto(source, { path: tree.main }).cells.length;
}

/// Whether the command on this computer makes `target` for `format`. `local`
/// says the desktop app builds this document there. For other formats the Run
/// code switch decides that; for Quarto, a Run directory does. `outputs` is the
/// table of what each format has a command for. The menu and the export both
/// ask this, so a file the menu offers is the file the export makes.
export function madeLocally(format, target, local, outputs = LOCAL_OUTPUTS) {
  return Boolean(local) && (outputs[format] || []).includes(target);
}

/// Whether `target` can be produced for source `format`.
///
/// `deps.local` says the desktop app builds this document on this computer,
/// and `deps.outputs` is what its commands make (default: the app's table). A
/// file that command makes is available whatever this browser can render;
/// every other file follows the browser rule. `deps.converter` says whether this
/// deployment offers the converter, and `deps.compiler` answers whether a format has
/// a renderer; both default to the live answers. Returns `{ ok: true }` or
/// `{ ok: false, reason }` with one plain sentence.
export function exportAvailability(format, target, deps = {}) {
  const hasConverter = deps.converter ?? converterAvailable();
  const compiler = deps.compiler ?? compilerAvailable;
  if (!EXPORT_TARGETS.includes(target)) return { ok: false, reason: m.exports_kind_not_exportable() };
  if (!["latex", "typst", "markdown", "quarto", "org", "html"].includes(format)) {
    return { ok: false, reason: m.exports_formats_only() };
  }
  if (madeLocally(format, target, deps.local, deps.outputs)) return { ok: true };
  const needs = (...requirements) => {
    for (const [ok, reason] of requirements) if (!ok) return { ok: false, reason };
    return { ok: true };
  };
  const converterNeed = [hasConverter, m.exports_no_converter()];
  const noRenderer = (name) => [compiler(name), m.exports_no_renderer({ name: name === "latex" ? "LaTeX" : name === "typst" ? "Typst" : name === "org" ? "Org" : "Markdown" })];
  // Org renders to one HTML page. Its PDF is Weavon's LaTeX for the Org text,
  // compiled by the LaTeX renderer, or Weavon's Typst compiled by the Typst
  // renderer where there is no LaTeX compiler. Its Word file is Weavon's reading
  // of that HTML page, as for Markdown.
  if (format === "org") {
    if (target === "html") return needs(noRenderer("org"));
    if (target === "pdf") return needs(converterNeed, [compiler("latex") || compiler("typst"), m.exports_no_renderer({ name: "LaTeX" })]);
    return needs(noRenderer("org"), converterNeed);
  }
  if (format === "html") {
    if (target === "html") return { ok: true };
    return target === "pdf" ? needs(noRenderer("typst"), converterNeed) : needs(converterNeed);
  }
  if (format === "latex") return target === "docx" ? needs(noRenderer("latex"), converterNeed) : needs(noRenderer("latex"));
  if (format === "typst") return target === "docx" ? needs(noRenderer("typst"), converterNeed) : needs(noRenderer("typst"));
  // Markdown and Quarto.
  if (target === "html") return needs(noRenderer(format));
  if (target === "pdf") return needs(noRenderer("typst"), converterNeed);
  return needs(noRenderer(format), converterNeed);
}

// A render that produced nothing says why in plain words: the first error
// the compiler reported, or the first thing it had to say at all. A warning
// printed before the error did not stop the render, so it is not the reason.
function failure(result, target) {
  const said = (result?.diagnostics || []).filter((d) => d?.message);
  const message = (said.find((d) => d.severity === "error") || said[0])?.message || result?.failure?.message;
  if (target === "pdf") return new Error(message ? m.exports_pdf_not_made_reason({ message }) : m.exports_pdf_not_made());
  if (target === "html") return new Error(message ? m.exports_html_not_made_reason({ message }) : m.exports_html_not_made());
  return new Error(message ? m.exports_docx_not_made_reason({ message }) : m.exports_docx_not_made());
}

/// Pandoc's HTML reader takes equations only from MathML, and from a MathML
/// element it reads the TeX annotation. The Markdown renderer carries math as
/// TeX in data-attributed spans, so each becomes a MathML shell around its TeX,
/// which Pandoc writes into Word as a native equation.
function pandocMath(html) {
  return html.replace(
    /<span\b[^>]*?\bdata-math-style="(inline|display)"[^>]*>([\s\S]*?)<\/span>/g,
    (_whole, style, tex) => `<math xmlns="http://www.w3.org/1998/Math/MathML"${style === "display" ? ' display="block"' : ""}>` +
      `<semantics><mrow></mrow><annotation encoding="application/x-tex">${tex}</annotation></semantics></math>`,
  );
}

/// The images of an HTML page written as data URLs become files beside the page.
/// Weavon limits a document to 16 MiB, and a page of large images passes that.
/// Each src that holds an image data URL is given a short name, and a URL that
/// repeats keeps its name. Returns the new page and the files by project path.
function linkedImages(html, tree) {
  const folder = dirOf(tree.main);
  const prefix = folder === "." ? "" : `${folder}/`;
  const taken = (name) => `${prefix}${name}` in (tree.texts || {}) || `${prefix}${name}` in (tree.assets || {});
  const names = new Map();
  const files = {};
  let count = 0;
  const nameFor = (url, type, data) => {
    if (!names.has(url)) {
      const ext = { "svg+xml": "svg", jpeg: "jpg" }[type] ?? type;
      let name;
      do {
        count += 1;
        name = `librepaper-image-${count}.${ext}`;
      } while (taken(name));
      names.set(url, name);
      files[prefix + name] = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    }
    return names.get(url);
  };
  const page = html.replace(
    /\bsrc=(["'])data:image\/([a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)\1/g,
    (_whole, quote, type, data) => `src=${quote}${nameFor(`data:image/${type};base64,${data}`, type, data)}${quote}`,
  );
  return { html: page, files };
}

/// The tree an export is built from: figures of the last run and placeholders
/// filled in on a copy, so the export always proceeds. `missing` lists the
/// references that are in neither the project nor the run, for one warning.
/// `references` defaults to what the tree refers to; `resultsFiles` is the
/// `files` of the last run's results, or null.
function figuresForExport(tree, { references = referencedFigures(tree), resultsFiles = null } = {}) {
  const copy = { ...tree, assets: { ...tree.assets }, urls: { ...tree.urls } };
  const { missing, placeholders } = fillFigures(copy, { references, resultsFiles });
  return { tree: copy, missing, placeholders };
}

/// An authored HTML page is exported as written, so each src naming a missing
/// figure, or a project figure that could not be fetched, is replaced by the
/// placeholder picture.
function placeholderSources(html, placeholders) {
  let out = html;
  for (const { name, path } of placeholders) {
    for (const quote of ['"', "'"]) out = out.split(`src=${quote}${name}${quote}`).join(`src=${quote}${placeholderUrl(path)}${quote}`);
  }
  return out;
}

/// Produce the file to save, from what this tab holds and nothing else.
///
/// - `tree`: the full render tree, assets and urls already gathered.
/// - `preview`: what the frame holds now, `{ kind: "pdf", bytes }`,
///   `{ kind: "html", html }` or null; reused when its kind is the one
///   wanted and `previewCurrent` says it is of the source on screen.
/// - `project`: the document's slug, which a local build is scoped to.
/// - `render`: `renderers.render`. `run`: the converter (client.js `convert`).
/// - `compiler`: whether a format has a renderer on this deployment; an Org PDF
///   uses LaTeX when it does, and Typst otherwise.
/// - `local`: whether the desktop app builds the file with the command for
///   its format, false for the browser route.
///
/// - `resultsFiles`: the `files` of the last run's results (null when none).
///   Figures from them, and placeholders for any that are missing, are put in
///   the tree first, so the export is never refused for a missing figure.
///
/// Resolves `{ blob, name, missing }`, `missing` being the figure references
/// that are in neither the project nor the run; rejects with an Error whose
/// message is a plain sentence.
export async function exportFile({ tree: given, resultsFiles = null, ...options }) {
  await figureSyntaxReady(given);
  // A local build reads the Run directory itself; filling the tree would
  // upload stale figures and placeholders over the fresh ones.
  // A target that falls back to the browser (Typst DOCX, say) still needs the fill.
  const { tree, missing, placeholders } = madeLocally(options.format, options.target, options.local) ? { tree: given, missing: [], placeholders: [] } : figuresForExport(given, { resultsFiles });
  const file = await exportFilled({ ...options, tree, missing, placeholders });
  return { ...file, missing };
}

/** @param {any} args */
async function exportFilled({ target, format, tree, missing = [], placeholders = missing, title, slug, project = "", preview, previewCurrent, render: renderIn, run, local = false, compiler = compilerAvailable }) {
  const reused = previewCurrent && preview?.kind === target ? preview : null;
  const render = async (source, name, options = {}) => {
    const result = await renderIn(source, name, { ...options, exact: true });
    if (result?.compiledTree && result.compiledTree !== source) throw failure(null, target);
    return result;
  };

  // The desktop app builds the target itself, with no Weavon step. The frame
  // is not reused: its page may predate the last run and lack the cells' results.
  async function localBuild() {
    const result = await render(tree, title, {
      format: target,
      project,
      buildPreferences: { backend: "local", output: target },
    });
    if (result?.ok === false) throw failure(result, target);
    return result;
  }

  async function localFile() {
    const result = await localBuild();
    if (target === "pdf") {
      if (!result?.pdf) throw failure(result, target);
      return { blob: new Blob([result.pdf], { type: "application/pdf" }), name: `${slug}.pdf` };
    }
    if (target === "html") {
      const page = result?.exportHtml ?? result?.html;
      if (typeof page !== "string") throw failure(result, target);
      return { blob: new Blob([await inlineBlobUrls(page)], { type: "text/html" }), name: `${slug}.html` };
    }
    if (result?.artifactKind !== "docx" || !result.artifact) throw failure(result, target);
    return docxFile(result.artifact, slug);
  }

  async function pdfBytes() {
    if (reused) return reused.bytes;
    let result;
    if (format === "html") {
      result = await render(await typstTree(tree, { from: "html", run }), title, { format: "pdf", project });
    } else if (format === "org") {
      // LaTeX when this deployment has its compiler, else the Typst route.
      result = compiler("latex")
        ? await render(await orgLatexTree(tree, { run }), title, { format: "pdf", project })
        : await render(await typstTree(tree, { from: "org", run }), title, { format: "pdf", project });
    } else if (format === "markdown" || format === "quarto") {
      result = await render(tree, title, { format: "pdf", project, buildPreferences: MARKDOWN_PDF });
    } else {
      result = await render(tree, title, { format: "pdf", project });
    }
    if (!result?.pdf) throw failure(result, "pdf");
    return result.pdf;
  }

  async function htmlText() {
    if (format === "html") {
      const source = tree.texts?.[tree.main];
      if (typeof source !== "string") throw new Error(m.exports_html_unreadable());
      return placeholderSources(source, placeholders);
    }
    // The live preview names its figures by reference, which the download
    // cannot use, so those become the data URLs the tree was gathered with.
    // A reference the tree cannot give back (a figure of the last run, which
    // the page names by reference) sends the export to a fresh render instead.
    const inlined = previewCurrent && preview?.kind === "html" ? inlineFigureReferences(preview.html, tree) : null;
    if (inlined !== null && !inlined.includes("about:blank#librepaper-asset=")) return inlineBlobUrls(inlined);
    const markdown = format === "markdown" || format === "quarto";
    const result = await render(tree, title, markdown
      ? { format: "html", project, buildPreferences: MARKDOWN_HTML }
      : { format: "html", project });
    if (typeof result?.html !== "string") throw failure(result, target);
    return inlineBlobUrls(result.html);
  }

  if (madeLocally(format, target, local)) return localFile();
  if (target === "pdf") {
    return { blob: new Blob([await pdfBytes()], { type: "application/pdf" }), name: `${slug}.pdf` };
  }
  if (target === "html") {
    return { blob: new Blob([await htmlText()], { type: "text/html" }), name: `${slug}.html` };
  }
  if (target === "docx") {
    const linked = linkedImages(pandocMath(await htmlText()), tree);
    const html = linked.html;
    const htmlPath = pandocPath(tree, "html");
    const resourcePath = [dirOf(tree.main)];
    if (format === "latex") {
      // LaTeXML's page describes layout, so it is read into Pandoc's JSON, tidied, and written from there.
      const { output: json } = await run(
        { from: "html", to: "json", "input-files": [htmlPath], "resource-path": resourcePath },
        { ...tree.texts, ...tree.assets, ...linked.files, [htmlPath]: latexmlHtmlForPandoc(html) },
      );
      const tidied = JSON.stringify(latexmlForWord(JSON.parse(new TextDecoder().decode(json))));
      const jsonPath = pandocPath(tree, "json");
      const { output } = await run(
        { from: "json", to: "docx", "input-files": [jsonPath], "resource-path": resourcePath },
        { ...tree.texts, ...tree.assets, ...linked.files, [jsonPath]: tidied },
      );
      return docxFile(output, slug);
    }
    const { output } = await run(
      { from: "html", to: "docx", "input-files": [htmlPath], "resource-path": resourcePath },
      { ...tree.texts, ...tree.assets, ...linked.files, [htmlPath]: html },
    );
    return docxFile(output, slug);
  }
  throw new Error(m.exports_kind_not_exportable());
}
