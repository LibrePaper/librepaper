import { environmentAt } from "./source/latexenv.js";
import { latexFigureCaption } from "./source/latex-figure.js";
import { orgSyntax } from "../org-language/syntax.js";
import { markdownMathEnd } from "./source/markdown-native.js";
import { parseDocument } from "./source/parse.js";
import { typstSyntax } from "../typst-language/module.js";

// MathML descendants are presentation, never editable runs. Only examine
// the native gap adjacent to verified prose when the user opens the dialog.
// Require one complete formula and one drawing in that gap.
export function mathRange({ file, from, to, left, right, tex = undefined }, project) {
  const format = ({ tex: "latex", org: "org", md: "markdown", markdown: "markdown", qmd: "quarto", typ: "typst" })[file.split(".").pop().toLowerCase()];
  if (!format || from >= to || !(left || right)) return null;
  const gap = project.texts[file].slice(from, to);
  const text = gap.trim();
  const offset = from + gap.length - gap.trimStart().length;
  if (format === "org") {
    const node = orgSyntax()?.parse(project.texts[file]).resolveInner(offset, 1);
    return node && (node.name === "InlineMath" || node.name === "DisplayMath") &&
      node.from === offset && node.to === offset + text.length ? { file, from: node.from, to: node.to } : null;
  }
  if (format === "quarto") {
    // Q2 supplies the TeX payload. Verify one complete enclosure between
    // the two independent source anchors without parsing a document.
    if (!left || !right || typeof tex !== "string" || !tex.trim()) return null;
    const delimiter = text.startsWith("$$") ? "$$" : "$";
    if (text !== delimiter + tex + delimiter ||
        markdownMathEnd(text, 0, text.length, null, "prose") !== text.length) return null;
    return { file, from: offset, to: offset + text.length };
  }
  if (format === "typst") {
    const tree = typstSyntax()?.tree(project.texts[file]);
    if (!tree) return null;
    const matches = [];
    let invalid = false;
    tree.iterate({ from: offset, to: offset + text.length, enter(node) {
      if (node.type.isError) invalid = true;
      if (node.name !== "Equation" || node.from < offset || node.to > offset + text.length) return;
      matches.push({ file, from: node.from, to: node.to });
    }});
    const [match] = matches;
    return !invalid && matches.length === 1 && (!left || match.from === offset) && (!right || match.to === offset + text.length) ? match : null;
  }
  // A display between a list and a figure may share its verified gap
  // with environment closers and the start of the next float. Accept only
  // a complete, standalone display. Never skip arbitrary TeX commands.
  if (format === "latex" && left && right) {
    const source = project.texts[file];
    const at = offset + /^(?:\\end\{[A-Za-z]+\*?\}\s*)*/.exec(text)[0].length;
    const env = environmentAt(source, at, to);
    if (/^(?:equation|align|gather|displaymath)\*?$/.test(env?.environment)) {
      const rest = source.slice(env.end, to);
      if (!rest.trim()) return { file, from: at, to: env.end };
      const next = env.end + rest.length - rest.trimStart().length;
      const figure = environmentAt(source, next, source.length);
      if (figure?.environment && latexFigureCaption(source, figure)?.from === to)
        return { file, from: at, to: env.end };
    }
  }
  const candidates = [];
  for (const block of parseDocument(text, format).blocks) {
    for (const node of block.inline ?? [block]) {
      if (node.kind !== "opaque") continue;
      const raw = text.slice(node.from, node.to).trim();
      if (/^\$[\s\S]+\$$/.test(raw) ||
          (format === "latex" && /^(?:\\\[[\s\S]+\\\]|\\\([\s\S]+\\\)|\\begin\{(equation\*?|align\*?|gather\*?|displaymath)\}[\s\S]+\\end\{\1\})$/.test(raw))) {
        candidates.push({ start: node.from, end: node.to });
      }
    }
  }
  if (candidates.length !== 1) return null;
  const [{ start, end }] = candidates;
  if ((left && start !== 0) || (right && end !== text.length)) return null;
  return { file, from: offset + start, to: offset + end };
}

// Typst stamps scalar columns with an exclusive end. Tag 0 is the main
// file; the trial worker does not return the table of included file tags.
// Comrak stamps inclusive UTF-8 columns in the main file.
export function mathPositions(project) {
  const file = project.active || project.main;
  const typst = /\.typ$/i.test(project.main);
  const source = project.texts[file];
  const claims = new Map();
  let starts;
  function offset(line, column) {
    let at = starts[line - 1];
    if (at == null || column < 0) return null;
    while (column > 0) {
      const c = source.codePointAt(at);
      if (c == null || c === 10 || c === 13) return null;
      column -= typst || c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
      at += c > 65535 ? 2 : 1;
    }
    return column === 0 ? at : null;
  }
  return element => {
    const pos = element.getAttribute("data-sourcepos");
    if (!pos || !(typst || /\.(md|markdown)$/i.test(project.main))) return null;
    const pattern = typst ? /^0:(\d+):(\d+)-0:(\d+):(\d+)$/ : /^(\d+):(\d+)-(\d+):(\d+)$/;
    const match = pattern.exec(pos);
    if (!match || file !== project.main) return false;
    starts ??= [0, ...Array.from(source.matchAll(/\n/g), m => m.index + 1)];
    const from = offset(+match[1], +match[2] - 1), to = offset(+match[3], +match[4] - Number(typst));
    if (from == null || to == null || to <= from) return false;
    const target = { math: true, file, from, to, left: true, right: true, duplicate: false };
    const key = from + ":" + to;
    const previous = claims.get(key);
    if (previous) target.duplicate = previous.duplicate = true;
    claims.set(key, target);
    return target;
  };
}
