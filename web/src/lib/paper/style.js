// The stylesheet that gives an editor block the preview's typography. The page
// CSS is written for a whole page, so it is scoped to the block's container,
// and the page's layout (width, margin, paper colour) is undone so the block
// sits in the editor column.

// The values of the `margin` shorthand in the first rule whose selector list
// satisfies `matches`, or null. Only plain lengths are taken.
function pageMargin(pageCss, matches, resolveTokens) {
  const length = /^(?:0|-?[\d.]+(?:px|r?em))$/;
  const margin = /(?<![\w-])margin:\s*([^;}]+)/;
  const declaration = margin.exec(pageDeclarations(pageCss, (selectors, body) => matches(selectors) && margin.test(body)));
  if (!declaration) return null;
  const values = resolveTokens(declaration[1]).trim().split(/\s+/);
  return values.every((value) => length.test(value)) ? values : null;
}

// The active CodeMirror marks sit outside `.cm-lp-paper`, so they cannot
// inherit the custom properties declared on the scoped page root. Reuse the
// page's custom-property declarations on the editor, including its dark mode.
function* matchingPageDeclarations(pageCss, matches) {
  for (const rule of pageCss.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = rule[1].split(",").map((selector) => selector.trim());
    if (matches(selectors, rule[2])) yield rule[2].trim();
  }
}

function pageDeclarations(pageCss, matches) {
  return matchingPageDeclarations(pageCss, matches).next().value ?? "";
}

function pageCustomProperties(declarations) {
  return declarations.split(";").filter((value) => value.trim().startsWith("--")).join(";");
}

/**
 * The stylesheet for blocks drawn from a page whose CSS is `pageCss`.
 * @param {string} pageCss the text of the page's first `<style>`
 * @returns {string}
 */
export function paperStylesheet(pageCss) {
  // `body` becomes the scope root, and so does `:root`: the page's custom
  // properties (the house colours) must reach the block. The dark theme is
  // the `lp-dark` class on the editor, an ancestor of the scope root, so a
  // selector that names it is rewritten to `.lp-dark :scope`.
  const scoped = pageCss
    .replace(/(^|[\s,}])body\s*\{/g, "$1:scope {")
    .replace(/(?:html|:root)\.lp-dark(?![\w-])|\.lp-dark\s+(?::root|html)(?![\w-])/g, ".lp-dark :scope")
    .replace(/:root(?![\w-])/g, ":scope")
    .replace(/(?<![\w-])\.lp-dark(?!\s*:scope)(?![\w-])/g, ".lp-dark :scope");
  const rootProperties = pageCustomProperties([...matchingPageDeclarations(pageCss, (selectors) => selectors.includes(":root"))].join(";"));
  const darkProperties = pageCustomProperties([...matchingPageDeclarations(pageCss, (selectors) => selectors.includes(".lp-dark"))].join(";"));
  const rootTokens = new Map(rootProperties.split(";").map((declaration) => {
    const colon = declaration.indexOf(":");
    return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()];
  }));
  const resolveTokens = (value) => value.replace(/var\((--[\w-]+)\)/g, (whole, name) => rootTokens.get(name) ?? whole);

  // Give the active source the body font. Resolve the font shorthand token
  // first, then resolve its size, line height and family.
  const body = pageDeclarations(pageCss, (selectors) => selectors.includes("body"));
  const bodyFont = /(?:^|;)\s*font:\s*([^;]+)/.exec(body)?.[1].trim() ?? "";
  const font = /^(\S+)\s*\/\s*(\S+)\s+(.+)$/.exec(resolveTokens(resolveTokens(bodyFont)));
  const inlineDeclarations = (selector) => pageDeclarations(pageCss, (selectors) => selectors.includes(selector));
  const headingDeclarations = (level) => pageDeclarations(pageCss, (selectors, body) => selectors.includes(`h${level}`) && /(?:^|;)\s*font-size\s*:/.test(body));
  const latexHeadingFontSize = (selector) => {
    const declarations = inlineDeclarations(selector);
    return /(?:^|;)\s*font-size\s*:\s*([^;]+)/.exec(declarations)?.[1]?.trim();
  };
  // In the preview a heading's top margin collapses with the paragraph margin
  // above it. Here each block keeps its margins inside, so a heading that opens
  // a block takes only the part of its margin the paragraph above does not give.
  // The paragraph margin is in the body's em, which is not the heading's em.
  const paragraph = pageMargin(pageCss, (selectors) => selectors.includes("p"), resolveTokens);
  let paragraphBottom = paragraph && (paragraph[2] ?? paragraph[0]);
  const em = paragraphBottom && /^([\d.]+)em$/.exec(paragraphBottom);
  if (em) paragraphBottom = font ? `${em[1]} * ${font[1]}` : null;
  const headingGap = paragraphBottom
    ? [1, 2, 3, 4, 5, 6]
        .map((level) => {
          const heading = pageMargin(pageCss, (selectors) => selectors.includes(`h${level}`), resolveTokens);
          return heading
            ? `:scope > section[class^="ltx_"] > h${level}:first-child, :scope > h${level}:first-child { margin-top: max(0px, calc(${heading[0]} - ${paragraphBottom})); }`
            : "";
        })
        .join("\n")
    : "";
  const sourceType = [
    font
      ? `.cm-editor.cm-lp-visual.cm-lp-paper-editor {
  --doc-font: ${font[3]};
  --doc-font-size: ${font[1]};
  --doc-line-height: ${font[2]};
}`
      : "",
    ".cm-editor.cm-lp-paper-editor .cm-line { padding-inline: 0; }",
    `.cm-editor.cm-lp-paper-editor .cm-line.cm-lp-paper-heading { ${inlineDeclarations("h1")} }`,
    ...[1, 2, 3, 4, 5, 6].map((level) => {
      const declarations = (headingDeclarations(level) || `font-size: ${[2, 1.5, 1.25, 1.125, 1, 0.875][level - 1]}em; font-weight: 700; margin: 0.83em 0;`).replace(/\bmargin(?=\s*:)/g, "padding");
      const margin = pageMargin(pageCss, (selectors) => selectors.includes(`h${level}`), resolveTokens);
      const adjusted = margin && paragraphBottom ? `padding-top: max(0px, calc(${margin[0]} - ${paragraphBottom}));` : "";
      return `.cm-editor.cm-lp-paper-editor .cm-line.cm-lp-paper-heading-${level} { ${declarations}; ${adjusted} }`;
    }),
    ...[[2, ".ltx_title_section"], [3, ".ltx_title_subsection"], [4, ".ltx_title_subsubsection"]].map(([level, selector]) => {
      const fontSize = latexHeadingFontSize(selector);
      return fontSize ? `.cm-editor.cm-lp-paper-editor .cm-line.cm-lp-paper-latex-heading-level-${level} { font-size: ${fontSize}; }` : "";
    }),
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-heading-prefix { margin-right: .5em; color: var(--lp-muted); font-weight: 600; }",
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-heading-delimiter { color: var(--lp-muted); }",
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-heading-delimiter span { color: inherit; }",
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-latex-heading-delimiter { font-family: var(--lp-mono, monospace); font-size: .72em; font-weight: 400; }",
    paragraphBottom ? `.cm-editor.cm-lp-paper-editor .cm-line.cm-lp-paper-paragraph-end { padding-bottom: calc(${paragraphBottom}); }` : "",
    rootProperties ? `.cm-editor.cm-lp-paper-editor {\n${rootProperties}\n}` : "",
    darkProperties ? `.lp-dark .cm-editor.cm-lp-paper-editor, .cm-editor.cm-lp-paper-editor.lp-dark {\n${darkProperties}\n}` : "",
    ".cm-editor.cm-lp-paper-editor, .lp-dark .cm-editor.cm-lp-paper-editor, .cm-editor.cm-lp-paper-editor.lp-dark { --lp-paper: var(--color-shell); --lp-ink: var(--color-text); }",
    `.cm-editor.cm-lp-paper-editor .cm-lp-paper-emphasis { ${inlineDeclarations("em")} }`,
    `.cm-editor.cm-lp-paper-editor .cm-lp-paper-strong { ${inlineDeclarations("strong")} }`,
    `.cm-editor.cm-lp-paper-editor .cm-lp-paper-inline-code { ${inlineDeclarations("code")} }`,
    `.cm-editor.cm-lp-paper-editor .cm-lp-paper-link { ${inlineDeclarations("a")} }`,
    // The house page has no rule for these spans in every format, so each has a plain fallback.
    `.cm-editor.cm-lp-paper-editor .cm-lp-paper-strike { ${inlineDeclarations("del") || "text-decoration: line-through;"} }`,
    `.cm-editor.cm-lp-paper-editor .cm-lp-paper-underline { ${inlineDeclarations("u") || "text-decoration: underline;"} }`,
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-sub { font-size: smaller; vertical-align: sub; }",
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-sup { font-size: smaller; vertical-align: super; }",
    // Syntax highlighting adds spans inside the marks. Let the house style reach the text.
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-strong span { font-weight: inherit; }",
    ".cm-editor.cm-lp-paper-editor :is(.cm-lp-paper-link, .cm-lp-paper-inline-code) span { color: inherit; }",
    // The space of a joined line break disappears where the row wraps at it, as a space in the drawn block does.
    ".cm-editor.cm-lp-paper-editor .cm-lp-paper-join { white-space: normal; }",
    // A blank source line between two drawn blocks is collapsed here: the
    // widgets' own margins give the gap the preview has.
    ".cm-editor.cm-lp-paper-editor .cm-line.cm-lp-paper-gap { height: 0; padding: 0; font-size: 0; line-height: 0; overflow: hidden; }",
    // The caret's line between two blocks takes no height; the caret is drawn up in the gap between them.
    ".cm-editor.cm-lp-paper-editor .cm-line.cm-lp-paper-gap-caret { height: 0; padding: 0; overflow: visible; transform: translateY(-1.35em); }",
  ].join("\n");
  // A code card's caption bar sits on its code (the house's file-name bar). A card whose code is not in the
  // document is dashed, so it reads as not part of the document while staying readable. These rules sit
  // outside the @scope and win over the page's on specificity (two classes against one).
  const cellStyle = `.cm-lp-paper.cm-lp-paper-object-selected,
.cm-lp-paper.cm-lp-paper-figure-selected {
  outline: 2px solid var(--color-focus, currentColor);
  outline-offset: 3px;
}
.cm-lp-paper.cm-lp-paper-has-figure,
.cm-lp-paper.cm-lp-paper-object { position: relative; }
.cm-lp-paper .cm-lp-figure-edit {
  position: absolute;
  z-index: 1;
  top: 0.5rem;
  right: 0.5rem;
  padding: 0.35rem 0.65rem;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text);
  background: var(--color-shell);
  box-shadow: 0 1px 4px color-mix(in srgb, var(--color-text) 18%, transparent);
  font: 0.8rem/1.2 var(--lp-sans, sans-serif);
  cursor: pointer;
}
.cm-lp-paper .cm-lp-figure-edit:hover,
.cm-lp-paper .cm-lp-figure-edit:focus-visible {
  border-color: var(--color-focus, currentColor);
  outline: 2px solid var(--color-focus, currentColor);
  outline-offset: 2px;
}
.cm-lp-figure-source-dialog {
  box-sizing: border-box;
  width: min(54rem, calc(100vw - 2rem));
  max-height: calc(100dvh - 2rem);
  max-width: none;
  margin: auto;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 0.6rem;
  color: var(--color-text);
  background: var(--color-shell);
  box-shadow: 0 1rem 3rem color-mix(in srgb, var(--color-text) 30%, transparent);
}
.cm-lp-figure-source-dialog::backdrop { background: color-mix(in srgb, var(--color-text) 45%, transparent); }
.cm-lp-figure-source-form { display: grid; min-width: 0; gap: 1rem; padding: clamp(1.25rem, 4vw, 2rem); }
.cm-lp-figure-source-editor {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  min-height: min(16rem, 35vh);
  max-height: 55vh;
  padding: 0.9rem 1rem;
  resize: vertical;
  font: 0.9rem/1.5 var(--font-mono, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.cm-lp-figure-source-editor.cm-lp-code-source-dialog { min-height: min(30rem, 60vh); max-height: 70vh; }
.cm-lp-figure-source-actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
.cm-lp-figure-source-actions button {
  padding: 0.45rem 0.8rem;
  border: 1px solid var(--color-border);
  border-radius: 0.35rem;
  color: inherit;
  background: var(--color-shell);
  cursor: pointer;
}
.cm-lp-figure-source-actions button[type="submit"] { color: var(--color-on-brand); background: var(--color-brand); }
.cm-lp-figure-source-actions button:disabled { opacity: 0.55; cursor: not-allowed; }
.cm-lp-figure-source-changed { margin: 0; color: var(--color-error-text); }
.cm-lp-paper .lp-paper-cell-head {
  display: flex;
  align-items: baseline;
  gap: 0.6em;
  padding-bottom: 0.35rem;
}
.cm-lp-paper .lp-paper-cell-lang { font-family: var(--lp-mono); font-size: 0.75rem; }
.cm-lp-paper .lp-paper-cell-label { font-family: var(--lp-sans); }
.cm-lp-paper .lp-paper-cell-note {
  margin-left: auto;
  font-family: var(--lp-sans);
  font-size: 0.72rem;
  color: var(--lp-muted);
  text-transform: none;
  letter-spacing: normal;
}
.cm-lp-paper .lp-paper-cell-lines {
  margin-left: auto;
  font-family: var(--lp-sans);
  font-size: 0.72rem;
  color: var(--lp-muted);
}
.cm-lp-paper .lp-paper-cell-note + .lp-paper-cell-lines { margin-left: 0.75em; }
.cm-lp-paper .lp-paper-cell-collapsed {
  border-bottom: 1px solid var(--lp-rule);
  border-radius: 8px;
}
.cm-lp-paper .lp-paper-cell-quiet,
.cm-lp-paper .lp-paper-cell-quiet + pre { border-style: dashed; }
`;
  // The overrides sit inside the same @scope, after the page rules: a scoped
  // rule beats an unscoped one of equal specificity, so outside it they lose.
  // The rest puts back what the page leaves to the browser's defaults and the
  // app's reset takes away, and stops the editor's pre-wrap from turning the
  // line breaks between rendered tags into blank lines.
  // The widget is a flow root so its children's margins stay inside it: CodeMirror
  // measures the widget's height, and a margin that collapsed out would be missed.
  // The last child keeps its bottom margin, which is the gap to the next block.
  return [
    `@scope (.cm-lp-paper) {\n${scoped}
:scope, .lp-dark :scope {
  --lp-paper: var(--color-shell);
  --lp-ink: var(--color-text);
}
:scope {
  max-width: none;
  margin: 0;
  padding: 0;
  display: flow-root;
  background: transparent;
  color: inherit;
  white-space: normal;
}
:scope > :first-child { margin-top: 0; }
/* Four Typst templates use unclassified elements for their title. */
:scope:where(.cm-lp-paper-typst *) > header.title-block > div[style*="text-align: center"]:first-child > div:first-child,
:scope:where(.cm-lp-paper-typst *) > header.title-block > div[style*="text-align: left"] > div > p:first-child > strong,
:scope:where(.cm-lp-paper-typst *) > header.title-block > p:first-child:not(.title):not(.author),
:scope:where(.cm-lp-paper-typst *) > div > div:first-child:empty + div[style*="text-align: left"] > div:first-child {
  font-size: clamp(1.65rem, 1.35rem + 1.4vw, 2.2rem);
  font-weight: 700;
  line-height: 1.12;
  letter-spacing: -.025em;
  color: var(--lp-ink);
}
:scope:where(.cm-lp-paper-typst *) > header.title-block { margin-bottom: 1rem; padding-bottom: .7rem; }
:scope:where(.cm-lp-paper-typst *) > header.title-block > p:first-child:not(.title):not(.author) { margin: 0 0 .45em; }
/* Mosaic nests slide headings in the second content div. */
:scope:where(.cm-lp-paper-typst *) > div > div:nth-child(2) > :is(h2, h3) { margin-block: .75em .35em; }
:scope:where(.cm-lp-paper-typst *) > p:has(> span[style*="font-variant-caps"]) {
  margin: .65rem 0 .3rem;
  padding-bottom: .2rem;
  border-bottom: 1px solid var(--lp-rule);
  font-family: var(--lp-sans);
  font-size: .95rem;
  line-height: 1.25;
}
:scope:where(.cm-lp-paper-typst *) > p:has(> span[style*="font-variant-caps"]) > span {
  color: var(--lp-muted);
  font-weight: 650;
  letter-spacing: .055em;
}
/* Mosaic's title slide has no semantic title classes in its HTML. */
:scope:where(.cm-lp-paper-typst *) > div > div:first-child:empty + div[style*="text-align: left"] > div:nth-child(2) {
  margin-top: .35rem;
  color: var(--lp-muted);
  font-family: var(--lp-sans);
  font-size: 1.05rem;
}
${headingGap}
:scope figure.ltx_figure > .ltx_inline-block { display: block; margin-bottom: 0.35em; text-align: center; }
:scope svg.ltx_picture.ltx_centering { display: block; margin-inline: auto; }
:scope .ltx_foreignobject_content { white-space: nowrap; line-height: 1.2; }
:scope .ltx_proof > .ltx_para:last-child::after { content: none; }
:scope :is(.ltx_equation, .ltx_eqn_table, .ltx_eqn_table_wrapper) { font-size: inherit; }
:is(ul, ol) { padding-left: 1.75em; }
ul { list-style: disc; }
ul ul { list-style: circle; }
ol { list-style: decimal; }
li > :is(ul, ol) { margin: 0.2em 0 0; }
a { text-decoration: underline; }
pre { white-space: pre; }
}`,
    sourceType,
    cellStyle,
  ].join("\n");
}
