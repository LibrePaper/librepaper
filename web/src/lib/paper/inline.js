// The inline markup of a paragraph that the paper layer draws in place: the
// markers of bold, italic, code and the other styled spans are hidden and the
// text between them is styled. The functions take tokens from the visual-markup
// languages, so every format that tokenizes its inline markup gets the same
// treatment. Nothing here touches CodeMirror.

// Per language: the token name that means each inline kind. A token is read
// only when its kind is in `kinds` and its name is in `names`, so a name shared
// by two token kinds (Typst's raw `inline` and the command names) stays apart.
const LANGUAGES = {
  markdown: {
    names: { strong: "strong", emph: "emph", strike: "strike", sub: "sub", sup: "sup", code: "code", href: "link" },
  },
  org: {
    names: { strong: "strong", emph: "emph", strike: "strike", code: "code", href: "link", span: "underline" },
    // Org's span is underline only with the class the parser sets.
    accept: { span: (token) => token.meta?.classes === "underline" },
  },
  typst: {
    names: { strong: "strong", emph: "emph", inline: "code", link: "link" },
    kinds: { inline: "raw" },
    // A link with no trailing content block has its URL in the parentheses, not visible text.
    accept: { link: (token) => token.meta?.raw !== "true" },
  },
  latex: {
    // A command's arguments are in `args`, and its `body` is the last one; `body` below names the visible range per command.
    names: { textbf: "strong", textit: "emph", emph: "emph", texttt: "code", underline: "underline", sout: "strike", href: "link" },
    kinds: { textbf: "command", textit: "command", emph: "command", texttt: "command", underline: "command", sout: "command", href: "command" },
    body: {
      textbf: (token) => token.args?.[0],
      textit: (token) => token.args?.[0],
      emph: (token) => token.args?.[0],
      texttt: (token) => token.args?.[0],
      underline: (token) => token.args?.[0],
      sout: (token) => token.args?.[0],
      // The second argument is the link text; the first is the URL.
      href: (token) => token.args?.[1],
    },
  },
};

// The CSS class of each inline kind.
export const INLINE_CLASSES = {
  strong: "cm-lp-paper-strong",
  emph: "cm-lp-paper-emphasis",
  code: "cm-lp-paper-inline-code",
  link: "cm-lp-paper-link",
  strike: "cm-lp-paper-strike",
  sub: "cm-lp-paper-sub",
  sup: "cm-lp-paper-sup",
  underline: "cm-lp-paper-underline",
};

// The normalized kind of a token in a language, or null when the token is not a styled span.
export function inlineKind(language, token) {
  const rules = LANGUAGES[language];
  if (!rules || !token) return null;
  const name = Object.hasOwn(rules.names, token.name) ? token.name : null;
  if (name === null) return null;
  if (rules.kinds?.[name] && rules.kinds[name] !== token.kind) return null;
  if (rules.accept?.[name] && !rules.accept[name](token)) return null;
  return rules.names[name];
}

// The hide and mark ranges for the styled tokens that lie inside `paragraph`,
// and a widget range for each inline math token there, drawn in place of its source.
// `revealed(token)` is true when the caret touches the token, so its markers
// show; `annotated(token)` is true when a comment or tracked change sits on it.
// A token whose hidden markers span a newline stays source, as a multiline link does.
// The tokens, `paragraph` and `text` are in the coordinates of `text`, which may be
// a slice of the document; `offset` is added to every range emitted. The
// `revealed` and `annotated` callbacks receive the tokens in those same slice
// coordinates, so the caller shifts them back to document offsets. A widget spec
// carries its `token` in slice coordinates, because the widget reads its text from the slice.
export function inlineSpecs(tokens, language, paragraph, { revealed, annotated, text, offset = 0 }) {
  const specs = [];
  const visit = (token) => {
    if (token.to < paragraph.from || token.from > paragraph.to) return;
    const inside = token.from >= paragraph.from && token.to <= paragraph.to;
    // Inline math is drawn by its widget, not styled; its children are never visited.
    if (token.kind === "math") {
      const source = text.slice(token.from, token.to);
      if (inside && !token.display && token.body && !revealed(token) && !annotated(token) && !/[\r\n]/.test(source)) {
        specs.push({ type: "widget", widget: "math", from: token.from + offset, to: token.to + offset, token });
      }
      return;
    }
    const kind = inside ? inlineKind(language, token) : null;
    const body = kind ? (LANGUAGES[language].body?.[token.name]?.(token) ?? token.body) : null;
    if (kind && body && !revealed(token) && !annotated(token)) {
      const hidden = [
        { from: token.from, to: body.from },
        { from: body.to, to: token.to },
      ].filter((range) => range.from < range.to);
      const multiline = hidden.some((range) => /[\r\n]/.test(text.slice(range.from, range.to)));
      if (!multiline) {
        for (const range of hidden) specs.push({ type: "hide", from: range.from + offset, to: range.to + offset });
        if (body.from < body.to) specs.push({ type: "mark", from: body.from + offset, to: body.to + offset, kind });
      }
    }
    // The children are styled whether or not their parent is: bold inside an italic word, or inside a revealed span.
    for (const child of token.children ?? []) visit(child);
  };
  for (const token of tokens) visit(token);
  return specs;
}
