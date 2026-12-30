// Markdown, HTML and Org documents reach a PDF by way of Typst: Weavon, running
// in the browser as WebAssembly, writes a Typst source and the Typst renderer
// compiles it. This turns one render tree into the other. Org text is first
// rewritten by orgForPandoc, which fixes the constructs Pandoc gets wrong for a
// paper (bare math, internal links, section numbers).

import { convert, converterLoaded } from "./client.js";
import { orgForPandoc } from "./org.js";
import { orgTreeReady } from "../source-trees.js";
import { expandOrgIncludes } from "../org-include.js";
import { parseQuarto } from "../engines/quarto.js";
import { m } from "../paraglide/messages.js";

/// The folder a project path sits in, or "." for a path at the root.
export function dirOf(path) {
  const at = path.lastIndexOf("/");
  return at < 0 ? "." : path.slice(0, at);
}

/// A path beside `main` that no file of the tree uses: `<dir>/<stem>.pandoc.<ext>`,
/// then `<stem>.pandoc-2.<ext>` and on. Beside the main file, so the relative
/// image and bibliography paths of the document resolve from it unchanged.
export function pandocPath(tree, ext) {
  const at = tree.main.lastIndexOf("/");
  const dir = at < 0 ? "" : tree.main.slice(0, at + 1);
  const name = tree.main.slice(at + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const taken = (path) => path in (tree.texts || {}) || path in (tree.assets || {});
  let path = `${dir}${stem}.pandoc.${ext}`;
  for (let n = 2; taken(path); n += 1) path = `${dir}${stem}.pandoc-${n}.${ext}`;
  return path;
}

// The citation style a Markdown document names. The citations engine reads
// `csl` and then `bibliography-style`, so the converter is told the same.
function citationStyle(metadata) {
  for (const key of ["csl", "bibliography-style"]) {
    const value = metadata[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

const ABSTRACT_TITLES = { fr: "Résumé", es: "Resumen", pt: "Resumo", de: "Zusammenfassung", ja: "概要", zh: "摘要" };

// Weavon's WebAssembly build titles the abstract in English whatever the
// language (weavon/weavon#671), so a paper in another language gets its title here.
function abstractTitle(metadata) {
  if (!metadata.abstract || metadata["abstract-title"] || typeof metadata.lang !== "string") return "";
  const language = metadata.lang.toLowerCase().split(/[-_]/)[0];
  return Object.hasOwn(ABSTRACT_TITLES, language) ? ABSTRACT_TITLES[language] : "";
}

/// Turn a Markdown or HTML document into a tree the Typst renderer compiles to PDF.
///
/// `tree` is `{ main, texts, assets, ... }` with `main` a Markdown, Quarto,
/// HTML or Org path; a Quarto caller passes the tree already expanded. `from`
/// is "markdown", "html" or "org". `run` is the converter, injected by tests.
///
/// Citations are not resolved by Weavon: it writes `@key` and a
/// `#bibliography(...)` call, and Typst formats them. For Org, Weavon reads the
/// text orgForPandoc returns, and the section numbering and equation numbering
/// it asks for are added to the variables.
///
/// The returned tree also carries `pandocWarnings`, the warnings Weavon printed
/// while converting (an array, empty when there are none). They are not placed
/// on a line: the converter's line numbers do not match the source reliably.
/// `steps` is the build recorder (see build-steps.js), or null.
///
/// While the module is still downloading, an "engine" step says so, and
/// the conversion step begins once the module has started. `loaded` says
/// whether that wait is needed; it is false only for the real converter before its
/// first start.
/** @param {any} tree @param {{ from: string, run?: Function, steps?: any, loaded?: () => boolean }} options */
export async function typstTree(tree, { from, run = convert, steps = null, loaded = () => run !== convert || converterLoaded() }) {
  const waiting = !loaded();
  let step = waiting
    ? steps?.begin({ kind: "engine", label: m.wait_stage_loading_engine({ engine: "Weavon" }) })
    : steps?.begin({ kind: "pandoc", label: m.pandoc_step_converting(), detail: m.pandoc_step_to_typst() });
  const onstart = () => {
    if (!waiting) return;
    step?.end("done");
    step = steps?.begin({ kind: "pandoc", label: m.pandoc_step_converting(), detail: m.pandoc_step_to_typst() });
  };
  try {
    const result = await convertToTypst(tree, from, run, onstart);
    const problems = result.pandocWarnings.filter((w) => w && w.verbosity !== "INFO").length;
    step?.end("done", problems ? { reason: m.pandoc_step_warnings({ count: problems }) } : {});
    return result;
  } catch (error) {
    step?.end("failed", { reason: error?.message || String(error) });
    throw error;
  }
}

async function convertToTypst(tree, from, run, onstart) {
  const typPath = pandocPath(tree, "typ");
  const variables = { "header-includes": "#set bibliography(title: none)" };
  let texts = { ...tree.texts, ...tree.assets };
  if (from === "markdown") {
    const metadata = parseQuarto(tree.texts?.[tree.main] ?? "", { path: tree.main }).metadata || {};
    const style = citationStyle(metadata);
    if (style) variables.bibliographystyle = style;
    const title = abstractTitle(metadata);
    if (title) variables["abstract-title"] = title;
  }
  if (from === "org") {
    // Includes are expanded first, so Weavon reads one file and resolves links into included sections.
    await orgTreeReady(tree.texts?.[tree.main] ?? "");
    const expanded = expandOrgIncludes(tree);
    const org = orgForPandoc(expanded.texts?.[expanded.main] ?? "", { to: "typst" });
    texts = { ...texts, [tree.main]: org.text };
    Object.assign(variables, org.variables);
    if (org.headerIncludes) variables["header-includes"] += `\n${org.headerIncludes}`;
  }
  const { output, warnings } = await run(
    {
      from,
      to: "typst",
      standalone: true,
      "input-files": [tree.main],
      "resource-path": [dirOf(tree.main)],
      variables,
    },
    texts,
    { onstart },
  );
  const pandocWarnings = Array.isArray(warnings) ? warnings : [];
  return {
    ...tree,
    main: typPath,
    texts: { ...tree.texts, [typPath]: new TextDecoder().decode(output) },
    pandocWarnings,
  };
}

/// Pandoc's warnings as diagnostics on the user's document `source`. Pandoc's
/// line numbers are unreliable, so no diagnostic names a line. INFO entries are
/// not problems and are skipped. The messages come from Pandoc, in English.
export function pandocWarningDiagnostics(warnings, source) {
  return (warnings || [])
    .filter((w) => w && w.verbosity !== "INFO")
    .map((w) => ({
      severity: "warning",
      message: w.pretty || w.message || w.type || "",
      hints: [],
      file: source,
      line: 0,
      column: 0,
      end_line: 0,
      end_column: 0,
      source: "pandoc",
      // Pandoc's warning type (e.g. "CiteprocWarning") lets the Issues tab
      // tell which warnings are alike; it is carried only when Pandoc sent one.
      ...(typeof w.type === "string" && w.type ? { code: w.type } : {}),
    }));
}

/// Typst diagnostics that name the generated Typst file (`generated`, or the
/// empty path that means the main file) are moved to the user's document
/// `source`, with a hint that says where in the generated file the error is.
/// Diagnostics naming any other file are returned unchanged.
export function generatedDiagnostics(diagnostics, { generated, source }) {
  return (diagnostics || []).map((d) => {
    if (d.file !== "" && d.file !== generated) return d;
    // A diagnostic with no file and no line was not placed by the compiler at
    // all, so nothing says it is in the generated file: it moves without a
    // hint.
    const hint = d.line > 0
      ? m.renderers_generated_typst_hint({ line: d.line })
      : d.file ? m.renderers_generated_typst_hint_noline() : null;
    return {
      ...d,
      hints: hint ? [hint, ...(d.hints || [])] : [...(d.hints || [])],
      file: source,
      line: 0,
      column: 0,
      end_line: 0,
      end_column: 0,
    };
  });
}
