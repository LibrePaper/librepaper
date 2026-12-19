import { Compartment, Prec } from "@codemirror/state";
import { ViewPlugin, keymap } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { languages } from "@codemirror/language-data";
import { LanguageDescription } from "@codemirror/language";
import { typst } from "./typst-language/index.js";
import { sourceFormatOf } from "./formats.js";
import { pandocExtensions } from "./pandoc-markdown.js";
import { quartoOptions } from "./quarto-options.js";
import { latex } from "./latex-language/index.js";
import { org } from "./org-language/index.js";
import { bibtex } from "./bibtex-language/index.js";
import { pipeTableAt, pipeTableKeymap } from "./pipe-table-keymap.js";

/** Resolve an exact language name for a Markdown or Quarto code fence. */
export function codeLanguage(info) {
  if (typeof info !== "string") return null;
  const raw = info.trim();
  if (!raw) return null;

  // Markdown fences start with a bare info string (`python`). Quarto's
  // executable chunks put the engine and options inside braces (`{r}` or
  // `{python label="figure"}`). Keep only the first token and match it
  // exactly so an unknown name never accidentally selects a similar mode.
  let name = raw;
  if (name.startsWith("{")) {
    const close = name.indexOf("}");
    // CodeMirror currently reduces a fence info string to its first token
    // before calling this resolver. Thus `{python label=...}` arrives as
    // `{python`; accept that useful prefix, as well as a first token ending
    // in the comma from `{r, echo=FALSE}`.
    name = name.slice(1, close < 0 ? undefined : close).trim();
  }
  name = name.split(/[\s,]+/, 1)[0]?.toLowerCase() || "";
  if (!name) return null;
  return LanguageDescription.matchLanguageName(languages, name, false) || null;
}

function createMarkdownSupport() {
  // The base enables GitHub-flavoured Markdown. Pandoc adds math, fenced
  // divs, citations and attributes.
  const language = yamlFrontmatter({
    content: markdown({ base: markdownLanguage, codeLanguages: codeLanguage, extensions: pandocExtensions }),
  });
  // Tab, Shift-Tab and Enter fall through outside a pipe table.
  const tables = Prec.high(keymap.of(pipeTableKeymap("markdown", pipeTableAt)));
  const markdownExtensions = [language, tables];
  return { markdown: markdownExtensions, quarto: [...markdownExtensions, quartoOptions] };
}

// Keep the parser identity across reconfiguration so CodeMirror can retain
// its parse tree. Code-fence descriptions still load their support lazily.
/** @type {ReturnType<typeof createMarkdownSupport> | undefined} */
let markdownSupport;

function byFormat(format) {
  switch ((format || "").toLowerCase()) {
    case "latex":
    case "tex": return latex();
    case "typst": return typst();
    case "org": return org();
    case "html": return html();
    case "quarto": return (markdownSupport ??= createMarkdownSupport()).quarto;
    case "markdown":
    case "md": return (markdownSupport ??= createMarkdownSupport()).markdown;
    default: return [];
  }
}

/**
 * The format sourceLanguage() picks for a path: "latex", "typst", "html",
 * "quarto", "markdown", "json", or "" for plain text.
 * @param {string} path
 * @param {string} [fallback] The declared format, for empty paths and .txt.
 */
export function sourceFormat(path, fallback = "") {
  const lower = typeof path === "string" ? path.toLowerCase() : "";
  const extension = lower.slice(lower.lastIndexOf("/") + 1);
  const format = sourceFormatOf(extension);
  if (format) return format;
  if (/\.json$/.test(extension)) return "json";

  // Named files of an unsupported type are plain text. Empty paths and .txt
  // retain the document's declared format, as they did in the editor before.
  if (extension && !extension.endsWith(".txt")) return "";
  const declared = (fallback || "").toLowerCase();
  if (declared === "tex") return "latex";
  if (declared === "md") return "markdown";
  return declared;
}

/** The file name at the end of a path, in its original case. */
function fileNameOf(path) {
  return typeof path === "string" ? path.slice(path.lastIndexOf("/") + 1) : "";
}

/**
 * Language data for a named file the editor has no built-in mode for. A loaded
 * language is returned as is; otherwise the support is loaded in the background
 * and swapped in once it arrives, as typst() does.
 */
function describedLanguage(filename) {
  if (!filename) return null;
  const description = /\.csl$/i.test(filename)
    ? LanguageDescription.matchLanguageName(languages, "xml", false)
    : LanguageDescription.matchFilename(languages, filename);
  if (!description) return null;
  if (description.support) return description.support;
  const compartment = new Compartment();
  const upgrade = ViewPlugin.define((view) => {
    let alive = true;
    description.load().then((support) => {
      if (alive) view.dispatch({ effects: compartment.reconfigure(support) });
    });
    return { destroy() { alive = false; } };
  });
  return [compartment.of([]), upgrade];
}

/** Select a CodeMirror language from a file path, falling back for unnamed text. */
export function sourceLanguage(path, fallback = "") {
  const format = sourceFormat(path, fallback);
  if (format === "json") return json();
  if (format) return byFormat(format);
  const filename = fileNameOf(path);
  if (/\.bib$/i.test(filename)) return bibtex();
  return describedLanguage(filename) ?? [];
}
