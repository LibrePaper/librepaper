// Identify native programming regions without evaluating their contents.
export function latexCodeBoundary(source, start) {
  const rest = source.slice(start);
  const lineEnd = source.indexOf("\n", start);
  const endOfLine = lineEnd < 0 ? source.length : lineEnd + 1;
  const line = source.slice(start, endOfLine);
  if (/^[ \t]*\\(?:futurelet(?![A-Za-z@])|expandafter\\def(?![A-Za-z@]))/.test(line) ||
      /^[ \t]*\\[A-Za-z@]+\s*=\s*-?\d+\s*(?:%[^\n]*)?\r?\n?$/.test(line)) return endOfLine;
  let opening, closing;
  if (/^[ \t]*\\ExplSyntaxOn(?![A-Za-z@])/.test(rest)) {
    opening = "ExplSyntaxOn"; closing = "ExplSyntaxOff";
  } else if (/^[ \t]*\\begingroup\s*(?:%[^\n]*\n\s*)?\\catcode(?![A-Za-z@])/.test(rest)) {
    opening = "begingroup"; closing = "endgroup";
  } else if (/^[ \t]*\\ifnum(?![A-Za-z@])/.test(rest)) {
    opening = "ifnum"; closing = "fi";
  } else return null;
  let depth = 0;
  // Escaped characters and comments cannot introduce boundary commands.
  const tokens = /%[^\r\n]*|\\([A-Za-z@]+|.)/g;
  for (const match of rest.matchAll(tokens)) {
    const name = match[1];
    if (!name) continue;
    if (name === opening || opening === "ifnum" && /^if(?:x|num|dim|odd|case|cat|defined|csname|true|false|hmode|vmode|mmode|inner|void|hbox|vbox|eof)$/.test(name)) depth++;
    if (name === closing && --depth === 0) {
      const end = start + match.index + match[0].length;
      const nextLine = source.indexOf("\n", end);
      const tailEnd = nextLine < 0 ? source.length : nextLine + 1;
      // Do not absorb ordinary prose after a closing command.
      return source.slice(end, tailEnd).trim() ? end : tailEnd;
    }
  }
  // An unterminated program remains source through the end of the manuscript.
  return source.length;
}
