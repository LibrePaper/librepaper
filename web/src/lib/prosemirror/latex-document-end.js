import { scanInlineCode } from "../prosemirror-shared/inline-scanner.js";

/**
 * Offset of the `\end{document}` that closes the body starting at `from`, or
 * null. LaTeX reads nothing after it, so that text belongs to no block. One in
 * code, or inside another environment, such as an example in a custom listing,
 * does not count. Comments are projected out of `source` before this.
 */
export function latexDocumentEnd(source, from) {
  const closing = /\\end[ \t]*\{document\}/g;
  closing.lastIndex = from;
  const first = closing.exec(source);
  // Nearly every document ends here, without a scan of its body.
  if (!first || !source.slice(closing.lastIndex).trim()) return first?.index ?? null;
  const code = scanInlineCode(source, "latex").filter(span => span.code);
  // Code environments are skipped from the start: a preamble can hold a whole example document.
  const tokens = /\\begin\{(verbatim\*?|Verbatim\*?|lstlisting\*?|minted|alltt|comment|tcblisting|filecontents\*?)\}[\s\S]*?(?:\\end\{\1\}|$)|\\(begin|end)[ \t]*\{([^{}\\]+)\}|\\[\s\S]/g;
  const open = [];
  let next = 0;
  for (let match; (match = tokens.exec(source));) {
    while (code[next]?.to <= match.index) next++;
    if (code[next]?.from <= match.index) { tokens.lastIndex = code[next].to; continue; }
    const [, , edge, name] = match;
    // Preamble macros can open an environment that another macro closes.
    if (!edge || match.index < from) continue;
    if (edge === "begin") { open.push(name); continue; }
    if (name === "document" && !open.length) return match.index;
    const opened = open.lastIndexOf(name);
    if (opened >= 0) open.length = opened;
  }
  return null;
}
