import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

export const isAuthorNote = mark => mark.type.name === "text_style" && /^\\(?:todo|TODO|fixme|FIXME|placeholder)(?![A-Za-z@])/.test(mark.attrs.sourceOpen);

/** Definitions suppress the built-in projection, regardless of their body. */
export function latexAuthorNoteOverrides(source) {
  const names = new Set();
  const pattern = /\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand|def|gdef|edef|xdef|let|csdef|csedef)\*?\s*(?:\{\s*)?\\?(todo|TODO|fixme|FIXME|placeholder)(?![A-Za-z@])/g;
  for (const match of source.matchAll(pattern)) names.add(match[1]);
  return names;
}

export function scanLatexAuthorNotes(source, overrides = new Set()) {
  const found = [];
  for (const match of source.matchAll(/\\(todo|TODO|fixme|FIXME|placeholder)(?![A-Za-z@])[ \t]*/g)) {
    if (overrides.has(match[1])) continue;
    let slashes = 0;
    for (let at = match.index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    if (slashes % 2) continue;
    let at = match.index + match[0].length;
    if (source[at] === "[") {
      const end = balancedGroupEnd(source, at, "[", "]");
      if (end == null || /[\r\n\[\]\\]/.test(source.slice(at + 1, end - 1))) continue;
      let depth = 0, valid = true;
      for (const char of source.slice(at + 1, end - 1)) {
        if (char === "{") depth++;
        if (char === "}" && --depth < 0) valid = false;
      }
      if (!valid || depth) continue;
      at = end;
      while (/[ \t]/.test(source[at] || "")) at++;
    }
    if (source[at] !== "{") continue;
    const end = balancedGroupEnd(source, at, "{", "}");
    if (end == null) continue;
    // Only literal, single-line text. Nested commands, groups and equations
    // remain source objects rather than pretending their output is editable.
    const body = source.slice(at + 1, end - 1);
    // Native escaped specials are literal characters, not nested commands.
    if (/[\\{}%$#&_~^\r\n]/.test(body.replace(/\\(?:textbackslash|textasciitilde|textasciicircum)\{\}/g, "").replace(/\\[%$&_#{}]/g, ""))) continue;
    found.push({ from: match.index, to: end, contentFrom: at + 1, contentTo: end - 1,
      open: source.slice(match.index, at + 1), close: "}", textWrapper: true,
      type: "text_style", args: "style:italic", authorNote: true, emptyPolicy: "remove" });
  }
  return found;
}
