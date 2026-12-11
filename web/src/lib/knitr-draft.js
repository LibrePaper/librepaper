// The browser draft of a knitr (.Rnw) document, as plain LaTeX.
//
// A `.Rnw` is LaTeX with R code chunks. Between desktop runs the browser
// cannot run R, so the preview shows a draft instead: a chunk whose code is
// shown is typeset verbatim, a hidden chunk (echo=FALSE or include=FALSE) is
// dropped, and each \Sexpr{...} is a placeholder, since there is no output to
// show. The projection never runs code.
//
// The line count is kept exactly, so a diagnostic or a SyncTeX position at
// line n still names line n of the author's file. A dropped chunk cannot
// become empty lines, because a blank line ends a LaTeX paragraph; each of its
// lines becomes a `%` comment instead.
//
// Nothing here is user-visible text. Everything returns data.

import { executionEngineOf } from "./formats.js";

// knitr's own Rnw patterns: a chunk opens with `<<options>>=` and closes at a
// line holding only `@`, optionally followed by a comment.
const CHUNK_START = /^\s*<<(.*)>>=.*$/;
const CHUNK_END = /^\s*@\s*(%.*)?$/;
// echo or include set to FALSE (or F), whitespace-tolerant, as a whole option.
const HIDDEN_OPTION = /(?:^|[,\s])(?:echo|include)\s*=\s*(?:FALSE|F)(?![\w.])/i;
const SWEAVE_OPTS = /^\s*\\SweaveOpts\{/;
const SEXPR = "\\Sexpr{";
const PLACEHOLDER = "\\fbox{\\texttt{??}}";

const withoutCarriageReturn = (line) => line.replace(/\r$/, "");

// The index of the brace that closes the one at `open`, or -1 when it does not
// close on this line. An escaped brace does not count.
function closingBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") {
      i++;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}" && --depth === 0) {
      return i;
    }
  }
  return -1;
}

// Code outside any comment, with each \Sexpr{...} replaced. A \Sexpr whose
// braces do not balance on the line leaves the rest of the line as it is.
function projectCode(code) {
  let out = "";
  let at = 0;
  for (;;) {
    const start = code.indexOf(SEXPR, at);
    if (start < 0) return out + code.slice(at);
    const close = closingBrace(code, start + SEXPR.length - 1);
    if (close < 0) return out + code.slice(at);
    out += code.slice(at, start) + PLACEHOLDER;
    at = close + 1;
  }
}

// The index of the first unescaped `%` on the line, which starts a LaTeX
// comment, or -1.
function commentStart(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "%") return i;
  }
  return -1;
}

// A line outside a chunk. A comment is left alone, so a \Sexpr there stays.
function projectLine(line) {
  if (SWEAVE_OPTS.test(line)) return "%";
  const comment = commentStart(line);
  if (comment < 0) return projectCode(line);
  return projectCode(line.slice(0, comment)) + line.slice(comment);
}

/// The LaTeX a `.Rnw` source typesets to in the browser draft, with exactly as
/// many lines as the source. A chunk that is shown is typeset verbatim, and a
/// hidden one, or one never closed, is dropped to `%` lines. A chunk that
/// holds `\end{verbatim}` is hidden too, since it would end the verbatim early.
/** @param {string} source @returns {string} */
export function knitrDraft(source) {
  const lines = String(source ?? "").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const start = CHUNK_START.exec(withoutCarriageReturn(lines[i]));
    if (!start) {
      out.push(projectLine(lines[i]));
      i++;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !CHUNK_END.test(withoutCarriageReturn(lines[end]))) end++;
    const closed = end < lines.length;
    const last = closed ? end : lines.length - 1;
    const body = lines.slice(i + 1, closed ? end : lines.length);
    const hidden = !closed || HIDDEN_OPTION.test(start[1]) || body.some((line) => line.includes("\\end{verbatim}"));
    if (hidden) {
      for (let k = i; k <= last; k++) out.push("%");
    } else {
      out.push("\\begin{verbatim}", ...body, "\\end{verbatim}");
    }
    i = last + 1;
  }
  return out.join("\n");
}

/// The render tree with its knitr documents drafted as LaTeX. A tree whose
/// main file is not a knitr document is returned as it is. Otherwise every
/// `.Rnw` text is drafted, since the main file may `\input` the others, and the
/// keys keep their `.Rnw` names: TeX and the browser compiler both name the job
/// by stripping the extension.
/** @param {{ main: string, texts?: Record<string, string> } & Record<string, any>} tree */
export function knitrDraftTree(tree) {
  if (!tree?.texts || executionEngineOf(tree.main) !== "knitr") return tree;
  const texts = {};
  for (const [path, text] of Object.entries(tree.texts)) {
    texts[path] = /\.rnw$/i.test(path) && typeof text === "string" ? knitrDraft(text) : text;
  }
  return { ...tree, texts };
}
