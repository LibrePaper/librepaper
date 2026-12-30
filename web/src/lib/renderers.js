import { sharedPreviewHtml } from "./compiler-visual/shared-html.js";
import { compilerEnabled, compilerPage } from "./compiler-visual/engine.js";
import { q2Draft, q2PreviewDraft } from "./compiler-visual/q2.js";
import { annotateLatexPreview } from "./compiler-visual/latex-preview.js";
import { needsBibliography } from "./bibliography-engine.js";
import { formatOf, previewFormatOf } from "./formats.js";
import { textPage } from "./text-page.js";
import { generatedDiagnostics, pandocWarningDiagnostics, typstTree } from "./pandoc/typst.js";
import { expandOrgIncludes } from "./org-include.js";
import { orgTreeReady } from "./source-trees.js";
import { parse as parseLatexLog } from "./latex/log.js";
import { parse as parseTypstLog } from "./typst-log.js";
import { engineLoaded } from "./engine-loaded.js";
// The renderers, loaded into the editor.
//
// The modules come from the same pinned renderer releases as the native
// command line tools, so the preview follows the document source. Rendering
// stays in this browser or the desktop app and is never stored by
// the deployment. The one exception: when the author turns on Share results,
// the output of a local Quarto HTML run is stored per document and shown in
// the draft of collaborators.
//
// They are plain WebAssembly with a handful of exports rather than
// wasm-bindgen, so this is the whole of the glue: reserve memory in the
// module, write the source into it as UTF-8, call compile, read the page back
// out. The URLs carry a digest of each module's bytes and are handed to the
// page by the server, so a module cached for a year cannot outlive the loader
// that speaks to it.

import * as latex from "./latex.js";
import * as latexHtml from "./latex/html.js";
import * as quarto from "./engines/quarto.js";
import * as calepin from "./calepin-results.js";
import * as localBridge from "./desktop/client.js";
import { logMissesAFile, runDirectoryDiagnostics } from "./reader/run-directory.js";
import { snapshotDigest } from "./projection-digest.js";
import { startBuild } from "./build-steps.js";
import { unlessAborted } from "./unless-aborted.js";

import { rendererRequest } from "./renderer-client.js";
import { localBuildsAllowed } from "./host-switches.js";
import { m } from "./paraglide/messages.js";
import { houseStyleCss, latexmlWithHouseStyle, quartoWithHouseStyle, typstWithHouseStyle, withHouseStyle } from "./house-style.js";

/// This browser's identity for a render tree -- `{ main, texts, digests }`
/// -- used only as a transient cache key: whether a local build's job
/// matches the source it was started from, and whether a page kept from a
/// previous visit still matches the document open now. It is never sent to
/// the server.
///
/// Re-exported from the leaf that owns the canonical form of §4.4, so this
/// browser has one digest algorithm rather than two. A renderer tree is not
/// a projection -- it has no Loro ids -- but the question is the same one.
export { snapshotDigest };

/// Whether this deployment serves LaTeX distributions, which is the one
/// renderer that is a property of the deployment rather than of the build:
/// the compiler is not in the binary, it is behind `--asset-mirror`, and a
/// deployment without a mirror has nowhere to send a browser for one. Set
/// from what `/api/documents/<slug>` reports, which is the same flag
/// `/api/config` answers with.
let latexOffered = false;
export function offerLatex(on) {
  latexOffered = Boolean(on);
}

function urls() {
  return globalThis.LIBREPAPER_MODULES || {};
}

/// Whether this deployment advertises a renderer for this format. All four
/// browser modules are required build inputs; LaTeX depends on the deployment.
///
/// HTML is the exception, and always true: its renderer is the identity, so it
/// is the one format every deployment can edit whatever it was built with.
export function available(format) {
  if (format === "latex") return latexOffered;
  if (format === "quarto") return Boolean(urls().markdown);
  return format === "html" || format === "text" || Boolean(urls()[format]);
}

// The source format and the output painted by the reader are separate
// concerns. Both LaTeX and Typst produce a paged PDF; Markdown, Org and authored
// HTML produce flow HTML. Keeping this mapping here prevents the reader from
// accidentally using LaTeX's compiler chooser as a proxy for PDF support.
export function outputKind(format) {
  if (format === "latex" || format === "typst") return "pdf";
  if (format === "markdown" || format === "quarto" || format === "org" || format === "html" || format === "text") return "html";
  return "";
}

export function producesPdf(format) {
  return outputKind(format) === "pdf";
}

// Authored HTML is displayed from the isolated preview origin, not from the
// directory that contains its source. Point relative display assets at the
// authenticated object URLs gathered for this exact tree. Keep the rewrite
// deliberately narrow: links and nested documents retain their authored
// meaning, while the attributes that load binary display content use the
// same URLs as Markdown's renderer.
export function resolveHtmlAssetUrls(source, tree) {
  const urls = tree.urls || {};
  const base = new URL(tree.main || "index.html", "https://librepaper.invalid/");
  const projectPath = (reference) => {
    if (!reference || reference.startsWith("#") || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(reference)) return null;
    try {
      const target = new URL(reference, base);
      return target.origin === base.origin ? decodeURIComponent(target.pathname.slice(1)) : null;
    } catch {
      return null;
    }
  };
  const escapedAttribute = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // Project HTML files cannot be navigated to below the preview's /raw/
  // endpoint. Embed them as an iframe document instead, preserving the
  // authored sandbox boundary and avoiding a request that can only be a 404.
  source = source.replace(/<iframe\b([^>]*?)\bsrc\s*=\s*(["'])(.*?)\2([^>]*)>/gi,
    (whole, before, quote, reference, after) => {
      const path = projectPath(reference);
      const nested = path && tree.texts?.[path];
      return typeof nested === "string"
        ? `<iframe${before}srcdoc="${escapedAttribute(nested)}"${after}>`
        : whole;
    });
  const resolve = (reference) => {
    const path = projectPath(reference);
    return path && urls[path] ? urls[path] : reference;
  };
  return source.replace(/\b(src|poster|data)\s*=\s*(["'])(.*?)\2/gi,
    (whole, attribute, quote, reference) => `${attribute}=${quote}${resolve(reference)}${quote}`);
}

/// Seconds the last completed LaTeX HTML compile took, or null before one has.
export function latexHtmlLastSeconds() {
  return latexHtml.lastCompileSeconds();
}

export function cancelPreview(options) {
  latex.cancelPreview();
  latexHtml.cancel({ ...options, previewOnly: true });
  for (const job of activeLocalJobs) if (!job.protected) job.controller.abort();
}

// Whether this browser can compile a source document. Readers without a
// compiler are shown the source and a tool requirement instead of a retained
// result.
export function compilerAvailable(format) {
  return format === "latex" ? latexOffered : available(format);
}

function request(format, operation, args = {}, moduleUrls = urls()) {
  const url = moduleUrls?.[format];
  if (!url) return Promise.reject(new Error(`no renderer for ${format}`));
  return rendererRequest(new URL(url, globalThis.location.href).href, operation, args);
}

const activeLocalJobs = new Set();

/// The word-level diff used for source projections. It does not depend on
/// the source format, but runs through the same engine module as the document
/// so the browser needs no second WASM bundle. HTML documents use Markdown's
/// small module when one is available.
export function diff(oldText, newText, format = "markdown") {
  // Diffing is format independent. Prefer Markdown even for a Typst reader so
  // opening the changes panel does not fetch a thirty-megabyte compiler just
  // to run a text algorithm.
  const chosen = urls().markdown ? "markdown" : urls().typst ? "typst" : "";
  if (!chosen) return Promise.reject(new Error("no renderer is available for word diff"));
  return request(chosen, "diff", { old: oldText || "", new: newText || "" });
}

export { formatOf, previewFormatOf } from "./formats.js";

// The output a local render of this document produces, or "" when the format
// has no command for what is asked: the command for LaTeX makes a PDF only,
// and the one for Typst makes a PDF or an HTML page.
function localOutput(format, buildPreferences, requestedFormat) {
  if (format === "latex") return requestedFormat === "html" ? "" : "pdf";
  if (format === "typst") return requestedFormat === "html" ? "html" : "pdf";
  if (format !== "markdown" && format !== "quarto") return "";
  const chosen = buildPreferences?.output;
  return chosen === "pdf" || chosen === "docx" ? chosen : "html";
}

// A command on this computer returns a log and nothing else about errors or
// warnings, so the page reads the diagnostics out of it. Only LaTeX and Typst
// have a log format worth reading; the others show the log itself. Typst is
// read on every run, so the warnings of a successful compile reach the page.
function localDiagnostics(format, result, tree) {
  const paths = [...Object.keys(tree.texts || {}), ...Object.keys(tree.assets || {})];
  if (format === "latex") return parseLatexLog(result.log, { main: tree.main, paths });
  if (format === "typst") return parseTypstLog(result.log, { paths, failed: !result.ok });
  return [];
}

// The page of a local HTML render. A Quarto page is shown in the house style;
// `artifact` stays the render as it came, for whatever saves or exports it.
async function localHtml(format, artifact) {
  const html = new TextDecoder().decode(artifact);
  return format === "quarto" ? quartoWithHouseStyle(html, await houseStyleCss()) : html;
}

// Typst and LaTeXML emit the tutorial's checklist markers as literal
// text. Adapt the display copy without changing compiler provenance.
function compilerTaskPreview(html, format) {
  if (!/\[[ xX]\]/.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const selector = format === "latex"
    ? ".ltx_itemize > li.ltx_item > .ltx_para:first-of-type > p.ltx_p:first-child"
    : "ul > li";
  let changed = false;
  for (const block of doc.body.querySelectorAll(selector)) {
    const content = format === "typst" && block.firstElementChild === block.firstChild
      && block.firstElementChild?.localName === "p" ? block.firstElementChild : block;
    const first = content.firstChild;
    if (!(first instanceof Text)) continue;
    const marker = /^\[([ xX])\][ \t]+/.exec(first.data);
    if (!marker) continue;
    const checkbox = doc.createElement("input");
    checkbox.type = "checkbox";
    checkbox.disabled = true;
    checkbox.dataset.lpCompilerTask = "";
    if (marker[1] !== " ") checkbox.setAttribute("checked", "");
    first.deleteData(0, marker[0].length);
    content.insertBefore(checkbox, first);
    if (format === "latex") {
      const tag = block.parentElement.previousElementSibling;
      if (tag?.classList.contains("ltx_tag_item") && tag.textContent.trim() === "•") tag.remove();
    }
    changed = true;
  }
  if (!changed) return html;
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : "";
  return doctype + doc.documentElement.outerHTML;
}

export function hasDraftCompiler(format) {
  return compilerEnabled(format);
}

// Only browser HTML drafts use these compilers. The established renderer
// handles projects and output placements Q2 cannot render.
async function compilerDraft(format, tree, project, signal = null, onWait = null, manual = false) {
  if (format === "quarto") {
    let shared = false;
    const options = {
      preview: true,
      manual,
      sanitize(raw) {
        shared = true;
        return sharedPreviewHtml(raw);
      },
    };
    // Only a caller that can redraw the page later goes without waiting for Q2.
    const html = onWait
      ? await q2PreviewDraft(project, tree, options, signal, onWait)
      : await q2Draft(project, tree, options);
    if (!html) return null;
    const styled = quartoWithHouseStyle(html, await houseStyleCss());
    if (shared) return { html: styled, diagnostics: [], shared: true };
    return { html: resolveHtmlAssetUrls(styled, tree), diagnostics: [] };
  }
  if (format === "typst" && (tree.calepinResults || calepin.usesCalepin(tree.texts))) return null;
  const page = await compilerPage(tree, "", { preview: true, signal, manual });
  if (!page?.html) return format === "latex" && page?.ok === false ? page : null;
  // Remove the searchable generator credit before shared-page sanitization
  // strips its class. Keep the original DOM for Visual provenance paths.
  const rawPreview = format === "latex" && !page.shared
    ? annotateLatexPreview(page, tree.texts)
    : page.html;
  const preview = format === "latex" ? latexHtml.withoutFooter(rawPreview) : rawPreview;
  let html = page.shared ? sharedPreviewHtml(preview) : preview;
  if (!html) return null;
  if (!page.shared && (format === "typst" || format === "latex")) html = compilerTaskPreview(html, format);
  if (format === "typst") html = typstWithHouseStyle(html, await houseStyleCss());
  if (format === "latex") html = latexmlWithHouseStyle(html, await houseStyleCss());
  if (format === "markdown" || format === "org") html = withHouseStyle(html);
  if (page.shared) return { html, diagnostics: [], shared: true };
  if (format === "markdown" || format === "html" || format === "org") html = resolveHtmlAssetUrls(html, tree);
  const result = { diagnostics: [], ...page, html };
  return format === "markdown" ? withMainSource(result, tree.main) : result;
}

/// Renders a document into the page a save would store, and says what the
/// compiler had to say about it.
///
/// `tree` is the whole directory -- `{ main, texts: {path: string}, assets:
/// {path: Uint8Array} }` -- because a paper is a main file, its chapters, its
/// bibliography and its figures, and a compiler given only one of them
/// produces the error a reader would otherwise be shown.
///
/// A document that does not compile is an ordinary state of an editor rather
/// than an error of this loader's, so it resolves with no page and a list of
/// diagnostics; it throws only for what it threw for before, a module that
/// could not be fetched.
///
/// A render carries `html` or `pdf`, never both, and the caller posts
/// whichever it has: flow documents are painted into the shell and paged
/// documents into the PDF frame, and that is the whole difference here.
///
/// An optional `signal` stops a render: one already aborted throws an
/// `AbortError` without starting, and one that fires later makes the render
/// reject with an `AbortError` at once. A local job on this computer is
/// cancelled. Work in a browser worker cannot be interrupted, so it runs on to
/// its end and its result is dropped.
///
/// A render that builds something records its steps (see build-steps.js) and
/// every result it returns carries them as `steps`. HTML and text have no
/// build and record none.
export async function render(tree, title, options = {}) {
  const built = previewFormatOf(tree.main);
  const signal = options.signal ?? null;
  signal?.throwIfAborted();
  if (built === "html" || built === "text") return unlessAborted(renderBuild(tree, title, options, null), signal);
  const steps = startBuild(built);
  try {
    const result = await unlessAborted(renderBuild(tree, title, options, steps), signal);
    return result && typeof result === "object" ? { ...result, steps: steps.list() } : result;
  } finally {
    steps.finish();
  }
}

async function renderBuild(tree, title, { manual = false, exact = false, format: requestedFormat = "pdf", configuration = null, buildPreferences = null, project = "", signal = null, canExecute = null, wanted = [], refreshCache = false, texyonPreview = undefined, warmLatexml = false, provisional = false } = {}, steps = null) {
  const source = tree.texts?.[tree.main] ?? "";
  const format = previewFormatOf(tree.main);
  // A format set to this computer renders there, through the command Settings
  // holds for its output. The caller has already turned that off while Run
  // code is off, so a document never runs without consent. Where the host has
  // turned local builds off, nothing renders there and the browser renders instead.
  const output = localOutput(format, buildPreferences, requestedFormat);
  if (output && buildPreferences?.backend === "local" && localBuildsAllowed()) {
    localBridge.configure({ project, origin: globalThis.location?.origin || "" });
    const abort = new AbortController();
    const forwardAbort = () => abort.abort();
    signal?.addEventListener("abort", forwardAbort, { once: true });
    const localJob = { controller: abort, protected: exact };
    activeLocalJobs.add(localJob);
    let result;
    try {
      const digest = await snapshotDigest(tree);
      if (signal?.aborted || abort.signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (canExecute && !canExecute()) throw new DOMException("Execution is no longer permitted", "AbortError");
      const job = { snapshot: digest, generation: Date.now(), wanted, ...(refreshCache ? { refreshCache: true } : {}) };
      result = await localBridge.runRender({ job, tree, format, output, entrypoint: tree.main }, { signal: abort.signal, steps, canExecute });
    } finally {
      activeLocalJobs.delete(localJob);
      signal?.removeEventListener("abort", forwardAbort);
    }
    // A Quarto run that could not find a file is told where its code looks.
    const missesAFile = format === "quarto" && !result.ok && logMissesAFile(result.log);
    const runDirectoryPath = missesAFile
      ? await localBridge.runDirectory(project).then((status) => status?.path || null, () => null)
      : null;
    return {
      notices: result.notices || [],
      artifact: result.artifact,
      artifactKind: output,
      html: output === "html" && result.artifact ? await localHtml(format, result.artifact) : null,
      // The render as it came, for an export; `html` is the preview's copy.
      exportHtml: output === "html" && result.artifact ? new TextDecoder().decode(result.artifact) : null,
      pdf: output === "pdf" ? result.artifact : null,
      synctex: result.synctex,
      results: result.results ?? null,
      diagnostics: [
        ...localDiagnostics(format, result, tree),
        ...runDirectoryDiagnostics({ format, ok: result.ok, log: result.log, notices: result.notices }, runDirectoryPath, [...Object.keys(tree.texts || {}), ...Object.keys(tree.assets || {})]),
      ],
      log: result.log,
      provenance: result.provenance,
      ok: result.ok,
      failure: result.ok ? null : { kind: "local", message: result.error || m.renderers_local_failed({ format }) },
    };
  }
  // A historical render receives a configuration snapshot resolved before
  // its cache lookup. Use its module URLs, not mutable shell globals, so the
  // cache identity names the renderer that actually runs.
  const capturedModules = configuration && Object.prototype.hasOwnProperty.call(configuration, "modules")
    ? configuration.modules : urls();
  const draftHtml = format === "html" || format === "org"
    || ((format === "quarto" || format === "markdown") && buildPreferences?.output !== "pdf")
    || ((format === "latex" || format === "typst") && requestedFormat === "html");
  // Set when this page is drawn only because Q2 is still loading.
  let waiting = null;
  if (draftHtml && !configuration && !exact && hasDraftCompiler(format)) {
    signal?.throwIfAborted();
    const onWait = provisional ? (ready) => { waiting = ready; } : null;
    const page = await compilerDraft(format, tree, project, signal, onWait, manual).catch(() => null);
    signal?.throwIfAborted();
    if (page) return page;
  }
  // HTML needs no compiler: the source is the page. Resolve its relative
  // binary dependencies because the page itself is displayed from the
  // isolated documents origin rather than from the source directory.
  if (format === "html") return { html: resolveHtmlAssetUrls(source, tree), diagnostics: [] };
  // A text file needs no compiler either. Its source is shown as text.
  if (format === "text") return { html: await textPage(source, tree.main, title || tree.main), diagnostics: [] };
  // LaTeX branches before `load`, and not into it. What follows below writes
  // files into a WebAssembly module's memory through `alloc`/`add_file`/
  // `set_main`, an ABI the engine crate exports and a TeX distribution has
  // never heard of; `latex.js` owns its own worker and takes the tree whole.
  // It reads `tree.assets` -- the figures' bytes -- and ignores `tree.urls`
  // entirely, because it writes files into an in-memory filesystem rather
  // than emitting an `<img src>`. That also keeps `/api/documents/<slug>/
  // assets/<sha>` out of anything rendered: on a private document that route
  // needs a credential, and a credential does not belong in a page.
  if (format === "latex") {
    if (requestedFormat === "html") {
      // Historical endpoints carry the settings captured with their tree.
      // Falling back to the live chooser is only for the ordinary preview
      // path, never for a label comparison.
      const settings = configuration?.latex && Object.prototype.hasOwnProperty.call(configuration.latex, "settings")
        ? configuration.latex.settings
        : Object.prototype.hasOwnProperty.call(tree, "settings") ? tree.settings || {} : latex.settings();
      const [result, css] = await Promise.all([
        latexHtml.compile(tree, {
          base: configuration?.latex?.base || latex.at(),
          settings,
          configuration: configuration?.latex,
          signal,
          manual,
          exact,
          ...(warmLatexml ? { warm: true } : {}),
          steps,
        }),
        houseStyleCss(),
      ]);
      if (!result?.html) return result;
      // Visual consumes the parsed provenance map through compilerPage. Other
      // HTML callers only need the rendered page; do not retain the raw,
      // potentially large sidecar in exact/history results.
      const { provenance: _provenance, ...page } = result;
      return { ...page, html: latexmlWithHouseStyle(latexHtml.withoutFooter(result.html), css) };
    }
    latex.ensureProject(project);
    const { pdf, synctex, diagnostics, seconds, log, attempts, provenance, failure, job, ok, compiledTree, texyonPages } = await latex.compile(tree, { manual, exact, steps, texyonPreview, signal });
    // Keep the output channels explicit. In particular, a failed LaTeX
    // compile has no HTML page; `undefined` would look like a page to callers
    // that use a null check and could replace a previously good preview.
    return {
      html: null,
      ...(texyonPages ? { texyonPages } : {}),
      pdf: pdf || null,
      synctex: synctex || null,
      diagnostics: diagnostics || [],
      seconds,
      // The log travels too, for the one case the list is empty and the log
      // is the only account of why there is no PDF.
      log: log || "",
      // Keep provenance and the browser attempt log explicit for diagnostics.
      attempts,
      provenance,
      failure,
      job,
      ok,
      // The tree that actually compiled; a queued job may merge with a newer one.
      compiledTree,
    };
  }
  const capturedSettings = configuration && Object.prototype.hasOwnProperty.call(configuration, "settings")
    ? configuration.settings : tree.settings;
  // Markdown and Quarto reach a PDF through Pandoc and Typst: Pandoc writes
  // a Typst source beside the document and the Typst renderer compiles it.
  // Quarto's own diagnostics describe the HTML path and are not mapped here.
  if ((format === "markdown" || format === "quarto") && buildPreferences?.output === "pdf") {
    let pandocInput = tree;
    if (format === "quarto") {
      const drafted = await quartoDraft(tree, 1, capturedModules, capturedSettings, steps).catch((error) => ({ error }));
      if (drafted.error) return quartoFailure(drafted.error, tree, title);
      pandocInput = draftTree(tree, drafted.markdown);
    }
    signal?.throwIfAborted();
    const typstSource = await typstTree(pandocInput, { from: "markdown", steps });
    signal?.throwIfAborted();
    // Pandoc's warnings go on the user's document; so do Typst errors that
    // name the generated file, which the user never wrote.
    const rendered = await renderTypst(typstSource, title, "pdf", capturedModules, capturedSettings, steps);
    const generated = generatedDiagnostics(rendered?.diagnostics || [], { generated: typstSource.main, source: tree.main });
    return { ...rendered, diagnostics: [...pandocWarningDiagnostics(typstSource.pandocWarnings, tree.main), ...generated] };
  }
  if (format === "typst") return renderTypstDraft(tree, title, requestedFormat, capturedModules, capturedSettings, steps);
  // The Org renderer does not follow #+INCLUDE, so the included text goes in first.
  if (format === "org") await orgTreeReady(tree.texts?.[tree.main] ?? "");
  if (format === "quarto") {
    let result;
    try {
      result = await renderQuarto(tree, title, capturedModules, capturedSettings, source, steps);
    } catch (error) {
      result = await quartoFailure(error, tree, title);
    }
    return waiting && result ? { ...result, provisional: waiting } : result;
  }
  const module = format === "markdown" && needsBibliography({ source }) ? "citations" : format;
  const renderable = format === "org" ? expandOrgIncludes(tree) : tree;
  // The one step of a plain render: nothing below reports its own.
  const converting = steps?.begin({ kind: "convert", label: m.renderers_step_rendering({ format: format === "org" ? "Org" : "Markdown" }) });
  let page;
  try {
    page = housed(await request(module, "render", {
      tree: renderTree(renderable, capturedSettings),
      title,
    }, capturedModules));
  } catch (error) {
    converting?.end("failed", { reason: error?.message || String(error) });
    throw error;
  }
  converting?.end("done");
  // Plain Markdown through citations.wasm still renders the main file as it
  // is, so its positions are that file's lines too.
  return format === "markdown" ? withMainSource(page, tree.main) : page;
}

// Untagged `data-sourcepos` positions name lines of the main file, so a page
// that carries them names that file as its one source (tag 0).
function withMainSource(page, main) {
  return typeof page?.html === "string" ? { ...page, sources: [main] } : page;
}

// The wasm renderers' pages carry no house stylesheet of their own: the app
// puts it in, so the preview and every export of the page have it.
function housed(result) {
  return typeof result?.html === "string" ? { ...result, html: withHouseStyle(result.html) } : result;
}

// Quarto cross references (@fig-x, @tbl-x, …) look like citations to
// needsBibliography; they are the dialect's, not the bibliography's.
const QUARTO_CROSSREF = /@(?:fig|tbl|sec|eq|lst|thm|lem|cor|prp|cnj|def|exm|exr|sol|rem)-[\p{L}\p{N}_:.-]*/gu;
function quartoNeedsBibliography(source) {
  return needsBibliography({ source: String(source ?? "").replace(QUARTO_CROSSREF, "") });
}

// The Markdown module renders a Quarto document itself: the .qmd is the main
// file and the saved outputs reach it in a file beside the sources. Only a
// document with a bibliography still goes through citations.wasm, which does
// not know Quarto, so that one is given the module's draft as plain Markdown.
/** @param {object} [steps] the build recorder, or null */
async function renderQuarto(tree, title, moduleUrls, settings, source, steps = null) {
  const sidecar = await quarto.quartoSidecar(source, { path: tree.main, results: tree.quartoResults ?? null, files: tree.texts });
  const withSidecar = { ...tree, texts: { ...tree.texts, [quarto.QUARTO_SIDECAR]: JSON.stringify(sidecar) } };
  if (quartoNeedsBibliography(source)) {
    const drafted = await quartoDraft(withSidecar, 0, moduleUrls, settings, steps);
    const result = await request("citations", "render", {
      tree: renderTree(draftTree(tree, drafted.markdown), settings),
      title,
    }, moduleUrls);
    // citations.wasm rendered the draft, so its positions count draft lines;
    // they are put back on the .qmd lines before the page is housed.
    const positioned = typeof result?.html === "string"
      ? { ...result, html: quarto.mapDraftSourcepos(result.html, drafted.line_map) }
      : result;
    const mapped = quarto.mapDraftDiagnostics(result?.diagnostics || [], drafted.line_map, tree.main);
    return withMainSource(housed({ ...positioned, diagnostics: [...quarto.translateQuartoDiagnostics(drafted.diagnostics), ...mapped] }), tree.main);
  }
  const result = await request("markdown", "render", { tree: renderTree(withSidecar, settings), title }, moduleUrls);
  // Rendered from the .qmd itself, so its positions are that file's lines.
  // The citations path above maps its draft positions back onto those lines.
  return result ? withMainSource(housed({ ...result, diagnostics: quarto.translateQuartoDiagnostics(result.diagnostics) }), tree.main) : result;
}

// The module's Quarto draft of a tree, as Markdown with its line map.
/** @param {object} [steps] the build recorder, or null */
function quartoDraft(tree, forPandoc, moduleUrls, settings, steps = null) {
  const step = steps?.begin({
    kind: "convert",
    label: m.renderers_step_quarto(),
    detail: tree.quartoResults ? m.renderers_step_quarto_results() : "",
  });
  return request("markdown", "draft", { tree: renderTree(tree, settings), forPandoc }, moduleUrls).then((drafted) => {
    step?.end("done");
    return { ...drafted, diagnostics: drafted.diagnostics || [] };
  }, (error) => {
    step?.end("failed", { reason: error?.message || String(error) });
    throw error;
  });
}

// The draft stands in for the .qmd, as a Markdown file beside it.
function draftTree(tree, markdown) {
  let main = tree.main.replace(/\.qmd$/i, ".md");
  while (Object.hasOwn(tree.texts || {}, main)) main = main.replace(/\.md$/, "-draft.md");
  const texts = { ...tree.texts, [main]: markdown };
  delete texts[tree.main];
  return { ...tree, main, texts };
}

// A Quarto document the module cannot draft (an older module, or a failure
// inside it) is shown as its source, with the reason beside it.
async function quartoFailure(error, tree, title) {
  const reason = error?.message || String(error);
  return {
    html: await textPage(tree.texts?.[tree.main] ?? "", tree.main, title || tree.main),
    pdf: null,
    diagnostics: [{ severity: "error", message: m.renderers_quarto_failed(), hints: [reason], file: tree.main, line: 0, column: 0, end_line: 0, end_column: 0 }],
  };
}

// Labels may be Svelte proxies, which cannot cross a worker boundary.
// Send only the compiler inputs, copied into ordinary maps.
function renderTree(tree, settings, { urls = true } = {}) {
  return {
    main: tree.main,
    texts: { ...tree.texts },
    assets: { ...tree.assets },
    urls: urls ? { ...tree.urls } : {},
    // Captured settings travel with historical trees. Current WASM modules
    // may ignore this field, while release-aware adapters can resolve it
    // without changing the worker ABI.
    settings: settings ? { ...settings } : {},
  };
}

// Typst has two compiler entry points. Keep the requested output explicit
// all the way through the worker so dependency retries use the same one.
// The binary worker returns `{pdf, diagnostics}`; normalize the owned bytes
// here so Reader never decodes a PDF through TextDecoder.
/** @param {object} [steps] the build recorder, or null */
async function renderTypst(tree, title, requestedFormat, moduleUrls, settings, steps = null) {
  const step = steps?.begin({ kind: "typst", label: m.renderers_step_typst() });
  let result;
  try {
    result = await request("typst", "render", {
      tree: renderTree(tree, settings, { urls: false }),
      title,
      format: requestedFormat,
    }, moduleUrls);
  } catch (error) {
    step?.end("failed", { reason: error?.message || String(error) });
    throw error;
  }
  if (step) {
    // A package the compile fetched from Typst Universe is named in the result.
    const packages = Array.isArray(result?.packages) ? result.packages : [];
    if (packages.length) step.update({ detail: m.renderers_step_typst_packages({ packages: packages.join(", ") }) });
    const hasOutput = Boolean(result?.pdf || result?.html);
    const errored = (result?.diagnostics || []).some((d) => d?.severity === "error");
    step.end(!hasOutput && errored ? "failed" : "done");
  }
  if (requestedFormat === "html") {
    const html = result?.html;
    return {
      ...result,
      html: html == null ? null : typstWithHouseStyle(String(html), await houseStyleCss()),
      pdf: null,
      diagnostics: result?.diagnostics || [],
    };
  }
  const pdf = result?.pdf;
  return {
    ...result,
    html: null,
    pdf: pdf == null ? null : pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf),
    diagnostics: result?.diagnostics || [],
  };
}

// A Calepin notebook imports its runtime and its stored results from
// /.calepin/. The browser never runs code: it compiles with the files of
// the last run when it has them, and otherwise with the bundled runtime
// switched off, which draws the code without its output.
/** @param {object} [steps] the build recorder, or null */
async function renderTypstDraft(tree, title, requestedFormat, moduleUrls, settings, steps = null) {
  const saved = tree.calepinResults?.files ?? null;
  if (!saved && !calepin.usesCalepin(tree.texts)) return renderTypst(tree, title, requestedFormat, moduleUrls, settings, steps);
  if (!saved) return renderTypst(calepin.overlay(tree, await calepin.runtimeFiles(), { disabled: true }), title, requestedFormat, moduleUrls, settings, steps);
  const drawn = await renderTypst(calepin.overlay(tree, saved), title, requestedFormat, moduleUrls, settings, steps);
  if (!missesChunk(drawn)) return drawn;
  // A chunk added since the run has no stored result, and Calepin's
  // runtime stops there. The draft is drawn without outputs instead.
  const plain = await renderTypst(calepin.overlay(tree, saved, { disabled: true }), title, requestedFormat, moduleUrls, settings, steps);
  return { ...plain, diagnostics: [...(plain.diagnostics || []), { severity: "info", message: m.renderers_calepin_outputs_hidden(), file: tree.main, line: 0, column: 0, end_line: 0, end_column: 0 }] };
}

// True when Calepin's runtime stopped at a chunk with no stored result.
function missesChunk(result) {
  if (result?.pdf || result?.html) return false;
  return (result?.diagnostics || []).some((diagnostic) => calepin.MISSING_LABEL.test(String(diagnostic?.message ?? "")));
}

/// The page to show where a flow document would be when compilation fails.
/// Paged formats leave the frame empty so the Reader can show source and
/// diagnostics without falling back to an older result.
export async function failurePage(title, format) {
  // No TeX makes a page out of a log.
  if (producesPdf(format)) return null;
  // A data file never fails to preview.
  if (format === "text") return null;
  const page = await request(format === "quarto" ? "markdown" : format, "failure", { title });
  return typeof page === "string" && page ? withHouseStyle(page) : page;
}

/// The document's first heading, which names a document that was never given a
/// title of its own. For HTML that is its own `<title>`, or its first `<h1>`.
///
/// The main file's heading, and only its: a chapter's first heading names the
/// chapter, and a document is titled by the file that is the document.
export async function titleOf(tree) {
  const source = tree.texts?.[tree.main] ?? "";
  const format = formatOf(tree.main);
  if (format === "html") return htmlTitleOf(source);
  // The same \title rule the server scans with -- see `title_from_latex` in
  // `render.rs` -- so a document named here and one named by `publish` are
  // named the same. Written twice because there is no shared implementation
  // to reach for: the engine crate has no TeX in it.
  if (format === "latex") return latexTitleOf(source);
  if (format === "quarto") {
    const parsed = quarto.parseQuarto(source, { path: tree.main });
    const title = parsed.metadata?.title;
    if (typeof title === "string" && title.trim()) return title.trim();
    const heading = source.match(/^ {0,3}#\s+(.+?)\s*#*\s*$/m);
    return heading ? heading[1].replace(/[*_`]/g, "").trim() : "";
  }
  if (!format) return "";
  return request(format, "title", { source });
}

/// What a LaTeX document calls itself: the argument of the first `\title`.
///
/// A scan and not a parse, deliberately, and the same one `render.rs` does:
/// an optional `[short title]` skipped, braces matched rather than counted
/// to the first `}`, `\thanks` and its kind taken with their argument,
/// `\\` a line break, and every other macro dropped with its argument kept.
/// Nothing found is the empty string and the caller falls back to the
/// filename, as it does for every format.
export function latexTitleOf(source) {
  const body = argumentAfter(source || "", "\\title");
  if (body === null) return "";
  let text = body;
  for (const name of ["\\thanks", "\\footnote", "\\footnotemark", "\\label"]) {
    for (;;) {
      const at = text.indexOf(name);
      if (at < 0) break;
      const group = balanced(text.slice(at + name.length));
      text = text.slice(0, at) + text.slice(at + name.length + (group ? group.used : 0));
    }
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      if (text[i + 1] === "\\") i += 1;
      else while (i + 1 < text.length && /[A-Za-z]/.test(text[i + 1])) i += 1;
      out += " ";
    } else if (c === "{" || c === "}" || c === "~") out += " ";
    else if (c === "%") break;
    else out += c;
  }
  return out.split(/\s+/).filter(Boolean).join(" ");
}

/// The braced argument of the first `name`, with an optional `[...]`
/// between the two skipped. `\titlepage` is not `\title`, and a `%`
/// earlier on the line is the only comment this scan notices.
function argumentAfter(source, name) {
  let from = 0;
  for (;;) {
    const start = source.indexOf(name, from);
    if (start < 0) return null;
    let rest = source.slice(start + name.length);
    const line = source.slice(0, start).split("\n").pop();
    if (/^[A-Za-z]/.test(rest) || line.includes("%")) {
      from = start + name.length;
      continue;
    }
    rest = rest.replace(/^\s+/, "");
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end < 0) return null;
      rest = rest.slice(end + 1).replace(/^\s+/, "");
    }
    const group = balanced(rest);
    return group ? group.inner : null;
  }
}

/// The contents of the `{...}` group a string starts with, and how many of
/// its characters the whole group took. Braces nest, so they are matched; a
/// brace an author escaped as `\{` is not one.
function balanced(rest) {
  const trimmed = rest.replace(/^\s+/, "");
  const skipped = rest.length - trimmed.length;
  if (trimmed[0] !== "{") return null;
  let depth = 1;
  for (let i = 1; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (c === "\\") i += 1;
    else if (c === "{") depth += 1;
    else if (c === "}" && --depth === 0) {
      return { inner: trimmed.slice(1, i), used: skipped + i + 1 };
    }
  }
  return null;
}

/// The identity renderer's title scan, which matches the engine's: the
/// `<title>`, or failing that the first `<h1>`, so the landing page, the
/// command line and this browser all name an uploaded file the same way.
export function htmlTitleOf(source) {
  const inside = (open, close) => {
    const lower = source.toLowerCase();
    const start = lower.indexOf(open);
    if (start < 0) return "";
    const after = source.indexOf(">", start);
    if (after < 0) return "";
    const end = lower.indexOf(close, after);
    if (end < 0) return "";
    const parsed = new DOMParser().parseFromString(source.slice(after + 1, end), "text/html");
    return (parsed.body.textContent || "").split(/\s+/).filter(Boolean).join(" ");
  };
  return inside("<title", "</title>") || inside("<h1", "</h1>");
}

/// Starts the download before anyone asks to render, so the wait for the
/// renderer overlaps with reading the document rather than following it.
/// The promise settles once the engine is loaded, which is what the preview's
/// waiting display reports as the engine stage. It never rejects: a failure
/// is reported when something is actually rendered.
/// Typst is not downloaded ahead of the first render: its promise only reports
/// the load, which a worker announces when the first render loads the module.
export function warm(format, source = "") {
  if (format === "html" || format === "text") return Promise.resolve(); // the identity has nothing to fetch
  // LaTeX is not a renderer-worker format: `latex.js` loads the pinned
  // engine release itself, on the editor's side, and reports its own phase.
  if (format === "latex") {
    // The downloads start now rather than at the first paint. Without a
    // mirror yet, the reader asks again once /api/config has answered.
    if (!latex.at()) return Promise.resolve();
    const settings = latex.settings();
    const output = settings.output === "pdf" ? "pdf" : "html";
    return output === "pdf" ? latex.warm() : Promise.resolve();
  }
  if (format === "typst") return engineLoaded(urls().typst);
  const loading = [request(format === "quarto" ? "markdown" : format, "warm")];
  // A document with citations renders in citations.wasm, so it starts at the
  // same time as the Markdown module rather than at the first render.
  if ((format === "markdown" && needsBibliography({ source })) || (format === "quarto" && quartoNeedsBibliography(source))) {
    loading.push(request("citations", "warm"));
  }
  return Promise.all(loading.map((load) => load.then(() => {}, () => {}))).then(() => {});
}
