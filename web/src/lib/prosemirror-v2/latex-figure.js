import { escapeAt } from "./escapes.js";
import { environmentAt } from "./latexenv.js";
import { figureWidth } from "../prosemirror/figure-width.js";
import { inlineObjects, shadowed } from "./latex.js";

function group(source, from, limit, comments, open = "{", close = "}") {
  if (source[from] !== open) return null;
  let depth = 0;
  for (let at = from; at < limit; at++) {
    if (comments.has(at)) { at = comments.get(at) - 1; continue; }
    if (source[at] === "\\") { at++; continue; }
    if (source[at] === open) depth++;
    else if (source[at] === close && --depth === 0) return { from: from + 1, to: at, end: at + 1 };
  }
  return null;
}
function literalCaption(source, from, to, comments) {
  if (/\r?\n[ \t]*\r?\n/.test(source.slice(from, to))) return false;
  for (let at = from; at < to; at++) {
    if (comments.has(at)) { at = comments.get(at) - 1; continue; }
    if (source[at] === "\\") {
      const escaped = escapeAt(source, at, "latex");
      if (escaped && escaped.to <= to) { at = escaped.to - 1; continue; }
      const label = /^\\(?:label|tnote)[ \t]*\{/.exec(source.slice(at, to));
      const target = label && group(source, at + label[0].length - 1, to, comments);
      if (target && !/[{}\\\r\n]/.test(source.slice(target.from, target.to))) { at = target.end - 1; continue; }
      return false;
    }
    if (/[{}$#&_^~%]/.test(source[at])) return false;
  }
  return true;
}
/** A relaxed figure caption: parse.js checks its inline pieces, so only a paragraph break is refused here. */
function unbroken(source, from, to) { return !/\r?\n[ \t]*\r?\n/.test(source.slice(from, to)); }
/** Protected inline objects a figure caption may keep, by source text: closed math, tilde, dashes, quotes, labels, citations, references, logos. */
export const captionObject = new RegExp(String.raw`^(?:\$(?!\$)(?:[^$\\]|\\[\s\S])*\$|~|-{2,3}|''|\x60\x60|\x60|\\(?:label\{[^{}]*\}|(?:${[...inlineObjects].join("|")})(?![A-Za-z@])(?:\[[^\]\r\n]*\])*(?:\{[^{}]*\})?))$`);
/** The next offset that is neither blank nor inside a comment, or the limit. */
function skipGap(source, at, limit, comments) {
  while (at < limit) {
    if (comments.has(at)) at = comments.get(at);
    else if (/\s/.test(source[at])) at++;
    else break;
  }
  return at;
}
const dimension = String.raw`(?:(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex)|(?:\d+(?:\.\d+)?|\.\d+)?\\(?:textwidth|linewidth|columnwidth|textheight))`;
const literalSize = new RegExp(`^(?:!|${dimension})$`), graphicsSize = new RegExp(`^(?:width|height)\\s*=\\s*${dimension}$`);
function simpleGraphicsOptions(text) {
  return text.split(",").every(part => {
    const value = part.trim();
    return graphicsSize.test(value) ||
      /^scale\s*=\s*(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) || /^keepaspectratio(?:\s*=\s*(?:true|false))?$/.test(value);
  });
}

const figureCommand = /^\\(centering|includegraphics|caption|label)(?![A-Za-z@])/;
const tableCommand = /^\\(centering|tiny|scriptsize|footnotesize|small|normalsize|large|caption|label)(?![A-Za-z@])/;

/**
 * One body item and one literal caption among the known commands of a float.
 * The body is the image, or what bodyAt finds where no known command starts.
 */
function scanFloat(source, env, comments, commands, bodyAt = null, notesAt = null, captionText = literalCaption) {
  const limit = env.closeStart;
  let at = env.openEnd, body = null, caption = null, notes = null;
  const space = () => { at = skipGap(source, at, limit, comments); };
  space();
  if (source[at] === "[") {
    const placement = group(source, at, limit, comments, "[", "]");
    if (!placement || !/^[htbpH! ]*$/.test(source.slice(placement.from, placement.to))) return null;
    at = placement.end;
  }
  for (;;) {
    space();
    if (at === limit) {
      const captions = [caption, body?.caption].filter(Boolean).length;
      return body && (notesAt ? notes && captions < 2 : captions === 1) ? { caption, body, notes } : null;
    }
    const command = commands.exec(source.slice(at, limit));
    if (!command) {
      const found = body && !notes && notesAt?.(at, limit);
      if (found) { notes = found; at = found.end; continue; }
      if (body || !bodyAt) return null;
      body = bodyAt(at, limit);
      if (!body) return null;
      at = body.to;
      continue;
    }
    at += command[0].length;
    space();
    if (!["includegraphics", "caption", "label"].includes(command[1])) continue;
    let optional = null;
    if (source[at] === "[" && ["includegraphics", "caption"].includes(command[1])) {
      optional = group(source, at, limit, comments, "[", "]");
      if (!optional) return null;
      at = optional.end; space();
    }
    const argument = group(source, at, limit, comments);
    if (!argument) return null;
    if (command[1] === "includegraphics") {
      if (body || !source.slice(argument.from, argument.to).trim() || /[{}\\%\r\n]/.test(source.slice(argument.from, argument.to)) ||
          optional && !simpleGraphicsOptions(source.slice(optional.from, optional.to))) return null;
      body = { path: source.slice(argument.from, argument.to).trim(), options: optional ? source.slice(optional.from, optional.to) : "" };
    } else if (command[1] === "caption") {
      if (caption || !captionText(source, argument.from, argument.to, comments) ||
          optional && !literalCaption(source, optional.from, optional.to, comments)) return null;
      caption = { from: argument.from, to: argument.to };
    } else if (/[{}\\\r\n]/.test(source.slice(argument.from, argument.to))) return null;
    at = argument.end;
  }
}

/** One image and one literal caption; unknown figure programs remain opaque. */
export function latexFigureCaption(source, env, comments = new Map(), relaxed = false) {
  if (!/^figure\*?$/.test(env.environment)) return null;
  const float = scanFloat(source, env, comments, figureCommand, null, null, relaxed ? unbroken : literalCaption);
  return float && { ...float.caption, literal: literalCaption(source, float.caption.from, float.caption.to, comments), image: { path: float.body.path, width: figureWidth({ format: "latex", graphicsOptions: float.body.options }) } };
}

function latexTableAt(source, at, limit, rowsOf) {
  if (!/^\\begin\{tabular[*xy]?\}/.test(source.slice(at, limit))) return null;
  const table = environmentAt(source, at, limit);
  if (!table?.environment) return null;
  const rows = rowsOf(table);
  return rows && { from: at, to: table.end, rows };
}
/** A \resizebox to literal sizes around one table. The range holds the whole wrapper, the rows only its cells. */
export function latexResizedTable(source, at, limit, comments, rowsOf) {
  const command = /^\\resizebox\*?(?![A-Za-z@])/.exec(source.slice(at, limit));
  if (!command) return null;
  let cursor = at + command[0].length, argument = null;
  for (let index = 0; index < 3; index++) {
    argument = group(source, skipGap(source, cursor, limit, comments), limit, comments);
    if (!argument || index < 2 && !literalSize.test(source.slice(argument.from, argument.to).trim())) return null;
    cursor = argument.end;
  }
  const table = latexTableAt(source, skipGap(source, argument.from, argument.to, comments), argument.to, rowsOf);
  return table && skipGap(source, table.to, argument.to, comments) === argument.to ? { from: at, to: argument.end, rows: table.rows } : null;
}

const noteSize = /^\\(?:tiny|scriptsize|footnotesize|small|normalsize)(?![A-Za-z@])/;
/** The \item list of a tablenotes environment, after any size commands, or null. It holds only text. */
function latexNotes(source, at, limit, comments) {
  const env = source.startsWith("\\begin{tablenotes}", at) && environmentAt(source, at, limit);
  if (!env?.environment) return null;
  let from = env.openEnd;
  if (source[from] === "[") {
    const option = group(source, from, env.closeStart, comments, "[", "]");
    if (!option || !/^[A-Za-z]*$/.test(source.slice(option.from, option.to))) return null;
    from = option.end;
  }
  while (true) {
    from = skipGap(source, from, env.closeStart, comments);
    const size = noteSize.exec(source.slice(from, env.closeStart));
    if (!size) break;
    from += size[0].length;
  }
  const to = from + source.slice(from, env.closeStart).trimEnd().length;
  if (/\\begin(?![A-Za-z@])|\r?\n[ \t]*\r?\n/.test(source.slice(from, to)) || [...comments.keys()].some(start => start >= from && start < to)) return null;
  return { from, to, end: env.end, items: true };
}
const partsOf = float => [float.caption, ...(float.body.parts ?? [float.body]), float.notes].filter(Boolean).sort((a, b) => a.from - b.from);
/** One table and its notes, and a caption of its own or none. The parts are in source order. */
function threepart(source, env, comments, tableAt) {
  const float = scanFloat(source, env, comments, tableCommand, tableAt, (at, limit) => latexNotes(source, at, limit, comments));
  return float && { to: env.end, caption: float.caption, parts: partsOf(float) };
}
/** The literal caption, the one table and any notes of a table float in source order, or null. */
export function latexTableFloat(source, env, comments, rowsOf, resizedAt) {
  const tableAt = (at, limit) => latexTableAt(source, at, limit, rowsOf) ?? resizedAt(at, limit);
  const float = scanFloat(source, env, comments, tableCommand, (at, limit) => {
    const inner = source.startsWith("\\begin{threeparttable}", at) && environmentAt(source, at, limit);
    return tableAt(at, limit) ?? (inner?.environment && threepart(source, inner, comments, tableAt));
  });
  return float && partsOf(float);
}
/** The parts of a threeparttable that stands alone, in source order, or null. */
export const latexThreepartFloat = (source, env, comments, rowsOf, resizedAt) =>
  threepart(source, env, comments, (at, limit) => latexTableAt(source, at, limit, rowsOf) ?? resizedAt(at, limit))?.parts;


/** One literal caption and one wholly protected algorithmic body. */
export function latexAlgorithmFloat(source, env, comments, macros) {
  const redefined = /\\(?:(?:(?:re)?newenvironment|newfloat|(?:New|Renew|Provide|Declare)DocumentEnvironment)\*?\s*\{algorithm(?:ic)?\*?\}|(?:alg(?:re)?newcommand|Declare(?:Document|Robust)Command)\*?\s*\{?\s*\\(?:caption|label)(?![A-Za-z@]))/;
  if (redefined.test(source) || ["algorithm", "endalgorithm", "algorithmic", "endalgorithmic", "caption", "label"].some(name => shadowed(source, `\\${name}`, macros))) return null;
  const float = scanFloat(source, env, comments, tableCommand, (at, limit) => {
    const body = environmentAt(source, at, limit);
    return body?.environment === "algorithmic" ? { from: at, to: body.end, opaque: true } : null;
  });
  return float && partsOf(float);
}
