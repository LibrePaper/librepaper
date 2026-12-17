import { escapeAt } from "./escapes.js";
import { figureWidth } from "../prosemirror/figure-width.js";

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
      const label = /^\\label[ \t]*\{/.exec(source.slice(at, to));
      const target = label && group(source, at + label[0].length - 1, to, comments);
      if (target && !/[{}\\\r\n]/.test(source.slice(target.from, target.to))) { at = target.end - 1; continue; }
      return false;
    }
    if (/[{}$#&_^~%]/.test(source[at])) return false;
  }
  return true;
}
function simpleGraphicsOptions(text) {
  return text.split(",").every(part => {
    const value = part.trim();
    return /^(?:width|height)\s*=\s*(?:(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|ex)|(?:\d+(?:\.\d+)?|\.\d+)?\\(?:textwidth|linewidth|columnwidth|textheight))$/.test(value) ||
      /^scale\s*=\s*(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) || /^keepaspectratio(?:\s*=\s*(?:true|false))?$/.test(value);
  });
}

/** One image and one literal caption; unknown figure programs remain opaque. */
export function latexFigureCaption(source, env, comments = new Map()) {
  if (!/^figure\*?$/.test(env.environment)) return null;
  const limit = env.closeStart;
  let at = env.openEnd, image = null, caption = null;
  const space = () => {
    while (at < limit) {
      if (comments.has(at)) at = comments.get(at);
      else if (/\s/.test(source[at])) at++;
      else break;
    }
  };
  space();
  if (source[at] === "[") {
    const placement = group(source, at, limit, comments, "[", "]");
    if (!placement || !/^[htbpH! ]*$/.test(source.slice(placement.from, placement.to))) return null;
    at = placement.end;
  }
  for (;;) {
    space();
    if (at === limit) return image && caption ? { ...caption, image: { path: image.path, width: figureWidth({ format: "latex", graphicsOptions: image.options }) } } : null;
    const command = /^\\(centering|includegraphics|caption|label)(?![A-Za-z@])/.exec(source.slice(at, limit));
    if (!command) return null;
    at += command[0].length;
    space();
    if (command[1] === "centering") continue;
    let optional = null;
    if (source[at] === "[" && ["includegraphics", "caption"].includes(command[1])) {
      optional = group(source, at, limit, comments, "[", "]");
      if (!optional) return null;
      at = optional.end; space();
    }
    const argument = group(source, at, limit, comments);
    if (!argument) return null;
    if (command[1] === "includegraphics") {
      if (image || !source.slice(argument.from, argument.to).trim() || /[{}\\%\r\n]/.test(source.slice(argument.from, argument.to)) ||
          optional && !simpleGraphicsOptions(source.slice(optional.from, optional.to))) return null;
      image = { path: source.slice(argument.from, argument.to).trim(), options: optional ? source.slice(optional.from, optional.to) : "" };
    } else if (command[1] === "caption") {
      if (caption || !literalCaption(source, argument.from, argument.to, comments) ||
          optional && !literalCaption(source, optional.from, optional.to, comments)) return null;
      caption = { from: argument.from, to: argument.to };
    } else if (/[{}\\\r\n]/.test(source.slice(argument.from, argument.to))) return null;
    at = argument.end;
  }
}
