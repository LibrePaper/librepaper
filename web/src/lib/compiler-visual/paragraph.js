import { parseDocument } from "./source/parse.js";
import { siblingBreak } from "./html-structure.js";

// The caller has already verified the caret at the end of a rendered text
// block. Insert beyond its native closing delimiters, never inside its last run.
export function paragraphAfter(project, file, offset) {
  const source = project.texts[file];
  if (file !== (project.active || project.main) || typeof source !== "string" ||
      !Number.isInteger(offset) || offset < 0 || offset > source.length) return null;
  const suffix = source.slice(offset);
  if (/\.html?$/i.test(file)) {
    const close = /^(?:\s*<\/(?:strong|em|b|i|s|u|a|span|code|sub|sup)\s*>)*\s*<\/(p|h[1-6])\s*>/i.exec(suffix);
    if (!close) return null;
    const at = offset + close[0].length;
    const open = [...source.slice(0, offset).matchAll(new RegExp("<" + close[1] + "(?=[\\s/>])", "gi"))].at(-1);
    const lead = open ? siblingBreak(source, open.index) : "";
    return { at, insert: lead + "<p></p>", caret: at + lead.length + 3 };
  }

  const latex = /\.tex$/i.test(file);
  let at;
  if (/\.org$/i.test(file)) {
    // Keep closing emphasis delimiters and heading tags on the original line.
    const block = parseDocument(source, "org").blocks.find(b =>
      (b.kind === "prose" || b.kind === "heading") && b.inline?.at(-1)?.to === offset);
    if (!block) return null;
    at = block.to - (/\r?\n$/.exec(source.slice(block.from, block.to))?.[0].length ?? 0);
  } else {
    if (!latex && !/\.(?:md|markdown|qmd|typ)$/i.test(file)) return null;
    const close = latex ? /^\}*[ \t]*(?:%[^\r\n]*)?/ : /^[*_~`]*[ \t]*/;
    at = offset + close.exec(suffix)[0].length;
    // Title/author metadata belongs to the preamble. Enter must not create a
    // normal prose paragraph there (which would render before \begin{document}).
    if (latex && /^\s*\\(?:title|author)\b/i.test(source.slice(source.lastIndexOf("\n", offset) + 1))) return null;
  }
  const tail = source.slice(at);
  if (tail && !/^[\r\n]/.test(tail) && !(latex && tail.startsWith("\\end{document}"))) return null;
  const newline = /\r\n?|\n/.exec(tail)?.[0] ?? /\r\n?|\n/.exec(source)?.[0] ?? "\n";
  const lead = newline.repeat(2);
  // One newline after a heading is enough for its existing body, but the
  // inserted prose needs a blank line of its own before that body.
  const more = tail.startsWith(newline) && tail.length > newline.length &&
    !/^[ \t]*[\r\n]/.test(tail.slice(newline.length));
  return { at, insert: lead + (more ? newline : ""), caret: at + lead.length };
}
