// The caller has already verified the caret at the end of a rendered text
// block. Insert beyond its native closing delimiters, never inside its last run.
export function paragraphAfter(project, file, offset) {
  const source = project.texts[file];
  if (file !== (project.active || project.main) || typeof source !== "string" ||
      !Number.isInteger(offset) || offset < 0 || offset > source.length) return null;
  const suffix = source.slice(offset);
  if (/\.html?$/i.test(file)) {
    const close = /^(?:\s*<\/(?:strong|em|b|i|s|u|a|span|code|sub|sup)\s*>)*\s*<\/(?:p|h[1-6])\s*>/i.exec(suffix);
    if (!close) return null;
    const at = offset + close[0].length;
    return { at, insert: "<p></p>", caret: at + 3 };
  }

  const latex = /\.tex$/i.test(file);
  if (!latex && !/\.(?:md|markdown|typ)$/i.test(file)) return null;
  const close = latex ? /^\}*[ \t]*(?:%[^\r\n]*)?/ : /^[*_~`]*[ \t]*/;
  const at = offset + close.exec(suffix)[0].length;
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
