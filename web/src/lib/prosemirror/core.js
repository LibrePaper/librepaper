import { rememberInlineOwnership, inlineOwnershipOf } from "./block-ownership.js";
import { textWrappers, sameTextWrapper } from "./wrappers.js";
import { inlineSize, recordOwnership } from "./ownership.js";
import { latexAuthorNoteOverrides } from "./latex-author-notes.js";
import { latexItemGuard } from "./latex-item-text.js";
import { markdownOrderedListAttributes } from "./markdown-lists.js";
import { figureNoteRange } from "./latex-figure.js";
import { typstFrontmatter } from "./typst-frontmatter.js";
import { parseTypstTableFigure } from "./typst-table-figure.js";
import { parseTypstCaptionFigure } from "./typst-figure.js";
import { parseTypstTheoremFigure } from "./typst-theorem-figure.js";
import { parseTypstGridCells, parseTypstStackHorizontal, parseTypstTitleBlock, parseTypstSubfiguresGrid } from "./typst-grid-structures.js";
import { parseTypstGeometry } from "./typst-geometry.js";
import { findLinkCandidates, literalLatexLinkLabel } from "./links.js";
import { fingerprint, joinBlocks, restoreParagraphStart } from "./native.js";
import { parseMarkdown, parseMarkdownInlineOwnership, serializeMarkdown } from "./markdown.js";
import { protect } from "./opaque.js";
import { balancedGroupEnd, coverTypstLinks, scanInlineCode, scanLatexLineBreaks, scanNestedMarkWrappers, scanUnknownInline, supportedLatexCommands, supportedTypstCommands } from "./inline-scanner.js";
import { projectComments, restoreComments } from "./comments.js";
import { styleMarkSpecs, scanStyleInline, typstTextWithAliases } from "./styles.js";
import { scanTypstScripts } from "./typst-script.js";
import { holdsTypstEscapes, isTypstEscape, repeatsTypstScript } from "./typst-script-escapes.js";
import { parseTypstRect, typstLiteralRect } from "./typst-rect.js";
import { blockquoteNodeSpec } from "./blockquote.js";
import { scanSymbols } from "./symbols.js";
import { escapedCharacter } from "./escaped-text.js";
import { parseLatexLongtable } from "./latex-longtable.js";
import { latexEnvironment, latexListParts, latexTheoremDeclarations, parseLatexContainer, parseLatexFrame, parseLatexList, parseTypstContainer, typstBlockQuoteArgs, typstContainerDeclarations } from "./advanced.js";
import { parseTable, serializeTable, tableNodeSpecs } from "./tables.js";
import { parseLatexTableFloat } from "./texfloat.js";
import { parseLatexThreeParttable } from "./latex-threeparttable.js";
import { renderQuartoCell, quartoCellNodeSpec } from "./cells.js";
import { latexBookLike, latexHeadingBoundary, latexHeadingCommandForLevel, parseLatexHeading, parseTypstHeading, parseTypstHeadingCall, serializeLatexHeading, serializeTypstHeading, typstHeadingOffsetSetting } from "./headings.js";
import { findMetadataTitle, replaceTypstField, replaceMetadataTitle, typstSetupEnd } from "./metadata-title.js";
import { findLatexMetadataFields, replaceLatexMetadataField, parseLatexMetadataCommand } from "./latex-metadata.js";
import { latexTokenDeclarations, latexSpecialCallAtoms, latexDelimitedDeclarations, latexDelimitedCallAtoms, latexCommandArgumentAtoms, latexCommandDeclarations, latexEnvironmentDeclarations } from "./latex-macros.js";
import { parseLatexDrawnFigure, parseLatexSubfigureCaptions } from "./latex-figure.js";
import { parseLatexFigureLayout } from "./latex-figure-layouts.js";
import { coverTypstBareUrls, scanTypstBareUrls, scanTypstCitations, scanTypstSemicolonWords, scanTypstMultilineMethodChains, scanTypstPlaceCalls } from "./typst-inline-objects.js";
import { cvEntryRange, parseLatexBodyClassField, parseLatexClassParagraph, parseLatexCvEntry, parseLatexCvItem, parseLatexCvItemWithComment, parseLatexCvListItem, parseLatexFrontmatter, parseLatexLetter, scanLatexRuninHeading, scanLatexSidenotes } from "./latex-classes.js";
import { parseTypstLiteralContext, parseTypstContentCall, parseTypstScope, scanContentCall, scanTypstInlineObjects, typstFunctionDeclarations } from "./typst-content-calls.js";
import { joinTypstListFigures, looksLikeTypstList, parseTypstList, serializeTypstList } from "./typst-lists.js";
import { parseLatexBeamerOrAlgorithm } from "./latex-beamer.js";
import { parseLatexInlineTitleContainer } from "./latex-theorem.js";
import { parseLatexLayout } from "./latex-layout.js";
import { latexTcbTheoremDeclarations, parseLatexTcbTheorem, parseLatexTcolorbox } from "./latex-tcolorbox.js";
import { latexDocumentEnd } from "./latex-document-end.js";
import { controlWordGap } from "./latex-control-word.js";
// Small lossless projection for the ProseMirror prototype. The native file is
// authoritative. Unknown constructs remain atomic raw blocks.
/** @type {Record<string, import("prosemirror-model").NodeSpec>} */
export const nodeSpecs = {
  doc: { content: "block*", attrs: { prefix: { default: "" }, suffix: { default: "" }, source: { default: null }, original: { default: null }, format: { default: "" }, latexBookLike: { default: null } } },
  paragraph: { group: "block", content: "inline*", whitespace: "pre", attrs: { raw: { default: null }, original: { default: null }, format: { default: null }, leading: { default: "" }, trailing: { default: "" }, listMarker: { default: "" }, listLevel: { default: null }, listKind: { default: "" }, layoutLabel: { default: "" } }, parseDOM: [{ tag: "p" }], toDOM: node => node.attrs.listKind?.startsWith("description-") ? ["p", { class: `pm-${node.attrs.listKind}`, "data-list-marker": node.attrs.listMarker || "" }, 0] : node.attrs.listKind ? ["p", { class: `pm-typst-list-item pm-typst-${node.attrs.listKind}`, "data-list-marker": node.attrs.listMarker, style: node.attrs.listLevel ? `margin-inline-start:${node.attrs.listLevel}em` : "" }, 0] : node.attrs.layoutLabel ? ["p", { "data-layout-label": node.attrs.layoutLabel }, 0] : ["p", 0] },
  metadata_title: { group: "block", content: "inline*", whitespace: "pre", defining: true, attrs: { format: { default: null }, originalValue: { default: "" } }, toDOM: () => ["h1", { class: "pm-document-title" }, 0] },
  metadata_field: { group: "block", content: "inline*", whitespace: "pre", defining: true, attrs: { format: { default: null }, originalValue: { default: "" }, fieldIndex: { default: 0 }, kind: { default: "author" } }, toDOM: node => ["p", { class: "pm-document-" + node.attrs.kind }, 0] },
  heading: { group: "block", content: "inline*", whitespace: "pre", defining: true, attrs: { level: { default: 1 }, levelOffset: { default: 0 }, levelMode: { default: "" }, command: { default: "" }, optional: { default: "" }, shortTitle: { default: "" }, label: { default: "" }, bookLike: { default: null }, raw: { default: null }, original: { default: null }, format: { default: null }, leading: { default: "" }, trailing: { default: "" } }, parseDOM: Array.from({ length: 6 }, (_, i) => ({ tag: `h${i + 1}`, attrs: { level: i + 1 } })), toDOM: node => [`h${Math.max(1, Math.min(6, node.attrs.level))}`, 0] },
  container: { group: "block", content: "block*", defining: true, attrs: { title: { default: "" }, args: { default: "" }, label: { default: "" }, labelPrefix: { default: "" }, layoutNcol: { default: null }, layoutNrow: { default: null }, layoutArray: { default: null }, bodyStart: { default: null }, bodyEnd: { default: null }, listRanges: { default: null }, figureRanges: { default: null }, sourceRanges: { default: null }, recipientFrom: { default: null }, recipientTo: { default: null }, bodyOriginal: { default: "" }, frameTitle: { default: false }, titleFrom: { default: null }, titleTo: { default: null }, titleMode: { default: "" }, environment: { default: "" }, raw: { default: null }, original: { default: null }, format: { default: null }, leading: { default: "" }, trailing: { default: "" }, tail: { default: "" } }, parseDOM: [{ tag: "section[data-env]", getAttrs: el => ({ environment: el.dataset.env }) }], toDOM: node => ["section", { "data-env": node.attrs.environment, class: `pm-container pm-${node.attrs.environment}` }, ...(node.attrs.environment?.startsWith("typst-list-") ? [] : [["header", { class: "pm-container-title" }, node.attrs.title || node.attrs.environment]]), ["div", { class: "pm-container-content" }, 0]] },
  ordered_list: { group: "block", content: "list_item+", attrs: { raw: { default: null }, original: { default: null }, format: { default: null }, listOptions: { default: null }, displayStart: { default: null }, compact: { default: false } }, parseDOM: [{ tag: "ol" }], toDOM: node => {
    const options = (node.attrs.listOptions || "").split(",").map(value => value.trim());
    const alpha = options.length === 1 && /^label\s*=\s*\(\\alph\*\)$/.test(options[0]);
    const markers = Array.from({ length: node.childCount }, (_, index) => node.child(index).attrs.raw || "");
    const attrs = ["markdown", "quarto"].includes(node.attrs.format) ? markdownOrderedListAttributes(markers) : {};
    if (alpha) attrs.class = "pm-latex-enum-alpha";
    if (["latex", "typst"].includes(node.attrs.format) && Number.isSafeInteger(node.attrs.displayStart) && node.attrs.displayStart > 1) attrs.start = node.attrs.displayStart;
    if (node.attrs.format === "latex" && node.attrs.compact) attrs.class = [attrs.class, "pm-latex-list-nosep"].filter(Boolean).join(" ");
    return ["ol", attrs, 0];
  } },
  bullet_list: { group: "block", content: "list_item+", attrs: { raw: { default: null }, original: { default: null }, format: { default: null }, listOptions: { default: null }, displayStart: { default: null }, compact: { default: false } }, parseDOM: [{ tag: "ul" }], toDOM: node => ["ul", node.attrs.format === "latex" && node.attrs.compact ? { class: "pm-latex-list-nosep" } : {}, 0] },
  list_item: { content: "paragraph block*", defining: true, attrs: { raw: { default: null }, marker: { default: "" }, hasLabel: { default: null }, trailing: { default: "" }, blockSeparator: { default: "" }, format: { default: null } }, parseDOM: [{ tag: "li" }], toDOM: node => ["li", node.attrs.hasLabel ? { class: "pm-latex-item-label" } : {}, 0] },
  ...tableNodeSpecs,
  blockquote: blockquoteNodeSpec,
  figure: { group: "block", content: "paragraph+", atom: false, isolating: true, attrs: { src: { default: "" }, images: { default: null }, columnWidths: { default: null }, imageWidths: { default: null }, captionRanges: { default: null }, figureLayout: { default: "" }, wrapSide: { default: "" }, wrapWidth: { default: "" }, raw: { default: null }, original: { default: null }, format: { default: null }, leading: { default: "" }, trailing: { default: "" }, label: { default: "" }, labelInsideCaption: { default: false }, labelSource: { default: "" }, options: { default: "" }, graphicsOptions: { default: "" }, environment: { default: "figure" }, }, parseDOM: [{ tag: "figure" }], toDOM: node => node.attrs.figureLayout ? ["figure", { class: `pm-figure pm-figure-${node.attrs.figureLayout}` }, ...(node.attrs.images || []).map(src => ["img", { src, alt: "" }]), ["figcaption", 0]] : ["figure", ["img", { src: node.attrs.src, alt: "" }], ["figcaption", 0]] },
  math_inline: { group: "inline", inline: true, atom: true, attrs: { value: { default: "" }, originalValue: { default: null }, raw: { default: null }, format: { default: null } }, toDOM: node => ["span", { class: "pm-math-inline", "data-math": node.attrs.value }, node.attrs.value] },
  math_display: { group: "block", atom: true, attrs: { value: { default: "" }, originalValue: { default: null }, environment: { default: "" }, label: { default: "" }, raw: { default: null }, format: { default: null }, inlineJoinBefore: { default: null }, inlineJoinAfter: { default: null } }, toDOM: node => ["div", { class: "pm-math-display", "data-math": node.attrs.value }, node.attrs.value] },
  literal: { group: "inline", inline: true, atom: true, attrs: { value: { default: "" }, raw: { default: "" }, format: { default: null } }, toDOM: node =>
    /^\[\^[^\]\r\n]+\]$/.test(node.attrs.raw || "")
      ? ["sup", { class: "pm-literal pm-footnote-reference" }, node.attrs.value]
      : ["span", { class: "pm-literal" }, node.attrs.value] },
  citation: { group: "inline", inline: true, atom: true, attrs: { value: { default: "" }, originalValue: { default: null }, locator: { default: "" }, narrative: { default: null }, raw: { default: null }, format: { default: null } }, toDOM: node => ["span", { class: "pm-citation", "data-cite": node.attrs.value }, node.attrs.format === "typst" ? `@${node.attrs.value}${node.attrs.locator ? `[${node.attrs.locator}]` : ""}` : node.attrs.narrative ? `@${node.attrs.value}` : `[@${node.attrs.value}]`] },
  raw_inline: { group: "inline", inline: true, atom: true, attrs: { value: { default: "" }, format: { default: null } }, toDOM: node => {
    const span = scanInlineCode(node.attrs.value, node.attrs.format).find(item => item.from === 0 && item.to === node.attrs.value.length);
    return ["span", { class: `pm-raw-inline${span?.code ? " pm-inline-code" : ""}` }, span?.visible ?? node.attrs.value];
  } },
  hard_break: { group: "inline", inline: true, atom: true, marks: "_", attrs: { raw: { default: "\\\n" }, format: { default: "typst" } }, toDOM: node =>
    node.attrs.format === "typst" && /^(?:\r\n|\r|\n)[ \t]*-[ \t]+$/.test(node.attrs.raw || "")
      ? ["span", { class: "pm-typst-table-list-break", "aria-hidden": "true" }, ["br"], "• "]
      : ["br"] },
  raw_block: { group: "block", content: "paragraph?", atom: true, attrs: { value: { default: "" }, format: { default: null } }, toDOM: node => ["div", { class: "pm-raw-block" }, ["pre", { class: "pm-raw-source" }, node.attrs.value], ["div", { class: "pm-raw-caption" }, 0]] },
  quarto_cell: quartoCellNodeSpec,
  text: { group: "inline" },
};

/** @type {Record<string, import("prosemirror-model").MarkSpec>} */
export const markSpecs = {
  strong: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, parseDOM: [{ tag: "strong" }, { tag: "b" }, { tag: "span.pm-strong" }], toDOM: () => ["strong", 0] },
  em: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, parseDOM: [{ tag: "em" }, { tag: "i" }, { tag: "span.pm-em" }], toDOM: () => ["em", 0] },
  em_nested: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: () => ["em", 0] },
  link: { attrs: { emptyPolicy: { default: null }, destination: { default: "" }, title: { default: "" }, sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: mark => ["span", { class: "pm-link", "data-destination": mark.attrs.destination, title: mark.attrs.title || undefined }, 0] },
  kbd: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: () => ["kbd", 0] },
  code: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: () => ["code", 0] },
  citation_locator: { attrs: { sourceOpen: { default: "[" }, sourceClose: { default: "]" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: () => ["span", { class: "pm-citation-locator" }, 0] },
  ...styleMarkSpecs,
  latex_cv_label: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["strong", { class: "pm-latex-cv-label" }, 0] },
  latex_cv_body: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null } }, toDOM: () => ["span", { class: "pm-latex-cv-body" }, 0] },
  latex_runin_heading: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: () => ["strong", { class: "pm-latex-runin-heading" }, 0] },
  latex_sidenote: { attrs: { sourceOpen: { default: "" }, sourceClose: { default: "" }, sourceId: { default: null }, sourceOrder: { default: null } }, toDOM: () => ["span", { class: "pm-latex-sidenote" }, 0] },
};

const textNode = text => text ? ({ type: "text", text }) : null;
const node = (type, attrs = {}, content) => ({ type, ...(Object.keys(attrs).length ? { attrs } : {}), ...(content ? { content } : {}) });
function latexOtherLanguageDeclarations(source) {
  if (!source.includes("\\setotherlanguage")) return new Set();
  const visible = source.split(/(?<=\n)/).map(line => {
    for (let at = 0; at < line.length; at++) {
      if (line[at] !== "%") continue;
      let slashes = 0;
      for (let before = at - 1; before >= 0 && line[before] === "\\"; before--) slashes++;
      if (slashes % 2 === 0) return line.slice(0, at);
    }
    return line;
  }).join("");
  return new Set(Array.from(visible.matchAll(/\\setotherlanguage\s*\{\s*([A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*)\s*\}/g), match => match[1]));
}

function scanPrintBibliography(source) {
  const matches = [];
  for (const match of source.matchAll(/\\printbibliography(?![A-Za-z@])/g)) {
    let slashes = 0;
    for (let at = match.index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    if (slashes % 2) continue;
    let end = match.index + match[0].length, option = end;
    while (/[ \t]/.test(source[option] || "")) option++;
    if (source[option] === "[") {
      const optionEnd = balancedGroupEnd(source, option, "[", "]");
      if (optionEnd == null || /[\r\n]/.test(source.slice(option, optionEnd))) continue;
      end = optionEnd;
    } else if (source.startsWith("{}", end)) end += 2;
    matches.push({ from: match.index, to: end, rawInline: true, value: source.slice(match.index, end) });
  }
  return matches;
}
// A named unknown call such as #title(): not a script (#{...}, #if) nor a bare #(expression).
const isNamedCallAtom = item => item.type === "raw_inline" && /^#(?!if\b)[A-Za-z_][\w-]*/.test(item.attrs?.value || "");
function plainInline(content = []) { return content.map(item => item.type === "text" ? item.text : item.attrs?.value || "").join(""); }
function titleNotDuplicated(blocks, title) {
  const first = blocks[0];
  return !(first?.type === "heading" && first.attrs?.level === 1 && plainInline(first.content).trim() === title.trim());
}
function withOriginal(n, raw, fmt) {
  n.attrs ||= {};
  n.attrs.raw = raw;
  n.attrs.format = fmt;
  if (n.type === "container" && (n.attrs.environment === "frame" || n.attrs.frameTitle)) {
    const bodyStartIndex = n.attrs.frameTitle ? 1 : 0;
    n.attrs.bodyOriginal = fingerprint({ type: "doc", content: (n.content || []).slice(bodyStartIndex) });
  }
  const leading = raw.match(/^\s*/)?.[0] || "";
  const trailing = raw.match(/\s*$/)?.[0] || "";
  if (["paragraph", "heading", "container", "figure"].includes(n.type)) {
    n.attrs.leading = n.type === "paragraph" ? n.attrs.leading ?? leading : leading;
    n.attrs.trailing = n.type === "paragraph" ? n.attrs.trailing ?? trailing : trailing;
  }
  n.attrs.original = fingerprint(n);
  return n;
}
function parseInline(s, fmt, context = {}, markState = null, ownership = null) {
  if (!ownership && context.inlineOwnership) ownership = [];
  markState ||= { sequence: 0 };
  const out = [];
  const re = fmt === "latex"
    ? /\\textbf\{([^{}]*)\}|\\emph\{([^{}]*)\}|\\textit\{([^{}]*)\}|\\(citep|citet|citeauthor|citeyear|citealt|citealp|parencite|textcite|autocite|smartcite|cite|cref|Cref|vref|Vref|eqref|ref|pageref|autoref)\*?(?:\[[^\]]*\]){0,2}\s*\{([^{}]*)\}|\\\(([^\n]*?)\\\)|\{\\(bf|it|em|bfseries|itshape)\s+([^{}]*)\}(?:\\\/)?/g
    : /#strong\[([^\]]*)\]|#emph\[([^\]]*)\]|#(cite|ref)\(([^()]*)\)|\*([^*\n]+)\*|_([^_\n]+)_|\$([^$\n]+)\$(?:[ \t]*(?:\r?\n[ \t]*)?<[^<>\r\n]+>)?/g;
  const typstCustomContainers = new Set(["assumption", "theorem", "proof", "lemma", "proposition", "corollary", "definition", "example", "remark"]);
  const known = fmt === "latex" ? supportedLatexCommands : new Set([...supportedTypstCommands].filter(name => !typstCustomContainers.has(name) || context.typstContainers?.has(name)));
  // What can hold code, math or a comment is read with the bare links covered, then taken from the source.
  const plain = fmt === "typst" ? coverTypstBareUrls(s) : s;
  const runinHeading = fmt === "latex" ? scanLatexRuninHeading(s) : null;
  const declarationGroups = [];
  if (fmt === "latex") {
    for (const match of s.matchAll(/\\begingroup((?:(?:\\(?:bfseries|itshape)\b)[ \t]*)+)([^{}]*?)\\endgroup|\{\\raggedright[ \t]+([^{}]*?)\\par\}/g)) {
      const prefix = match[3] != null ? /^\{\\raggedright[ \t]+/.exec(match[0])[0] : "\\begingroup" + match[1];
      // One separator terminates the final declaration. Any further spaces
      // are editable prose, including a space left after deleting its first word.
      const opening = prefix.replace(/[ \t]+$/, spaces => spaces[0]);
      const contentFrom = match.index + opening.length;
      const closing = match[3] != null ? "\\par}" : "\\endgroup";
      const body = s.slice(contentFrom, match.index + match[0].length - closing.length);
      if (/\\|[{}]/.test(body)) continue;
      declarationGroups.push({ from: match.index, to: match.index + match[0].length, declarationGroup: true,
        contentFrom, contentTo: contentFrom + body.length,
        open: s.slice(match.index, contentFrom), close: s.slice(contentFrom + body.length, match.index + match[0].length),
        bold: /\\bfseries\b/.test(match[1] || ""), italic: /\\itshape\b/.test(match[1] || "") });
    }
  }
  const candidates = [
    ...declarationGroups,
    ...(fmt === "latex" ? latexDelimitedCallAtoms(s, context.latexDelimited).map(atom => ({ ...atom, raw: true })) : []),
    ...(fmt === "latex" && context.latexAuthorNoteLiteral ? Array.from(s.matchAll(/\\(textbackslash|textasciitilde|textasciicircum)\{\}/g), match => ({
      from: match.index, to: match.index + match[0].length, literal: match[0],
      value: ({ textbackslash: "\\", textasciitilde: "~", textasciicircum: "^" })[match[1]],
    })) : []),
    ...(fmt === "latex" ? Array.from(s.matchAll(/\\([%$&_#{}])/g), match => ({ from: match.index, to: match.index + match[0].length, literal: match[0], value: match[1] })) : []),
    ...(fmt === "latex" ? Array.from(s.matchAll(/\\begin\{math\}([\s\S]*?)\\end\{math\}/g), match => ({ from: match.index, to: match.index + match[0].length, latexMath: true, value: match[1], raw: match[0] })) : []),
    ...(fmt === "latex" ? scanLatexInlineMath(s) : []),
    ...(fmt === "latex" ? scanLatexLineBreaks(s) : []),
    ...(fmt === "latex" ? [...scanLatexSidenotes(s), ...(runinHeading ? [runinHeading] : [])] : []),
    ...(fmt === "latex" ? latexSpecialCallAtoms(s, context.latexTokens).map(atom => ({ ...atom, raw: true })) : []),
    ...(fmt === "latex" ? latexCommandArgumentAtoms(s, context.latexMacros).map(atom => ({ ...atom, raw: true })) : []),
    ...(fmt === "latex" ? scanPrintBibliography(s) : []),
    ...scanInlineCode(s, fmt).map(span => ({ ...span, rawInline: true })),
    ...(fmt === "typst" ? scanTypstScripts(plain).map(script => ({ ...script, value: s.slice(script.from, script.to), script: true })) : []),
    ...(fmt === "typst" ? scanTypstBareUrls(s).map(url => ({ ...url, typstBareUrl: true })) : []),
    ...(fmt === "typst" ? scanTypstCitations(s).map(citation => ({ ...citation, typstCitation: true })) : []),
    ...(fmt === "typst" ? scanTypstSemicolonWords(s) : []),
    ...(fmt === "typst" ? scanTypstMultilineMethodChains(s) : []),
    ...(fmt === "typst" ? scanTypstPlaceCalls(s) : []),
    ...(fmt === "typst" ? scanTypstInlineObjects(s) : []),
    ...(fmt === "typst" ? Array.from(s.matchAll(/(?<!\\)\\[ \t]*(?:\r?\n|$)/g), match => ({ from: match.index, to: match.index + match[0].length, hardBreak: true, value: match[0] })) : []),
    ...scanNestedMarkWrappers(s, fmt),
    ...scanSymbols(s, fmt).map(symbol => symbol.value == null
      ? ({ from: symbol.from, to: symbol.to, raw: true, value: symbol.raw })
      : ({ from: symbol.from, to: symbol.to, symbol: true, rawSymbol: symbol.raw, value: symbol.value })),
    ...Array.from((fmt === "typst" ? coverTypstLinks(s) : s).matchAll(re), match => ({ from: match.index, to: match.index + match[0].length,
      match: fmt !== "typst" || !match[0].includes("x") ? match : match.map(part => part && s.substr(match.index + match[0].indexOf(part), part.length)) })),
    ...findLinkCandidates(s, fmt),
    ...scanStyleInline(s, fmt, context),
    ...scanUnknownInline(plain, fmt, known).map(raw => ({ ...raw, value: s.slice(raw.from, raw.to), raw: true })),
  ].sort((a, b) => a.from - b.from);
  let visual = 0;
  const ownText = ownership && ((from, to) => {
    if (from === to) return;
    ownership.push({ kind: "text", sourceFrom: from, sourceTo: to, visualFrom: visual, visualTo: visual + to - from });
    visual += to - from;
  });
  let at = 0;
  const emitCandidate = candidate => {
    if ("declarationGroup" in candidate) {
      const inner = parseInline(s.slice(candidate.contentFrom, candidate.contentTo), fmt, context);
      if (!inner.length) out.push(node("raw_inline", { value: s.slice(candidate.from, candidate.to), format: fmt }));
      else for (const item of inner) {
        const marks = [{ type: "latex_declaration_group", attrs: { sourceOpen: candidate.open, sourceClose: candidate.close,
          sourceId: `pm-native-${markState.sequence}`, variant: candidate.bold && candidate.italic ? "bold-italic" : candidate.bold ? "bold" : candidate.italic ? "italic" : "raggedright" } }];
        out.push({ ...item, marks: [...marks, ...(item.marks || [])] });
      }
      markState.sequence++;
      return;
    }
    if ("latexMath" in candidate) {
      out.push(node("math_inline", { value: candidate.value, originalValue: candidate.value, raw: candidate.raw, format: fmt }));
      return;
    }
    if ("script" in candidate) {
      out.push(node("raw_inline", { value: candidate.value, format: fmt }));
      return;
    }
    if ("typstBareUrl" in candidate) {
      out.push(node("raw_inline", { value: candidate.value, format: fmt }));
      return;
    }
    if ("typstCitation" in candidate) {
      out.push(node("citation", {
        value: candidate.key, originalValue: candidate.key,
        locator: candidate.locator, raw: candidate.value, format: fmt,
      }));
      return;
    }
    if ("inlineObjectAtom" in candidate) {
      out.push(node("raw_inline", { value: candidate.value, format: fmt }));
      return;
    }
    if ("inlineObjectWrapper" in candidate) {
      const inner = parseInline(s.slice(candidate.bodyFrom, candidate.bodyTo), fmt, context, markState);
      const safeInner = inner.length > 0 && inner.every(item => item.type === "text" &&
        (item.marks || []).every(mark => ["strong", "em"].includes(mark.type)));
      if (!safeInner) out.push(node("raw_inline", { value: s.slice(candidate.from, candidate.to), format: fmt }));
      else {
        const markType = candidate.name === "link" ? "link" : candidate.name === "box" ? "box" : "typst_rotate";
        const outer = { type: markType, attrs: {
          sourceOpen: candidate.sourceOpen, sourceClose: candidate.sourceClose,
          sourceId: `pm-native-${++markState.sequence}`, sourceOrder: 0,
          ...(candidate.name === "link" ? { destination: candidate.destination } : { args: candidate.args }),
        } };
        for (const item of inner) {
          const marks = (item.marks || []).map(mark => ({
            ...mark,
            attrs: { ...mark.attrs, sourceOrder: (mark.attrs?.sourceOrder ?? 0) + 1 },
          }));
          marks.push(outer);
          marks.sort((a, b) => (a.attrs?.sourceOrder ?? 0) - (b.attrs?.sourceOrder ?? 0));
          out.push({ ...item, marks });
        }
      }
      return;
    }
    if ("hardBreak" in candidate) {
      out.push(node("hard_break", { raw: candidate.value, format: fmt }));
      return;
    }
    if ("literal" in candidate) {
      out.push(node("literal", { value: candidate.value, raw: candidate.literal, format: fmt }));
      return;
    }
    if ("rawInline" in candidate) {
      out.push(node("raw_inline", { value: candidate.value, format: fmt }));
      return;
    }
    if ("symbol" in candidate) {
      out.push(node("literal", { value: candidate.value, raw: candidate.rawSymbol, format: fmt }));
      return;
    }
    if ("raw" in candidate) {
      out.push(node("raw_inline", { value: candidate.value, format: fmt }));
      return;
    }
    if ("destination" in candidate) {
      const { destination, title, sourceOpen, sourceClose } = candidate;
      if (candidate.editable) out.push({ type: "text", text: candidate.text, marks: [{ type: "link", attrs: { destination, title, sourceOpen, sourceClose, ...(candidate.emptyPolicy ? { emptyPolicy: candidate.emptyPolicy } : {}) } }] });
      else if (fmt === "latex" && /^\\href(?![A-Za-z@])/.test(candidate.value)) {
        const inner = literalLatexLinkLabel(candidate.text) ? parseInline(candidate.text, fmt, context, markState) : [];
        const safe = inner.length && inner.every(item =>
          (item.type === "text" || escapedCharacter(item, fmt) != null) &&
          (item.marks || []).every(mark => ["strong", "em", "em_nested"].includes(mark.type)));
        if (!safe) out.push(node("raw_inline", { value: candidate.value, format: fmt }));
        else {
          const outer = { type: "link", attrs: { destination, title, sourceOpen, sourceClose,
            sourceId: `pm-native-${++markState.sequence}`, sourceOrder: 0 } };
          for (const item of inner) out.push({ ...item, marks: [outer, ...(item.marks || []).map((mark, index) => ({
            ...mark, attrs: { ...mark.attrs, sourceOrder: (mark.attrs?.sourceOrder ?? index) + 1 },
          }))] });
        }
      } else out.push(node("raw_inline", { value: candidate.value, format: fmt }));
      return;
    }
    if ("markType" in candidate) {
      const childOwnership = ownership ? [] : null;
      const inner = parseInline(s.slice(candidate.contentFrom, candidate.contentTo), fmt, context, markState, childOwnership);
      // LaTeX line breaks stay editable inside wrappers; Typst keeps the old text-only rule.
      // Escapes do too, as typed ones are text in the live document.
      const innerOk = item => item.type === "text" || (fmt === "latex" && item.type === "hard_break") || escapedCharacter(item, fmt) != null;
      // Typst bold and italic also stay editable around a script: `*0.52#super[\*]*`.
      const innerMarks = ["strong", "em", ...(fmt === "latex" ? ["normal"] : ["strong", "em"].includes(candidate.markType) ? ["superscript", "subscript"] : [])];
      // Two identical scripts side by side have no identity of their own and would merge on save.
      const repeats = (item, previous) => item.type === "text" && previous?.type === "text" && item.marks && JSON.stringify(item.marks) === JSON.stringify(previous.marks);
      if (!inner.length || inner.some((item, index) => !innerOk(item) || fmt === "typst" && repeats(item, inner[index - 1]) ||
        (item.marks || []).some(mark => mark.type === candidate.markType || !innerMarks.includes(mark.type)))) {
        out.push(node("raw_inline", { value: s.slice(candidate.from, candidate.to), format: fmt }));
      } else {
        const sourceId = `pm-native-${++markState.sequence}`;
        const outer = { type: candidate.markType, attrs: {
          sourceOpen: candidate.open, sourceClose: candidate.close,
          sourceId, sourceOrder: 0,
        } };
        for (const item of inner) {
          const marks = (item.marks || []).map(mark => ({
            ...mark,
            attrs: { ...mark.attrs, sourceOrder: (mark.attrs?.sourceOrder ?? 0) + 1 },
          }));
          marks.push(outer);
          marks.sort((a, b) => (a.attrs?.sourceOrder ?? 0) - (b.attrs?.sourceOrder ?? 0));
          out.push(item.type === "text" ? { type: "text", text: item.text, marks } : { ...item, marks });
        }
        if (ownership) return { bodyFrom: candidate.contentFrom, bodyTo: candidate.contentTo, children: childOwnership };
      }
      return;
    }
    if ("type" in candidate) {
      const value = s.slice(candidate.contentFrom, candidate.contentTo);
      const noteContext = "authorNote" in candidate && candidate.authorNote
        ? { ...context, latexAuthorNoteLiteral: true } : context;
      const inner = parseInline(value, fmt, noteContext);
      // Splitting a wrapper over several runs would repeat its arguments on save.
      // A box is editable only as one literal text run; its call stays one atom otherwise.
      // Plain runs and named unknown calls may share one style wrapper; the serializer keeps them in one.
      const noteEscape = item => "authorNote" in candidate && candidate.authorNote && escapedCharacter(item, fmt) != null;
      const escapes = fmt === "typst" && holdsTypstEscapes(candidate.type, inner);
      const repeated = fmt === "typst" && candidate.from === at && repeatsTypstScript(out, candidate, escapes);
      const sharedRuns = candidate.type === "latex_box"
        ? inner.length > 0 && inner.every(item => !("marks" in item) && ["text", "literal"].includes(item.type))
        : candidate.type !== "box" && inner.length > 1 && inner.every(item => !("marks" in item) && (item.type === "text" || isNamedCallAtom(item) || noteEscape(item) || escapes && isTypstEscape(item)));
      if (repeated || !sharedRuns && (inner.length !== 1 || (!["text", "raw_inline"].includes(inner[0].type) && !noteEscape(inner[0])) || "marks" in inner[0]
        || (candidate.type === "box" && (!("literalBox" in candidate) || !candidate.literalBox || inner[0].type !== "text")))) {
        out.push(node("raw_inline", { value: s.slice(candidate.from, candidate.to), format: fmt }));
      } else {
        // Adjacent identical boxes would merge on save unless each keeps its own identity.
        const attrs = {
          sourceOpen: candidate.open, sourceClose: candidate.close,
          ...("args" in candidate ? { args: candidate.args } : {}),
          ...("color" in candidate ? { color: candidate.color } : {}),
          ...("variant" in candidate ? { variant: candidate.variant } : {}),
          ...(candidate.emptyPolicy ? { emptyPolicy: candidate.emptyPolicy } : {}),
          ...(["box", "latex_box", "underline", "strike", "normal", "text_style", "enquote", "typst_quote", "overline", "typst_upper", "typst_lower", "typst_strong_delta", "beamer_overlay"].includes(candidate.type) ? { sourceId: `pm-native-${++markState.sequence}` } : {}),
          ...(typeof candidate === "object" && "delta" in candidate && candidate.delta != null ? { delta: candidate.delta } : {}),
        };
        for (const item of sharedRuns ? inner : [inner[0]]) out.push({ ...item, marks: [{ type: candidate.type, attrs }] });
      }
      return;
    }
    const m = candidate.match;
    if (fmt === "latex" && m[4] || fmt === "typst" && m[3]) {
      let value = (fmt === "latex" ? m[5] : m[4]).trim();
      if (fmt === "typst" && m[3] === "cite") value = /^<([^<>]+)>/.exec(value)?.[1] || value;
      out.push(node("citation", { value, originalValue: value, raw: m[0], format: fmt }));
    }
    else if (fmt === "latex" && m[6] || fmt === "typst" && m[7]) {
      const value = fmt === "latex" ? m[6] : m[7];
      out.push(node("math_inline", { value, originalValue: value, raw: m[0], format: fmt }));
    }
    else {
      const value = (fmt === "latex" ? [m[1], m[2], m[3], m[8]] : [m[1], m[2], m[5], m[6]]).find(x => x !== undefined) ?? "";
      const legacy = fmt === "latex" ? m[7] : undefined;
      const strong = fmt === "latex" ? Boolean(m[1] || legacy === "bf" || legacy === "bfseries") : Boolean(m[1] || m[5]);
      const open = fmt === "latex" ? (legacy ? m[0].slice(0, -value.length - (m[0].endsWith("\\/") ? 3 : 1)) : m[1] !== undefined ? "\\textbf{" : m[2] !== undefined ? "\\emph{" : "\\textit{") : (m[1] !== undefined ? "#strong[" : m[2] !== undefined ? "#emph[" : m[5] !== undefined ? "*" : "_");
      const close = legacy ? (m[0].endsWith("\\/") ? "}\\/" : "}") : open.endsWith("{") ? "}" : open === "*" || open === "_" ? open : "]";
      if (value) out.push({ type: "text", text: value, marks: [{ type: strong ? "strong" : "em", attrs: { sourceOpen: open, sourceClose: close } }] });
      if (ownership) return { bodyFrom: candidate.from + open.length, bodyTo: candidate.to - close.length,
        children: value ? [{ kind: "text", sourceFrom: 0, sourceTo: value.length, visualFrom: 0, visualTo: value.length }] : [] };
    }
  };
  for (const candidate of candidates) {
    if (candidate.from < at) continue;
    if (candidate.from > at) { out.push(textNode(s.slice(at, candidate.from))); if (ownership) ownText(at, candidate.from); }
    const ownershipStart = out.length;
    const proof = emitCandidate(candidate);
    if (ownership) {
      const size = inlineSize(out, ownershipStart);
      recordOwnership(ownership, { sourceFrom: candidate.from, sourceTo: candidate.to,
        visualFrom: visual, visualTo: visual + size,
        kind: out.length === ownershipStart + 1 && out[ownershipStart].type !== "text" ? "atom" : "opaque", ...proof });
      visual += size;
    }
    at = candidate.to;
  }
  if (at < s.length) { out.push(textNode(s.slice(at))); if (ownership) ownText(at, s.length); }
  const content = out.filter(Boolean);
  if (context.inlineOwnership) rememberInlineOwnership(context.inlineOwnership, content, s.length, ownership);
  return content;
}

/** Experimental parser-owned relative spans; production routing is unchanged. */
export function parseInlineOwnership(source, format, context = {}) {
  if (format === "markdown" || format === "quarto") return parseMarkdownInlineOwnership(source, format, context);
  if (!["latex", "typst"].includes(format)) throw new TypeError("Inline ownership slice supports LaTeX and Typst");
  const runs = [];
  const content = parseInline(source, format, context, null, runs);
  return { content, runs, sourceLength: source.length, visualLength: inlineSize(content) };
}

function bracedCaption(source, pattern, opener) {
  const match = pattern.exec(source);
  if (!match) return null;
  const open = match.index + match[0].lastIndexOf(opener);
  const end = balancedGroupEnd(source, open, opener, opener === "{" ? "}" : "]");
  return end == null ? null : { value: source.slice(open + 1, end - 1), open, end };
}

function replaceBracedCaption(source, pattern, opener, value) {
  const match = bracedCaption(source, pattern, opener);
  if (!match) return source;
  return source.slice(0, match.open + 1) + value + source.slice(match.end - 1);
}


export const typstRectFigure = /^\s*#figure\(\s*(rect\(\s*width:\s*\d+(?:\.\d+)?(?:pt|mm|cm|in|em)\s*\))\s*,\s*caption:\s*\[/;

function block(s, fmt, context = { theorems: new Map(), typstContainers: new Map() }) {
  const trim = s.trim();
  if (!trim) return null;
  const rawAttrs = { raw: s, format: fmt };
  let m;
  if (fmt === "latex") {
    const bibliography = scanPrintBibliography(trim);
    if (bibliography.length === 1 && bibliography[0].from === 0 && bibliography[0].to === trim.length) {
      return node("raw_block", { value: s, format: fmt });
    }
    const parseBlocks = value => paragraphs(value, fmt, context);
    const parseList = value => parseLatexList(value, { parseInline: inline => parseInline(inline, fmt, context), parseBlocks, parseList, listState: context });
    const list = parseList(s);
    if (list) return withOriginal(list, s, fmt);
    const specialized = parseLatexBeamerOrAlgorithm(s, inline => parseInline(inline, fmt, context));
    if (specialized) return withOriginal(specialized, s, fmt);
    const frame = parseLatexFrame(s, parseBlocks, inline => parseInline(inline, fmt, context));
    if (frame) return withOriginal(frame, s, fmt);
    const letter = parseLatexLetter(s, parseBlocks, inline => parseInline(inline, fmt, context));
    if (letter) return withOriginal(letter, s, fmt);
    const frontmatter = parseLatexFrontmatter(s, parseBlocks, inline => parseInline(inline, fmt, context));
    if (frontmatter) return frontmatter.type === "raw_block" ? frontmatter : withOriginal(frontmatter, s, fmt);
    const tableFloat = parseLatexTableFloat(s, value => parseInline(value, fmt, context));
    if (tableFloat) return withOriginal(tableFloat, s, fmt);
    const longtable = parseLatexLongtable(s, { parseTable, parseInline: value => parseInline(value, fmt, context) });
    if (longtable) return withOriginal(longtable, s, fmt);
    const threeParttable = parseLatexThreeParttable(s, value => parseInline(value, fmt, context));
    if (threeParttable) return withOriginal(threeParttable, s, fmt);
    const tcbTheorem = parseLatexTcbTheorem(s, context.theorems, parseBlocks, value => parseInline(value, fmt, context));
    if (tcbTheorem) return tcbTheorem.type === "raw_block" ? tcbTheorem : withOriginal(tcbTheorem, s, fmt);
    const inlineTitle = parseLatexInlineTitleContainer(s, value => parseInline(value, fmt, context), context.theorems);
    if (inlineTitle) return withOriginal(inlineTitle, s, fmt);
    const tcolorbox = parseLatexTcolorbox(s, parseBlocks);
    if (tcolorbox) return tcolorbox.type === "raw_block" ? tcolorbox : withOriginal(tcolorbox, s, fmt);
    const container = parseLatexContainer(s, context.theorems, parseBlocks);
    if (container) return container.type === "raw_block" ? container : withOriginal(container, s, fmt);
    const classParagraph = parseLatexClassParagraph(s, inline => parseInline(inline, fmt, context));
    if (classParagraph) return withOriginal(classParagraph, s, fmt);
    const bodyClassField = parseLatexBodyClassField(s, inline => parseInline(inline, fmt, context));
    if (bodyClassField) return withOriginal(bodyClassField, s, fmt);
    const metadataCommand = parseLatexMetadataCommand(s, inline => parseInline(inline, fmt, context));
    if (metadataCommand) return withOriginal(metadataCommand, s, fmt);
    const cvEntry = parseLatexCvEntry(s, inline => parseInline(inline, fmt, context));
    if (cvEntry) return withOriginal(cvEntry, s, fmt);
    const cvItemWithComment = parseLatexCvItemWithComment(s, inline => parseInline(inline, fmt, context));
    if (cvItemWithComment) return withOriginal(cvItemWithComment, s, fmt);
    const cvListItem = parseLatexCvListItem(s, inline => parseInline(inline, fmt, context));
    if (cvListItem) return withOriginal(cvListItem, s, fmt);
    const layoutFigure = parseLatexFigureLayout(s, inline => parseInline(inline, fmt, context));
    if (layoutFigure) return withOriginal(layoutFigure, s, fmt);
    const layout = parseLatexLayout(s, inline => parseInline(inline, fmt, context));
    if (layout) return withOriginal(layout, s, fmt);
    const cvItem = parseLatexCvItem(s);
    if (cvItem) return withOriginal(cvItem, s, fmt);
    if (/^\s*\\(?:opening|closing|question)\b/.test(s)) return node("raw_block", { value: s, format: fmt });
  }
  if (fmt === "typst") {
    if (looksLikeTypstList(s, context.below)) {
      const list = parseTypstList(s, { parseInline: value => parseInline(value, fmt, context), withOriginal });
      if (list) return withOriginal(list, s, fmt);
    }
    const geometry = parseTypstGeometry(s, value => paragraphs(value, fmt, context), withOriginal);
    if (geometry) return geometry;
    if (/^#(?:\{|if\b|(?:context\s+for|while)(?![\w-]))/.test(trim) && scanTypstScripts(trim)[0]?.to === trim.length) {
      return node("raw_block", { value: s, format: fmt });
    }
    if (trim.startsWith("#(")) {
      const inline = parseInline(trim, fmt, context);
      if (inline.length === 1 && inline[0].type === "raw_inline" && inline[0].attrs.value === trim) {
        return node("raw_block", { value: s, format: fmt });
      }
    }
    const inlineQuote = trim.startsWith("#quote") && scanNestedMarkWrappers(trim, "typst").some(item => item.markType === "typst_quote" && item.from === 0 && item.to === trim.length);
    if (/^\s*#quote(?![\w-])[ \t]*\(/.test(s) && !typstBlockQuoteArgs(s, { closed: true, blockSet: context.typstQuoteBlock }) && !inlineQuote) {
      return node("raw_block", { value: s, format: fmt });
    }
    const rect = parseTypstRect(s, value => paragraphs(value, fmt, context));
    if (rect) return withOriginal(rect, s, fmt);
    const theoremFigure = parseTypstTheoremFigure(s, value => paragraphs(value, fmt, context));
    if (theoremFigure) return withOriginal(theoremFigure, s, fmt);
    const title = parseTypstTitleBlock(s, value => parseInline(value, fmt, context));
    if (title) return withOriginal(title, s, fmt);
    const subfigures = parseTypstSubfiguresGrid(s, value => parseInline(value, fmt, context));
    if (subfigures) return withOriginal(subfigures, s, fmt);
    const horizontalStack = parseTypstStackHorizontal(s, value => parseInline(value, fmt, context));
    if (horizontalStack) return withOriginal(horizontalStack, s, fmt);
    if (/^#stack\s*\(/.test(trim)) return node("raw_block", { value: s, format: fmt });
    const gridCells = parseTypstGridCells(s, value => parseInline(value, fmt, context));
    if (gridCells) return withOriginal(gridCells, s, fmt);
    const container = parseTypstContainer(s, value => paragraphs(value, fmt, context), context.typstContainers, { quoteBlock: context.typstQuoteBlock });
    // Before the #figure branch below, which would read a table cell like [$x$] as display math.
    const figure = parseTypstTableFigure(s, { parseTable, parseInline: value => parseInline(value, fmt, context) });
    if (figure) {
      figure.content[1] = withOriginal(figure.content[1], figure.content[1].attrs.raw, fmt);
      return withOriginal(figure, s, fmt);
    }
    const captionFigure = parseTypstCaptionFigure(s, value => parseInline(value, fmt, context));
    if (captionFigure) return withOriginal(captionFigure, s, fmt);
    if (container) return withOriginal(container, s, fmt);
    const contentHelpers = {
      declared: context.typstContainers,
      functions: context.typstFunctions,
      parseBlocks: value => paragraphs(value, fmt, context),
      parseInline: value => parseInline(value, fmt, context),
      withOriginal,
    };
    const contentNode = parseTypstLiteralContext(s, contentHelpers) || parseTypstContentCall(s, contentHelpers) || parseTypstScope(s, contentHelpers);
    if (contentNode) return contentNode;
    const label = /^([ \t]*)([^\r\n]*?)([ \t]+<([A-Za-z_][\w:.-]*)>)([ \t\r\n]*)$/.exec(s);
    if (label && label[2].trim() && !/^[#=]/.test(label[2].trim()) &&
        !/```|`|\/\/|\/\*/.test(coverTypstBareUrls(label[2]))) {
      return withOriginal(node("paragraph", {
        ...rawAttrs, leading: label[1], trailing: label[3] + label[5],
      }, parseInline(label[2], fmt, context)), s, fmt);
    }
  }
  const resizebox = fmt === "latex" && /^\s*\\resizebox\b/.test(s);
  if (resizebox || fmt === "latex" && /^\s*\{\s*\\(?:renewcommand|setlength)\b/.test(s) && /\\begin\{tabular/.test(s) ||
      /^\s*\\begin\{(?:tabular|tabular\*|tabularx|longtable|tblr)\}/.test(s) || fmt === "typst" && /^\s*#(?:table|grid)\s*\(/.test(s)) {
    const table = parseTable(s, fmt, { parseInline: value => parseInline(value, fmt, context), tableImports: Boolean(context.typstTableImports) });
    if (table) return table;
    // A resized image, formula or text is not a table and stays with the branches below.
    if (!resizebox) return node("raw_block", { value: s, format: fmt });
  }
  // A marker alone is an empty item when a space follows it in `s`. The rows below check that.
  if (fmt === "typst" && /^[+-](?:\s|$)/.test(trim)) {
    const lines = s.split(/\r?\n/);
    const rows = lines.map(line => ({ line, match: /^([ \t]*)([+-])([ \t]+)(.*)$/.exec(line) }));
    const items = rows.filter(row => row.match);
    if (items.length && rows.every(row => row.match || !row.line.trim())) {
      const first = items[0].match;
      const content = items.map(({ match }) => {
        const marker = match[1] + match[2] + match[3];
        const label = /([ \t]+<[A-Za-z_][\w:.-]*>)[ \t]*$/.exec(match[4]);
        const trailing = label ? match[4].slice(label.index) : "";
        const prose = label ? match[4].slice(0, label.index) : match[4];
        return node("list_item", { raw: marker, trailing, format: fmt }, [
          node("paragraph", {}, parseInline(prose, fmt, context))
        ]);
      });
      return withOriginal(node(first[2] === "+" ? "ordered_list" : "bullet_list", { format: fmt }, content), s, fmt);
    }
  }
  if (fmt === "latex") {
    const display = /^\\\[([\s\S]*?)\\\]$/.exec(trim);
    if (display) return node("math_display", { value: display[1].trim(), originalValue: display[1].trim(), raw: s, format: fmt });
    const heading = parseLatexHeading(trim, context.latexBookLike);
    if (heading) return withOriginal(node("heading", {
      ...rawAttrs, level: heading.level, command: heading.command, optional: heading.shortTitle,
      shortTitle: heading.shortTitle, label: heading.label, ...(heading.bookLike ? { bookLike: true } : {}),
    }, parseInline(trim.slice(heading.titleStart, heading.titleEnd), fmt, context)), s, fmt);
    m = /^\\begin\{(equation\*?|align\*?|gather\*?)\}([\s\S]*?)\\end\{\1\}$/.exec(trim);
    if (m) { const value = m[2].replace(/\\label\{[^}]+\}/g, "").trim(); return node("math_display", { value, originalValue: value, label: /\\label\{([^}]+)\}/.exec(m[2])?.[1] || "", environment: /^\\begin\{([^}]+)\}/.exec(trim)?.[1] || "equation", raw: s, format: fmt }); }
    const drawnFigure = parseLatexDrawnFigure(s, inline => parseInline(inline, fmt, context));
    if (drawnFigure) {
      drawnFigure.content = drawnFigure.content.map(child => withOriginal(child, child.attrs.raw, fmt));
      return withOriginal(drawnFigure, s, fmt);
    }
    if (/^\\begin\{(?:figure\*?|table\*?)\}/.test(trim)) {
      const src = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/.exec(trim)?.[1] || "";
      const captionBlock = bracedCaption(trim, /\\caption(?:\[[^\]]*\])?\s*\{/, "{");
      const caption = captionBlock?.value || "";
      if (/\\caption\b/.test(trim) && !captionBlock) return node("raw_block", { value: s, format: fmt });
      if (src) {
        const subfigureCaptions = parseLatexSubfigureCaptions(trim);
        if (subfigureCaptions) {
          const children = subfigureCaptions.map(range => node("paragraph", {}, parseInline(range.value, fmt, context)));
          return withOriginal(node("figure", {
            ...rawAttrs, src,
            label: /\\label\{([^}]+)\}/.exec(trim)?.[1] || "",
            options: /\\begin\{(?:figure\*?|table\*?)\}(\[[^\]]*\])?/.exec(trim)?.[1] || "",
            graphicsOptions: /\\includegraphics(\[[^\]]*\])?/.exec(trim)?.[1] || "",
            environment: /^\\begin\{(figure\*?|table\*?)\}/.exec(trim)?.[1] || "figure",
          }, children), s, fmt);
        }
        const labelInCaption = /\\label\s*\{([^}]+)\}$/.exec(caption);
        const visibleCaption = labelInCaption ? caption.replace(labelInCaption[0], "") : caption;
        const children = [node("paragraph", {}, parseInline(visibleCaption, fmt, context))];
        const noteRange = figureNoteRange(trim);
        if (noteRange && /\\par\\smallskip/.test(trim)) children.push(node("paragraph", {}, parseInline(trim.slice(noteRange.from, noteRange.to), fmt, context)));
        return withOriginal(node("figure", { ...rawAttrs, src, label: labelInCaption?.[1] || /\\label\{([^}]+)\}/.exec(trim)?.[1] || "", labelInsideCaption: Boolean(labelInCaption), labelSource: labelInCaption?.[0] || "", options: /\\begin\{(?:figure\*?|table\*?)\}(\[[^\]]*\])?/.exec(trim)?.[1] || "", graphicsOptions: /\\includegraphics(\[[^\]]*\])?/.exec(trim)?.[1] || "", environment: /^\\begin\{(figure\*?|table\*?)\}/.exec(trim)?.[1] || "figure", leading: trim.match(/^\\begin\{(?:figure\*?|table\*?)\}[^\n]*\n([\s\S]*?)\\includegraphics/)?.[1] || "", trailing: (trim.match(/\\caption(?:\[[^\]]*\])?\{[^}]*\}([\s\S]*?)\\end\{(?:figure\*?|table\*?)\}/)?.[1] || "").replace(/\\label\{[^}]+\}/, "") }, children), s, fmt);
      }
    }
    // A threeparttable that nothing above accepts stays exact source, also inside a float or center.
    if (trim.startsWith("\\begin{") && trim.includes("\\begin{threeparttable}")) return node("raw_block", { value: s, format: fmt });
  } else {
    const heading = parseTypstHeading(trim, context.typstHeadingOffset);
    if (heading) return withOriginal(node("heading", {
      ...rawAttrs, level: heading.level, levelOffset: heading.levelOffset || 0, levelMode: heading.levelMode || "marker", label: heading.label,
    }, parseInline(trim.slice(heading.titleStart, heading.titleEnd), fmt, context)), s, fmt);
    m = /^\$\s((?:\\.|[^$])*?)\s\$(?:\s*<([^>]+)>)?$/.exec(trim);
    if (m) { const value = m[1].trim(); return node("math_display", { value, originalValue: value, raw: s, format: fmt }); }
    m = /^#figure\(([\s\S]*)\)(?:\s*<([^>]+)>)?$/.exec(trim);
    if (m) {
      const src = /image\("([^"\n]+)"/.exec(m[1])?.[1] || "";
      const captionBlock = bracedCaption(m[1], /caption:\s*\[/, "[");
      const caption = captionBlock?.value || "";
      // A Typst figure can wrap any renderable block, not just image(...). Keep
      // ordinary figures such as rect(...) as a figure node when their caption
      // is safely delimited, so the caption remains editable while the body
      // stays byte-for-byte in the original source.
      if (src || captionBlock && typstRectFigure.test(trim)) return withOriginal(node("figure", { ...rawAttrs, src, label: m[2] || "" }, [node("paragraph", {}, parseInline(caption, fmt, context))]), s, fmt);
      const math = /\[\s*\$([\s\S]*?)\$\s*\]/.exec(m[1])?.[1];
      if (math) return node("math_display", { value: math.trim(), originalValue: math.trim(), raw: s, format: fmt });
      return node("raw_block", { value: s, format: fmt });
    }
  }
  if (fmt === "latex" && /^\\(?:begin\{(?:verbatim|lstlisting|minted)\}|input\{|include\{)/.test(trim) || fmt === "typst" && /^#(?:set|show|let|for|import|include)\b/.test(trim)) return node("raw_block", { value: s, format: fmt });
  if (fmt === "latex") {
    const noindent = /^\\noindent(?![a-zA-Z@])(?:[ \t]*)/.exec(trim);
    if (noindent) {
      const leading = s.match(/^\s*/)?.[0] || "";
      const nativePrefix = leading + noindent[0];
      const content = trim.slice(noindent[0].length);
      return withOriginal(node("paragraph", { ...rawAttrs, leading: nativePrefix }, parseInline(content, fmt, context)), s, fmt);
    }
  }
  return withOriginal(node("paragraph", rawAttrs, parseInline(trim, fmt, context)), s, fmt);
}

function parseLatexConditional(source, context) {
  const leading = source.match(/^\s*/)?.[0] || "";
  let at = leading.length;
  if (!source.startsWith("\\ifthenelse", at)) return null;
  at += "\\ifthenelse".length;
  const groups = [];
  for (let i = 0; i < 3; i++) {
    while (/[ \t\r\n]/.test(source[at] || "")) at++;
    if (source[at] !== "{") return null;
    const end = balancedGroupEnd(source, at, "{", "}");
    if (end == null) return null;
    groups.push({ from: at + 1, to: end - 1, value: source.slice(at + 1, end - 1) });
    at = end;
  }
  if (source.slice(at).trim()) return null;
  const branches = groups.slice(1);
  if (branches.some(({ value }) => !value.trim() || /\\(?:begin|end|input|include|write|ifthenelse|verb|lstinputlisting)\b/.test(value) || /```|\$/.test(value))) return null;
  const branchParagraph = branch => {
    const lead = /^\s*/.exec(branch.value)[0];
    const trail = /\s*$/.exec(branch.value)[0];
    const end = branch.value.length - trail.length;
    return { type: "paragraph", attrs: { format: "latex", raw: branch.value, leading: lead, trailing: trail },
      content: parseInline(branch.value.slice(lead.length, end), "latex", context) };
  };
  return withOriginal({ type: "container", attrs: { environment: "ifthenelse", args: source.slice(branches[0].to, branches[1].from),
    bodyStart: branches[0].from, bodyEnd: branches[1].to }, content: branches.map(branchParagraph) }, source, "latex");
}

function parseTypstBody(s, fmt) {
  const lines = s.split("\n");
  const out = [];
  let para = [], list = [], listType = null;
  const flushPara = () => { if (para.length) { const p = para.join(" ").trim(); if (p) out.push(block(p, fmt)); para = []; } };
  const flushList = () => { if (list.length) { flushPara(); out.push(node(listType, {}, list.map(x => node("list_item", {}, [node("paragraph", {}, parseInline(x, fmt))])))); list = []; listType = null; } };
  for (const line of lines) {
    const m = /^\s*([+-])\s+(.+)$/.exec(line);
    if (m) {
      const nextType = m[1] === "+" ? "ordered_list" : "bullet_list";
      if (listType && listType !== nextType) flushList();
      flushPara(); listType = nextType; list.push(m[2].trim());
    }
    else if (!line.trim()) { flushPara(); flushList(); }
    else { flushList(); para.push(line.trim()); }
  }
  flushPara(); flushList();
  return out.filter(Boolean);
}

function splitBlocks(source, fmt, context = { theorems: new Map(), typstContainers: new Map() }) {
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) || [];
  const chunks = [];
  let pending = "", env = null, depth = 0, typst = 0, typstCallDepth = 0, typstMath = false;
  let typstQuoteRecovery = false;
  const push = () => { if (pending.trim()) chunks.push(pending); pending = ""; };
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    const t = line.trim();
    if (fmt === "typst" && typstQuoteRecovery) {
      pending += line;
      if (!t) { push(); typstQuoteRecovery = false; }
      continue;
    }
    if (!t) typstMath = false;
    if (fmt === "typst" && typstMath) {
      pending += line;
      let dollars = 0;
      for (let at = 0; at < line.length; at++) {
        if (line[at] !== "$") continue;
        let slashes = 0;
        for (let back = at - 1; back >= 0 && line[back] === "\\"; back--) slashes++;
        if (slashes % 2 === 0) dollars++;
      }
      if (dollars % 2) { typstMath = false; push(); }
      continue;
    }
    if (fmt === "typst" && !typst && !typstCallDepth && /^\$(?:\s[^$]*)?$/.test(t)) {
      if (pending.trim()) push();
      pending += line;
      typstMath = true;
      continue;
    }
    if (fmt === "typst" && !typst && !typstCallDepth && /^#quote(?![\w-])[ \t]*\(/.test(t)) {
      const indent = line.search(/\S/);
      const remainder = lines.slice(lineIndex).join("").slice(indent);
      const call = scanContentCall(remainder, 0);
      const quoteSource = call?.name === "quote" ? remainder.slice(0, call.end) : null;
      const suffix = call ? remainder.slice(call.end).split(/[\r\n]/, 1)[0] : "";
      if (quoteSource && !suffix.trim()) {
        if (pending.trim()) push();
        // The quote call can span lines; gather exactly through its closing line.
        const sourceFromLine = lines.slice(lineIndex).join("");
        const quoteEnd = indent + call.end;
        const closeLine = sourceFromLine.slice(0, quoteEnd).split("\n").length - 1;
        const quoteLines = lines.slice(lineIndex, lineIndex + closeLine + 1);
        pending += quoteLines.join("");
        push();
        lineIndex += closeLine;
        continue;
      }
      const argsOpen = remainder.indexOf("(", 6);
      const argsEnd = argsOpen >= 0 ? balancedGroupEnd(remainder, argsOpen, "(", ")") : null;
      if (argsEnd != null) {
        let bodyOpen = argsEnd;
        while (/[ \t]/.test(remainder[bodyOpen] || "")) bodyOpen++;
        if (remainder[bodyOpen] === "[") {
          if (pending.trim()) push();
          pending += line;
          typstQuoteRecovery = true;
          continue;
        }
      }
    }
    if (!t) { pending += line; if (!env && !typst && !typstCallDepth && pending.trim() && !(fmt === "typst" && /^\s*(?:[-+]\s|\d+\.\s|\/\s)/.test(pending))) push(); continue; }
    // A label line right after a heading (blank lines allowed) belongs to that heading.
    if (fmt === "latex" && !env && !pending.trim() && chunks.length && /^(?:\\label\s*\{[^{}]*\}\s*)+$/.test(t) &&
        parseLatexHeading(chunks[chunks.length - 1].trim(), context.latexBookLike)) {
      chunks[chunks.length - 1] += pending + line;
      pending = "";
      continue;
    }
    // A Typst heading is pushed as soon as its line is read, so a label on the very next line joins it.
    if (fmt === "typst" && pending === "" && /^<[^<>\s]+>$/.test(t) && chunks.length) {
      const last = chunks.at(-1);
      const heading = /^[ \t]*=+[ \t]+[^\r\n]*\r?\n$/.test(last) ? parseTypstHeading(last) : null;
      if (heading && !heading.label) { chunks[chunks.length - 1] += line; continue; }
    }
    const metadataLine = fmt === "latex" && /^\\(?:title|author|date|keywords|address|affiliation|affil|institute|curraddr|email|ead|cortext|authornote|phone|homepage|IEEEauthorblockN|IEEEauthorblockA)\b/.test(t);
    const boundary = fmt === "latex"
      ? latexHeadingBoundary(t) || cvEntryRange(line) || metadataLine || /^\\(?:opening|closing|question|part|choice|CorrectChoice|encl|cc|cvitemwithcomment|cvlistitem)\b/.test(t) || parseLatexBodyClassField(line, () => []) || /^\\begin\{(?:frame|algorithm|letter|frontmatter|questions|parts|choices|oneparchoices|solution|IEEEkeywords|abstract|keyword|keywords|appendices|refsection|theorem|proof|lemma|proposition|corollary|definition|example|assumption|equation\*?|align\*?|gather\*?|figure\*?|wrapfigure|marginfigure|table\*?|enumerate|itemize|compactitem|inparaenum|center|flushleft|flushright|quote|quotation|acknowledgments|enumerate\*|multicols|description|spacing|landscape|verse|otherlanguage|threeparttable|tcolorbox|mdframed|fullwidth|tabular\*?|longtable|tblr)\}/.test(t) || [...(context.theorems?.keys?.() || [])].some(name => t.startsWith(`\\begin{${name}}`))
      // A heading that lost its title keeps the label on its next line.
      : /^[ \t]*=+[ \t]+\r?\n$/.test(line) && /^[ \t]*<[^<>\s]+>[ \t]*\r?\n?$/.test(lines[lineIndex + 1] || "") ||
        /^(?:=+\s|#(?:set|show|let|import|include|for|list|enum|stack|align|block|columns|par|assumption|theorem|proof|lemma|proposition|corollary|definition|example|remark|figure|table|grid|page|place|pad|rect|square|circle)\b)/.test(t) || typstBlockQuoteArgs(t) != null || Boolean(parseTypstHeadingCall(t)) || typstLiteralRect(t) != null;
    if (!env && !typst && !typstCallDepth && pending.trim()) {
      const marker = str => /^([+-]|\d+\.|\/)\s/.exec(str.trimStart())?.[1];
      const pendingIsTypstList = /^\s*(?:[-+]\s|\d+\.\s|\/\s)/.test(pending);
      const lineIsTypstList = /^\s*(?:[-+]\s|\d+\.\s|\/\s)/.test(line);
      // Same-indent prose after Enter exits the list. Only deeper lines continue an item.
      const indent = value => /^(?:[ \t]*\r?\n)*([ \t]*)/.exec(value)[1].length;
      const indentedTypstItemContent = fmt === "typst" && pendingIsTypstList && indent(line) > indent(pending);
      if (boundary || (fmt === "typst" && lineIsTypstList && !pendingIsTypstList) || (fmt === "typst" && marker(pending) !== marker(line) && !indentedTypstItemContent && !lineIsTypstList)) push();
    }
    pending += line;
    if (fmt === "latex") {
      if (!env) {
        const m = /^\\begin\{([^}]+)\}/.exec(t) || /\\begin\{(enumerate\*)\}/.exec(t);
        if (m && (/^(?:frame|algorithm|letter|frontmatter|questions|parts|choices|oneparchoices|solution|IEEEkeywords|abstract|keyword|keywords|appendices|refsection|theorem|proof|lemma|proposition|corollary|definition|example|assumption|equation\*?|align\*?|gather\*?|figure\*?|wrapfigure|marginfigure|table\*?|enumerate|itemize|compactitem|inparaenum|center|flushleft|flushright|quote|quotation|acknowledgments|enumerate\*|multicols|description|spacing|landscape|verse|otherlanguage|threeparttable|tcolorbox|mdframed|fullwidth|tabular\*?|longtable|tblr)$/.test(m[1]) || context.theorems?.has(m[1]))) { env = m[1]; depth = 0; }
      }
      if (env) {
        depth += line.split(`\\begin{${env}}`).length - 1;
        depth -= line.split(`\\end{${env}}`).length - 1;
        if (depth <= 0 && line.includes(`\\end{${env}}`)) { push(); env = null; }
      } else if (boundary) push();
    } else {
      if (!typst && (typstCallDepth || /^#(?:figure|table|grid|stack|list|enum|place)\s*\(/.test(t))) {
        let quote = false, escaped = false;
        for (const char of line) {
          if (escaped) { escaped = false; continue; }
          if (char === "\\") { escaped = true; continue; }
          if (char === '"') { quote = !quote; continue; }
          if (quote) continue;
          if (char === "(") typstCallDepth++;
          else if (char === ")") typstCallDepth--;
        }
        if (typstCallDepth <= 0) { push(); typstCallDepth = 0; }
        continue;
      }
      if (/^#(?:align|block|columns|par|assumption|theorem|proof|lemma|proposition|corollary|definition|example|remark|figure|page|pad|rect|square|circle)\b/.test(t) || typstBlockQuoteArgs(t) != null || typst > 0) {
        typst += (line.match(/\[/g) || []).length - (line.match(/\]/g) || []).length;
        if (typst <= 0 && /\]\s*(?:<[^>]+>)?\s*$/.test(t)) { push(); typst = 0; }
      }
      else if (boundary) push();
    }
  }
  if (pending.trim()) push();
  else if (pending && chunks.length) chunks[chunks.length - 1] += pending;
  return fmt === "typst" ? joinTypstListFigures(chunks) : chunks;
}

function typstDisplayRanges(source, plain) {
  const protectedRanges = [];
  for (let at = 0; at < source.length;) {
    if (source[at] !== "`") { at++; continue; }
    let size = 1;
    while (source[at + size] === "`") size++;
    const delimiter = "`".repeat(size), close = source.indexOf(delimiter, at + size);
    if (close < 0) { at += size; continue; }
    protectedRanges.push([at, close + size]);
    at = close + size;
  }
  const escaped = index => {
    let slashes = 0;
    for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1;
  };
  const inCode = index => protectedRanges.some(([start, end]) => start <= index && index < end);
  const nextDollar = start => {
    for (let at = start; at < source.length; at++) {
      if (plain[at] === "$" && !escaped(at) && !inCode(at)) return at;
    }
    return -1;
  };
  const ranges = [];
  for (let open = nextDollar(0); open >= 0;) {
    const close = nextDollar(open + 1);
    if (close < 0) break;
    const math = source.slice(open + 1, close);
    if (/^\s/.test(math) && /\s$/.test(math) && math.trim()) {
      let end = close + 1, label = "";
      const suffix = /^[ \t]*(?:\r?\n[ \t]*)?<([^<>\r\n]+)>/.exec(source.slice(end));
      if (suffix) { end += suffix[0].length; label = suffix[1]; }
      ranges.push({ from: open, to: end, value: math.trim(), label });
    }
    open = nextDollar(close + 1);
  }
  return ranges;
}

// Splitting a paragraph into block math is safe only when the whole chunk is
// ordinary Typst prose. In particular, do not pull math out of a function
// body, heading, list item, raw string, or code span: those delimiters own the
// contents and their exact native structure.
function isPlainTypstProse(source) {
  const trimmed = source.trimStart();
  if (/^(?:={1,6}\s|[+-]\s|#|`{1,}|\s*$)/.test(trimmed)) return false;
  let quote = false, escaped = false, bracket = 0;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === '"') { quote = !quote; continue; }
    if (quote) continue;
    if (char === "[") bracket++;
    else if (char === "]") bracket--;
    if (bracket < 0) return false;
    // Calls and content blocks are opaque ownership boundaries unless the
    // native parser explicitly understands them.
    if (char === "#" && /#[\p{L}_][\w-]*\s*[[(]/u.test(source.slice(index))) return false;
  }
  return !quote && bracket === 0;
}

function typstParagraphBlocks(source, context) {
  const plain = coverTypstBareUrls(source);
  if (!isPlainTypstProse(plain)) return [block(source, "typst", context)].filter(Boolean);
  const ranges = typstDisplayRanges(source, plain);
  if (!ranges.length) return [block(source, "typst", context)].filter(Boolean);
  const result = [];
  let cursor = 0;
  for (const range of ranges) {
    let start = range.from;
    const prefix = source.slice(cursor, start);
    if (prefix.trim()) result.push(block(prefix, "typst", context));
    else if (result.at(-1)?.type === "math_display") {
      result.at(-1).attrs.raw += prefix;
      result.at(-1).attrs.inlineJoinAfter = /[\t ]+$/.test(prefix);
      start = range.from;
    } else start = cursor;
    const before = source.slice(cursor, range.from);
    const after = source.slice(range.to);
    const mathAttrs = {
      value: range.value,
      originalValue: range.value,
      label: range.label,
      raw: source.slice(start, range.to),
      format: "typst",
    };
    if (before.length > 0 && !/[\r\n]$/.test(before)) mathAttrs.inlineJoinBefore = true;
    if (after.length > 0 && !/^[\r\n]/.test(after)) mathAttrs.inlineJoinAfter = true;
    result.push(node("math_display", mathAttrs));
    cursor = range.to;
  }
  const suffix = source.slice(cursor);
  if (suffix.trim()) result.push(block(suffix, "typst", context));
  else if (suffix && result.at(-1)?.type === "math_display") {
    if (/[\t ]+$/.test(suffix)) result.at(-1).attrs.inlineJoinAfter = true;
    result.at(-1).attrs.raw += suffix;
  }
  else if (suffix && result.length) {
    const last = result.at(-1);
    if (last?.attrs?.raw != null) last.attrs.raw += suffix;
    else return [block(source, "typst", context)].filter(Boolean);
  }
  return result.filter(Boolean);
}

function latexBracketDisplayRanges(source) {
  const ranges = [];
  const code = scanInlineCode(source, "latex");
  const insideCode = index => code.some(span => span.from <= index && index < span.to);
  let open = -1;
  const escaped = index => {
    let slashes = 0;
    for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1;
  };
  for (let at = 0; at < source.length - 1; at++) {
    if (source[at] !== "\\" || source[at + 1] !== "[" && source[at + 1] !== "]" || escaped(at) || insideCode(at)) continue;
    if (source[at + 1] === "[") {
      if (open >= 0) return null;
      open = at;
    } else {
      if (open < 0) return null;
      const lineStart = source.lastIndexOf("\n", open - 1) + 1;
      const lineEnd = source.indexOf("\n", at + 2);
      if (source.slice(lineStart, open).trim() || source.slice(at + 2, lineEnd < 0 ? source.length : lineEnd).trim()) return null;
      ranges.push({ from: open, to: at + 2 });
      open = -1;
    }
    at++;
  }
  return open < 0 ? ranges : null;
}

function latexDollarDisplayRanges(source) {
  if (!source.includes("$$")) return [];
  const code = scanInlineCode(source, "latex");
  const insideCode = index => code.some(span => span.from <= index && index < span.to);
  const escaped = index => {
    let slashes = 0;
    for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1;
  };
  const lines = [];
  for (let from = 0; from < source.length;) {
    const newline = source.indexOf("\n", from);
    const end = newline < 0 ? source.length : newline;
    const text = source.slice(from, end).replace(/\r$/, "");
    lines.push({ from, end, text });
    from = newline < 0 ? source.length : newline + 1;
  }
  const delimiters = [];
  const ranges = [];
  for (const line of lines) {
    const trimmed = line.text.trim();
    const offset = line.text.indexOf(trimmed);
    if (trimmed === "$$") {
      const at = line.from + offset;
      if (!escaped(at) && !insideCode(at)) delimiters.push({ from: at, to: at + 2 });
      continue;
    }
    const sameLine = /^\$\$([\s\S]*?)\$\$$/.exec(trimmed);
    const dollarRuns = [...trimmed.matchAll(/\$+/g)];
    if (sameLine && sameLine[1].trim() && dollarRuns.length === 2 && dollarRuns.every(run => run[0].length === 2) &&
        !insideCode(line.from + offset) && !escaped(line.from + offset)) {
      const from = line.from + offset;
      ranges.push({ from, to: from + trimmed.length });
    }
  }
  if (delimiters.length % 2) return null;
  for (let index = 0; index < delimiters.length; index += 2) {
    const open = delimiters[index], close = delimiters[index + 1];
    if (close.from <= open.to || !source.slice(open.to, close.from).trim()) return null;
    ranges.push({ from: open.from, to: close.to });
  }
  return ranges.sort((a, b) => a.from - b.from);
}

function scanLatexInlineMath(source) {
  if (!source.includes("$")) return [];
  const code = scanInlineCode(source, "latex");
  const insideCode = index => code.find(span => span.from <= index && index < span.to);
  const escaped = index => {
    let slashes = 0;
    for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    return slashes % 2 === 1;
  };
  const result = [];
  for (let at = 0; at < source.length;) {
    if (source[at] !== "$" || escaped(at) || insideCode(at)) { at++; continue; }
    if (source[at + 1] === "$") {
      at += 2;
      while (source[at] === "$") at++;
      continue;
    }
    const open = at;
    let close = -1;
    for (let cursor = open + 1; cursor < source.length; cursor++) {
      if (insideCode(cursor)) {
        cursor = insideCode(cursor).to - 1;
        continue;
      }
      if (source[cursor] === "$" && !escaped(cursor)) { close = cursor; break; }
    }
    if (close < 0 || close === open + 1) { at = open + 1; continue; }
    const value = source.slice(open + 1, close);
    result.push({ from: open, to: close + 1, latexMath: true, value, raw: source.slice(open, close + 1) });
    // If two inline formulas are adjacent, the second dollar at the boundary
    // opens the next formula after the first close has been consumed.
    at = close + 1;
  }
  return result;
}

function latexParagraphBlocks(source, context) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const environment = latexEnvironment(source, leading);
  if (environment && source.slice(environment.end).trim() === "") return [block(source, "latex", context)].filter(Boolean);
  const bracketRanges = latexBracketDisplayRanges(source);
  const dollarRanges = latexDollarDisplayRanges(source);
  if (bracketRanges == null || dollarRanges == null) return [node("raw_block", { value: source, format: "latex" })];
  const ranges = [...bracketRanges, ...dollarRanges].sort((a, b) => a.from - b.from);
  for (let index = 1; index < ranges.length; index++) {
    if (ranges[index].from < ranges[index - 1].to) return [node("raw_block", { value: source, format: "latex" })];
  }
  if (!ranges.length) return [block(source, "latex", context)].filter(Boolean);
  const result = [];
  let cursor = 0;
  for (const range of ranges) {
    const prefix = source.slice(cursor, range.from);
    if (prefix.trim()) result.push(block(prefix, "latex", context));
    const rawStart = prefix.trim() ? range.from : cursor;
    const raw = source.slice(rawStart, range.to);
    const value = source.slice(range.from + 2, range.to - 2).trim();
    if (!value) return [node("raw_block", { value: source, format: "latex" })];
    result.push(node("math_display", { value, originalValue: value, raw, format: "latex" }));
    cursor = range.to;
  }
  const suffix = source.slice(cursor);
  if (suffix.trim()) result.push(block(suffix, "latex", context));
  else if (suffix && result.at(-1)?.type === "math_display") result.at(-1).attrs.raw += suffix;
  return result.filter(Boolean);
}

function paragraphs(s, fmt, context = { theorems: new Map(), typstContainers: new Map() }) {
  return splitBlocks(s, fmt, context).flatMap((chunk, index, chunks) => fmt === "typst"
    ? typstParagraphBlocks(chunk, { ...context, below: /\n[ \t]*\r?\n$/.test(chunks[index - 1] ?? "") })
    : fmt === "latex" ? latexParagraphBlocks(chunk, context)
    : [block(chunk, fmt, context)]).filter(Boolean);
}

// Only completed top-level source blocks change the alias scope. Fenced code
// and ordinary text are never searched for declaration-looking substrings.
function updateTypstTableImports(context, text) {
  const value = text.trim();
  if (/^#import table: cell, header$/.test(value)) context.typstTableImports = true;
  else if (/^#let\s+(?:cell|header|table)(?![\w-])/.test(value) ||
      /^#import\s+[^\n]*:\s*[^\n]*\b(?:cell|header|table)\b/.test(value)) context.typstTableImports = false;
}

export function parse(source, format = "latex", inlineOwnership = null) {
  const nativeSource = source;
  source = projectComments(source, format).text;
  if (["markdown", "quarto", "org"].includes(format)) {
    const doc = parseMarkdown(source, format, inlineOwnership);
    doc.attrs.source = nativeSource;
    doc.attrs.original = fingerprint(doc);
    return doc;
  }
  if (format !== "latex" && format !== "typst") throw new Error(`Unsupported prototype format: ${format}`);
  const context = {
    typstTableImports: false,
    // Theorem declarations win over a user environment of the same name.
    theorems: format === "latex" ? new Map([["ltgexample", null], ["LTXexample", null], ...latexEnvironmentDeclarations(source), ...latexTheoremDeclarations(source), ...latexTcbTheoremDeclarations(source)]) : new Map(),
    typstContainers: format === "typst" ? typstContainerDeclarations(source) : new Map(),
    typstFunctions: format === "typst" ? typstFunctionDeclarations(source) : new Set(),
    typstQuoteBlock: false,
    typstTextStyles: format === "typst" ? typstTextWithAliases(source) : new Map(),
    typstHeadingOffset: 0,
    latexDelimited: format === "latex" ? latexDelimitedDeclarations(source) : undefined,
    latexTokens: format === "latex" ? latexTokenDeclarations(source) : undefined,
    latexMacros: format === "latex" ? latexCommandDeclarations(source) : undefined,
    latexAuthorNoteOverrides: format === "latex" ? latexAuthorNoteOverrides(source) : new Set(),
    latexOtherLanguages: format === "latex" ? latexOtherLanguageDeclarations(source) : new Set(),
    latexBookLike: format === "latex" ? latexBookLike(source) : false,
  };
  if (inlineOwnership) context.inlineOwnership = inlineOwnership;
  const start = format === "latex" ? source.search(/\\begin\{document\}/) : -1;
  const settings = format === "typst" ? typstSetupEnd(source) : -1;
  const bodyStart = start < 0 ? Math.max(0, settings) : start + /^\\begin\{document\}(?:\r?\n)?/.exec(source.slice(start))[0].length;
  if (format === "typst" && bodyStart > 0) {
    for (const chunk of protect(source.slice(0, bodyStart), "typst", { typstContainers: context.typstContainers, typstFunctions: context.typstFunctions })) {
      if (chunk.raw) updateTypstTableImports(context, chunk.text);
      const offset = typstHeadingOffsetSetting(chunk.text);
      if (offset != null) context.typstHeadingOffset = offset;
      const quoteSetting = /^#set\s+quote\s*\(\s*block\s*:\s*(true|false)\s*\)$/.exec(chunk.text.trim());
      if (quoteSetting) context.typstQuoteBlock = quoteSetting[1] === "true";
    }
  }
  const endMatch = format === "latex" ? /\\end\{document\}\s*$/.exec(source) : null;
  const bodyEnd = (format === "latex" && start >= 0 ? latexDocumentEnd(source, bodyStart) : null) ?? endMatch?.index ?? source.length;
  const body = source.slice(bodyStart, bodyEnd);
  const leading = body.match(/^\s*/)[0];
  const protectedBody = protect(body.slice(leading.length), format, { environments: context.theorems, typstContainers: context.typstContainers, typstFunctions: context.typstFunctions, quoteBlock: context.typstQuoteBlock });
  const blocks = [];
  for (const { raw, text, whole } of protectedBody) {
    if (format === "typst") {
      if (raw) updateTypstTableImports(context, text);
      const offset = typstHeadingOffsetSetting(text);
      if (offset != null) context.typstHeadingOffset = offset;
      const quoteSetting = /^#set\s+quote\s*\(\s*block\s*:\s*(true|false)\s*\)$/.exec(text.trim());
      if (quoteSetting) context.typstQuoteBlock = quoteSetting[1] === "true";
    }
    const parsed = raw
      ? [format === "latex" && /^\s*\\ifthenelse\b/.test(text) && parseLatexConditional(text, context) || node("raw_block", { value: text, format })]
      : whole ? [block(text, format, context)].filter(Boolean) : paragraphs(text, format, context);
    blocks.push(...parsed);
  }
  const metadataEnd = format === "latex" ? start : format === "typst" ? settings : 0;
  const metadata = metadataEnd > 0 ? findMetadataTitle(source.slice(0, metadataEnd), format) : null;
  const hasTitle = metadata && (metadata.value.trim() ? titleNotDuplicated(blocks, metadata.value) : format === "typst");
  if (hasTitle) blocks.unshift(node("metadata_title", { format, originalValue: metadata.value }, metadata.value ? format === "latex" ? parseInline(metadata.value, format, context) : [textNode(metadata.value)] : []));
  const fields = metadataEnd <= 0 ? [] : format === "latex" ? findLatexMetadataFields(source.slice(0, metadataEnd)) : format === "typst" ? typstFrontmatter(source.slice(0, metadataEnd)) : [];
  for (let index = fields.length - 1; index >= 0; index--) {
    const field = fields[index];
    blocks.splice(hasTitle ? 1 : 0, 0, node("metadata_field", { format, originalValue: field.value, fieldIndex: index, kind: field.kind }, field.value ? [textNode(field.value)] : []));
  }
  if (!blocks.length) blocks.push(node("paragraph"));
  const doc = node("doc", { prefix: source.slice(0, bodyStart) + leading, suffix: source.slice(bodyEnd), source: nativeSource, format, ...(context.latexBookLike ? { latexBookLike: true } : {}) }, blocks);
  doc.attrs.original = fingerprint(doc);
  return doc;
}

/** Opt-in diagnostics through the real block parser, with no persisted attrs. */
export function parseWithOwnership(source, format = "latex") {
  const owners = new WeakMap();
  const doc = parse(source, format, owners);
  return { doc, ownershipOf: nodeOrArray => inlineOwnershipOf(owners, nodeOrArray) };
}

function plain(n) { return n.type === "text" ? n.text : n.type === "literal" ? n.attrs.value : (n.content || []).map(plain).join(""); }
function typstInlineBoundary(previous, next, fmt) {
  if (fmt !== "typst" || !previous || next?.type !== "text" || !/^[\p{L}\p{N}_]/u.test(next.text || "") ||
      previous?.marks?.length || next.marks?.length) return "";
  if (previous.type === "raw_inline" && /^#[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*$/.test(previous.attrs?.value || "")) return ";";
  if (previous.type === "citation" && previous.attrs?.raw?.startsWith("@")) return "\\";
  return "";
}
function renderInlineChildren(children, fmt) {
  let result = "", active = [];
  const closeTo = count => { while (active.length > count) result += active.pop().close; };
  const list = children || [];
  for (let index = 0; index < list.length; index++) {
    const child = list[index];
    result += typstInlineBoundary(list[index - 1], child, fmt);
    const desired = textWrappers(child, fmt);
    let common = 0;
    while (common < active.length && common < desired.length && sameTextWrapper(active[common], desired[common])) common++;
    closeTo(common);
    for (let i = common; i < desired.length; i++) { result += desired[i].open; active.push(desired[i]); }
    if (child.type === "text") {
      if (fmt === "latex" && index && list[index - 1].type !== "text") result += controlWordGap(result, child.text);
      result += child.text;
    }
    else {
      result += ["literal", "math_inline", "citation", "raw_inline", "hard_break"].includes(child.type)
        ? renderInline(child, fmt)
        : plain(child);
    }
  }
  closeTo(0);
  return result;
}
function renderInline(n, fmt) {
  if (n.type === "literal") return n.attrs.raw;
  if (n.type === "raw_inline") return n.attrs.value;
  if (n.type === "hard_break") return n.attrs.raw;
  if (n.type === "text") return renderInlineChildren([n], fmt);
  if (n.type === "math_inline") {
    if (n.attrs.raw && n.attrs.value === n.attrs.originalValue) return n.attrs.raw;
    if (n.attrs.raw?.startsWith("\\begin{math}")) return `\\begin{math}${n.attrs.value}\\end{math}`;
    if (n.attrs.raw?.startsWith("\\(")) return `\\(${n.attrs.value}\\)`;
    if (fmt === "typst" && n.attrs.raw?.startsWith("$")) return n.attrs.raw.replace(/^\$[^$]*\$/, () => `$${n.attrs.value}$`);
    if (n.attrs.raw?.startsWith("$")) return `${n.attrs.raw.startsWith("$$") ? "$$" : "$"}${n.attrs.value}${n.attrs.raw.endsWith("$$") ? "$$" : "$"}`;
    return `$${n.attrs.value}$`;
  }
  if (n.type === "citation") {
    if (n.attrs.raw && n.attrs.value === n.attrs.originalValue) return n.attrs.raw;
    if (n.attrs.raw && fmt === "latex") return n.attrs.raw.replace(/(\{)[^{}]*(\})$/, (_, open, close) => `${open}${n.attrs.value}${close}`);
    if (n.attrs.raw && fmt === "typst" && n.attrs.raw.startsWith("@")) return n.attrs.raw.replace(/^@[\w:.-]+/, `@${n.attrs.value}`);
    if (n.attrs.raw && fmt === "typst") return n.attrs.raw.startsWith("#")
      ? /#cite\(\s*</.test(n.attrs.raw)
        ? n.attrs.raw.replace(/(<)[^<>]*(>)/, (_, open, close) => `${open}${n.attrs.value}${close}`)
        : n.attrs.raw.replace(/(\()[^()]*?(\))$/, (_, open, close) => `${open}${n.attrs.value}${close}`)
      : `@${n.attrs.value}`;
    if ((fmt === "markdown" || fmt === "quarto") && n.attrs.raw?.startsWith("@{")) return `@{${n.attrs.value}}`;
    return fmt === "latex" ? `\\cite{${n.attrs.value}}` : `@${n.attrs.value}${fmt === "typst" && n.attrs.locator ? `[${n.attrs.locator}]` : ""}`;
  }
  return renderInlineChildren(n.content || [], fmt);
}
function renderBlock(n, fmt) {
  const a = n.attrs || {};
  const children = n.content || [];
  if (n.type === "metadata_title" || n.type === "metadata_field") return "";
  const text = renderInlineChildren(children, fmt);
  if (a.raw && a.original === fingerprint(n)) return a.raw;
  // Keep the exact native wrapper, including short titles, stars and labels.
  if (n.type === "heading" && a.raw) {
    if (fmt === "latex") return serializeLatexHeading(a.raw, text, a.command, Boolean(a.bookLike)) ?? a.raw;
    if (fmt === "typst") return serializeTypstHeading(a.raw, text, a.level, a.levelOffset) ?? a.raw;
  }
  if (n.type === "heading") return `${a.leading || ""}${fmt === "latex" ? `\\${a.command || latexHeadingCommandForLevel(a.level, Boolean(a.bookLike))}${a.optional ? `[${a.optional}]` : ""}{${text}}` : `${"=".repeat(a.level)} ${text}`}${a.trailing || ""}`;
  if (n.type === "paragraph") {
    const prose = restoreParagraphStart(n, text, fmt);
    return `${a.leading || ""}${fmt === "latex" ? controlWordGap(a.leading || "", prose) : ""}${prose}${a.trailing || ""}`;
  }
  if (n.type === "container") {
    if (fmt === "typst" && a.environment?.startsWith("typst-list-")) return serializeTypstList(n, renderBlock);
    if (fmt === "latex" && typeof a.raw === "string" && Array.isArray(a.sourceRanges)) {
      if (children.length !== a.sourceRanges.length || children.some(child => !["paragraph", "heading", "table"].includes(child.type))) return a.raw;
      let result = a.raw;
      for (let index = children.length - 1; index >= 0; index--) {
        const [from, to] = a.sourceRanges[index] || [];
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > result.length || result.slice(from, to) !== children[index].attrs?.raw) return a.raw;
        const replacement = renderBlock(children[index], fmt);
        const guard = replacement === children[index].attrs.raw ? "" : latexItemGuard(result.slice(0, from), replacement);
        if (guard == null) return a.raw;
        result = result.slice(0, from) + guard + replacement + result.slice(to);
      }
      return result;
    }
    if (fmt === "typst" && a.environment === "typst-subfigures-grid" && typeof a.raw === "string") {
      if (children.some(child => child.type !== "figure") || !Array.isArray(a.figureRanges)) return a.raw;
      let source = a.raw;
      const ranges = a.figureRanges.filter(Array.isArray);
      const mapped = [];
      for (const range of ranges) {
        if (!Array.isArray(range)) continue;
        if (range[0] < 0 || range[1] < range[0] || range[1] > source.length) return a.raw;
        const original = source.slice(range[0], range[1]);
        const index = children.length === ranges.length ? mapped.length : children.findIndex((child, childIndex) => !mapped.includes(childIndex) && child.attrs?.raw === original);
        mapped.push(index);
      }
      if (mapped.filter(index => index >= 0).length !== children.length) return a.raw;
      for (let index = ranges.length - 1; index >= 0; index--) {
        const range = ranges[index], childIndex = mapped[index];
        if (!Array.isArray(range)) continue;
        const replacement = childIndex < 0 ? "" : renderBlock(children[childIndex], fmt);
        source = source.slice(0, range[0]) + replacement + source.slice(range[1]);
      }
      return source;
    }
    if (fmt === "latex" && a.environment === "ifthenelse" && a.raw?.trimStart().startsWith("\\ifthenelse")) {
      if (children.length !== 2 || children.some(child => child.type !== "paragraph")) throw new Error("Invalid conditional branches");
      return a.raw.slice(0, a.bodyStart) + renderBlock(children[0], fmt) + a.args + renderBlock(children[1], fmt) + a.raw.slice(a.bodyEnd);
    }
    // Splice the table and caption into the native wrapper; joinBlocks would add a newline between them.
    if (fmt === "typst" && a.environment === "figure" && typeof a.raw === "string" &&
        Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      const [table, caption] = children;
      const tableText = children.length === 2 && table?.type === "table" && caption?.type === "paragraph" ? renderBlock(table, fmt) : null;
      if (tableText == null) return a.raw;
      return a.raw.slice(0, a.bodyStart) + tableText + renderBlock(caption, fmt) + a.raw.slice(a.bodyEnd);
    }
    // A split or emptied description would add blank lines inside one LaTeX argument, so keep the source.
    if (fmt === "latex" && a.environment === "cventry" && typeof a.raw === "string" &&
        Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      if (children.length !== 1 || children[0].type !== "paragraph") return a.raw;
      return a.raw.slice(0, a.bodyStart) + renderBlock(children[0], fmt) + a.raw.slice(a.bodyEnd);
    }
    if (fmt === "latex" && ["parts", "choices", "oneparchoices", "solution", "IEEEkeywords"].includes(a.environment) && typeof a.raw === "string") {
      const range = latexEnvironment(a.raw, a.raw.match(/^\s*/)?.[0].length || 0);
      if (!range) return a.raw;
      const replacements = [];
      let cursor = range.openEnd;
      for (const child of children) {
        const original = child.attrs?.raw ?? (child.type === "raw_block" ? child.attrs?.value : null);
        if (typeof original !== "string" || !original) return a.raw;
        const from = a.raw.indexOf(original, cursor);
        if (from < cursor || from + original.length > range.closeStart) return a.raw;
        const insert = renderBlock(child, fmt);
        if (typeof insert !== "string") return a.raw;
        if (insert !== original) replacements.push({ from, to: from + original.length, insert });
        cursor = from + original.length;
      }
      let result = a.raw;
      for (const edit of replacements.reverse()) result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
      return result;
    }
    if (fmt === "latex" && /^table\*?$/.test(a.environment || "") && typeof a.raw === "string") {
      const range = latexEnvironment(a.raw, a.raw.match(/^\s*/)?.[0].length || 0);
      if (!range) return a.raw;
      const edits = [];
      let cursor = range.openEnd;
      for (const child of children) {
        const original = child.attrs?.raw ?? (child.type === "raw_block" ? child.attrs?.value : null);
        if (typeof original !== "string" || !original) return a.raw;
        const from = a.raw.indexOf(original, cursor);
        if (from < 0 || from + original.length > range.closeStart) return a.raw;
        const insert = renderBlock(child, fmt);
        if (typeof insert !== "string") return a.raw;
        if (insert !== original) edits.push({ from, to: from + original.length, insert });
        cursor = from + original.length;
      }
      let result = a.raw;
      for (const edit of edits.reverse()) result = result.slice(0, edit.from) + edit.insert + result.slice(edit.to);
      return result;
    }
    // A drawn figure has exactly its two paragraphs; any other shape keeps the source.
    if (fmt === "latex" && a.environment === "figure" && typeof a.raw === "string" &&
        Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      if (children.length !== 2 || children.some(child => child.type !== "paragraph")) return a.raw;
      return a.raw.slice(0, a.bodyStart) + children.map(child => renderBlock(child, fmt)).join("") + a.raw.slice(a.bodyEnd);
    }
    // Only the body is rebuilt; the options and the surrounding whitespace keep their source.
    if (fmt === "latex" && ["tcolorbox", "mdframed", "fullwidth"].includes(a.environment) && typeof a.raw === "string" && Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      const original = a.raw.slice(a.bodyStart, a.bodyEnd);
      const lead = /^\s*/.exec(original)[0];
      const trail = original.slice(lead.length).match(/\s*$/)[0];
      const newline = a.raw.includes("\r\n") ? "\r\n" : "\n";
      return a.raw.slice(0, a.bodyStart) + lead + joinBlocks(renderBlock, children, fmt, newline).trim() + trail + a.raw.slice(a.bodyEnd);
    }
    if (fmt === "latex" && a.environment === "frontmatter" && typeof a.raw === "string" &&
        Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      return a.raw.slice(0, a.bodyStart) + children.map(child => renderBlock(child, fmt)).join("") + a.raw.slice(a.bodyEnd);
    }
    if (fmt === "latex" && a.environment === "questions" && typeof a.raw === "string") {
      const leading = a.raw.match(/^\s*/)?.[0].length || 0;
      const range = latexEnvironment(a.raw, leading);
      if (!range) return a.raw;
      return a.raw.slice(0, range.openEnd) + children.map(child => renderBlock(child, fmt)).join("") + a.raw.slice(range.closeStart);
    }
    if (fmt === "latex" && (a.environment === "frame" || a.frameTitle) && typeof a.raw === "string") {
      const hasTitle = a.frameTitle && children[0]?.type === "heading" && children[0]?.attrs?.command === "frame-title";
      const bodyChildren = hasTitle ? children.slice(1) : children;
      let result = a.raw;
      const bodyStart = a.bodyStart, bodyEnd = a.bodyEnd;
      const bodyWasEdited = !a.bodyOriginal || fingerprint({ type: "doc", content: bodyChildren }) !== a.bodyOriginal;
      if (bodyWasEdited && Number.isInteger(bodyStart) && Number.isInteger(bodyEnd) && bodyStart >= 0 && bodyEnd >= bodyStart && bodyEnd <= result.length) {
        const originalBody = result.slice(bodyStart, bodyEnd);
        const leading = /^\s*/.exec(originalBody)?.[0] || "";
        const trimmed = originalBody.trim();
        const trailing = trimmed ? originalBody.slice(leading.length + trimmed.length) : "";
        const body = joinBlocks(renderBlock, bodyChildren, fmt, result.includes("\r\n") ? "\r\n" : "\n").trim();
        const replacement = leading + body + trailing;
        result = result.slice(0, bodyStart) + replacement + result.slice(bodyEnd);
      }
      if (hasTitle && Number.isInteger(a.titleFrom) && Number.isInteger(a.titleTo)) {
        const title = renderInlineChildren(children[0].content || [], fmt);
        if (result.slice(a.titleFrom, a.titleTo) !== title) result = result.slice(0, a.titleFrom) + title + result.slice(a.titleTo);
      }
      return result;
    }
    if (fmt === "latex" && a.environment === "letter" && typeof a.raw === "string" &&
        Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd) && Number.isInteger(a.recipientFrom) && Number.isInteger(a.recipientTo)) {
      let result = a.raw;
      const newline = result.includes("\r\n") ? "\r\n" : "\n";
      let body = "";
      for (const child of children.slice(1)) {
        const part = renderBlock(child, fmt);
        if (body && !/(?:\r?\n)$/.test(body) && !/^(?:\r?\n)/.test(part)) body += newline;
        body += part;
      }
      result = result.slice(0, a.bodyStart) + body + result.slice(a.bodyEnd);
      const recipient = children[0] ? renderBlock(children[0], fmt) : "";
      if (result.slice(a.recipientFrom, a.recipientTo) !== recipient) {
        result = result.slice(0, a.recipientFrom) + recipient + result.slice(a.recipientTo);
      }
      return result;
    }
    // A multi-group call keeps its `][` separators inside the child raws, so the
    // children join with no extra text. A changed group count declines to the source.
    // scanContentCall reads only the shape, so this needs no declaration set.
    if (fmt === "typst" && a.titleMode === "content-call" && typeof a.raw === "string" && Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      const groups = scanContentCall(a.raw)?.contents.length;
      if (groups > 1) {
        if (children.length !== groups || children.some(child => child.type !== "paragraph")) return a.raw;
        return a.raw.slice(0, a.bodyStart) + children.map(child => renderBlock(child, fmt)).join("") + a.raw.slice(a.bodyEnd);
      }
    }
    const body = fmt === "typst"
      ? children.map(x => renderBlock(x, fmt).trim()).join("\n")
      : joinBlocks(renderBlock, children, fmt).trim();
    if (fmt === "latex") {
      const range = a.raw ? latexEnvironment(a.raw, a.raw.match(/^\s*/)?.[0].length || 0) : null;
      let bodyStart = range?.openEnd ?? 0;
      if (a.raw?.[bodyStart] === "[") { const titleEnd = balancedGroupEnd(a.raw, bodyStart, "[", "]"); if (titleEnd != null) bodyStart = titleEnd; }
      let originalBody = range ? a.raw.slice(bodyStart, range.closeStart) : "\n";
      if (a.tail && originalBody.endsWith(a.tail)) originalBody = originalBody.slice(0, -a.tail.length);
      const labelPrefix = a.labelPrefix && originalBody.startsWith(a.labelPrefix) ? a.labelPrefix : "";
      const inner = originalBody.slice(labelPrefix.length);
      const leadingBody = inner.match(/^\s*/)?.[0] || "";
      const trailingBody = inner.match(/\s*$/)?.[0] || "";
      return `${a.leading || ""}\\begin{${a.environment}}${a.titleMode === "optional-default" && a.title === a.args ? "" : a.title ? `[${a.title}]` : ""}${labelPrefix}${leadingBody}${body}${trailingBody}${a.tail || ""}\\end{${a.environment}}${a.trailing || ""}`;
    }
    if (a.raw && Number.isInteger(a.bodyStart) && Number.isInteger(a.bodyEnd)) {
      const newline = a.raw.includes("\r\n") ? "\r\n" : "\n";
      let body = joinBlocks(renderBlock, children, fmt, newline);
      if (fmt === "typst") {
        const originalBody = a.raw.slice(a.bodyStart, a.bodyEnd);
        const leading = /^(?:\r?\n)+/.exec(originalBody)?.[0] || "";
        const removedEmptyListItem = /(?:^|\r?\n)[ \t]*[+-][ \t]+[ \t]*(?:\r?\n)*$/.test(originalBody);
        const trailing = removedEmptyListItem ? newline : /(?:\r?\n)+$/.exec(originalBody)?.[0] || "";
        body = leading + body.replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "") + trailing;
      }
      return a.raw.slice(0, a.bodyStart) + body + a.raw.slice(a.bodyEnd);
    }
    return `${a.leading || ""}#${a.environment}[${a.title || ""}][\n${body}\n]${a.trailing || ""}`;
  }
  if (n.type === "math_display" && a.raw && a.originalValue) {
    return a.raw.replace(a.originalValue, () => a.value);
  }
  if (n.type === "math_display") return a.raw && a.value === a.originalValue ? a.raw : (fmt === "latex" ? `\\begin{${a.environment || "equation"}}\n${a.value}${a.label ? `\n\\label{${a.label}}` : ""}\n\\end{${a.environment || "equation"}}` : `$\n${a.value}\n$`);
  if (n.type === "figure") {
    const caption = renderInlineChildren(children[0]?.content || [], fmt);
    if (fmt === "latex" && a.figureLayout && typeof a.raw === "string" && Array.isArray(a.captionRanges)) {
      if (a.captionRanges.length !== children.length) return a.raw;
      let result = a.raw;
      for (let index = a.captionRanges.length - 1; index >= 0; index--) {
        const range = a.captionRanges[index];
        if (!Array.isArray(range) || !Number.isInteger(range[0]) || !Number.isInteger(range[1]) || range[0] < 0 || range[1] < range[0] || range[1] > a.raw.length) return a.raw;
        result = result.slice(0, range[0]) + renderInlineChildren(children[index].content || [], fmt) + result.slice(range[1]);
      }
      return result;
    }
    if (a.raw && fmt === "latex") {
      const captions = parseLatexSubfigureCaptions(a.raw);
      if (captions) {
        if (children.length !== captions.length) throw new Error("Cannot change the number of subcaptions");
        let raw = a.raw;
        for (let i = captions.length - 1; i >= 0; i--) {
          const { from, to } = captions[i];
          raw = raw.slice(0, from) + renderInlineChildren(children[i].content || [], fmt) + raw.slice(to);
        }
        return raw;
      }
      let raw = replaceBracedCaption(a.raw, /\\caption(?:\[[^\]]*\])?\s*\{/, "{", caption + (a.labelInsideCaption ? a.labelSource || `\\label{${a.label}}` : ""));
      const range = figureNoteRange(raw);
      if (children.length > 1 && range) {
        const note = renderInlineChildren(children[1].content || [], fmt);
        raw = raw.slice(0, range.from) + note + raw.slice(range.to);
      }
      return raw;
    }
    if (a.raw && fmt === "typst") return replaceBracedCaption(a.raw, /caption:\s*\[/, "[", caption);
    return fmt === "latex" ? `\\begin{${a.environment || "figure"}}${a.options || ""}\n${a.leading || ""}\\includegraphics${a.graphicsOptions || ""}{${a.src}}\n\\caption{${caption}}${a.trailing || ""}${a.label ? `\n\\label{${a.label}}` : ""}\n\\end{${a.environment || "figure"}}` : `#figure(image("${a.src}"), caption: [${caption}])${a.label ? ` <${a.label}>` : ""}`;
  }
  if (n.type === "raw_block") return a.value;
  if (n.type === "table") return serializeTable(n, fmt, { serializeInline: child => renderInline(child, fmt), serializeRun: children => renderInlineChildren(children, fmt) }) ?? a.raw ?? "";
  if (n.type === "quarto_cell") return renderQuartoCell(n);
  // Reuse the item delimiters and indentation when editing existing list text.
  if ((n.type === "ordered_list" || n.type === "bullet_list") && a.raw) {
    if (fmt === "latex") {
      const parts = latexListParts(a.raw);
      if (parts) {
        let rendered = a.raw.slice(0, parts.items[0].start);
        const slots = parts.items, added = children.length - slots.length;
        const ownsSlot = (index, slot) => children[index].attrs?.raw === a.raw.slice(slots[slot].start, slots[slot].end);
        // Items keep their own markers when others are added or removed between them.
        const kept = Math.min(slots.length, children.length);
        let before = added ? 0 : kept, after = 0;
        while (before < kept && ownsSlot(before, before)) before++;
        while (after < kept - before && ownsSlot(children.length - 1 - after, slots.length - 1 - after)) after++;
        if (before + after < kept) {
          if (slots.some(slot => slot.label != null)) return a.raw;
          before = kept;
        }
        const newline = a.raw.includes("\r\n") ? "\r\n" : "\n";
        const beside = slots[Math.max(0, before - 1)];
        const lineStart = a.raw.lastIndexOf("\n", beside.start - 1) + 1;
        const indent = /^[ \t]*/.exec(a.raw.slice(lineStart, beside.start))[0];
        const ending = beside.trailing || newline + indent;
        const between = before === 0 || before === slots.length ? newline + indent : ending;
        for (let index = 0; index < children.length; index++) {
          const itemNode = children[index];
          if (index >= before && index < before + added) {
            // A split copies the paragraph's hidden indentation, which is not this item's text.
            const content = (itemNode.content || []).map((child, at) => renderBlock(at || child.type !== "paragraph" ? child
              : { ...child, attrs: { ...child.attrs, raw: null, leading: "" } }, fmt)).join("").replace(/(?:\r?\n[ \t]*)+$/, "");
            rendered += "\\item ";
            const guard = latexItemGuard(rendered, content);
            if (guard == null) return a.raw;
            rendered += guard + content + (before > 0 && index === before + added - 1 ? ending : between);
            continue;
          }
          const itemRange = slots[index < before ? index : index - added];
          const hasLabel = itemRange.label != null;
          const labelParagraph = hasLabel ? itemNode.content?.[0] : null;
          if (hasLabel && (labelParagraph?.type !== "paragraph" || labelParagraph.attrs?.raw !== itemRange.label)) return a.raw;
          const marker = hasLabel
            ? a.raw.slice(itemRange.start, itemRange.labelFrom) + renderBlock(labelParagraph, fmt) + a.raw.slice(itemRange.labelTo, itemRange.contentStart)
            : a.raw.slice(itemRange.start, itemRange.contentStart);
          const bodyChildren = hasLabel ? (itemNode.content || []).slice(1) : (itemNode.content || []);
          let newContent = bodyChildren.map(child => renderBlock(child, fmt)).join("");
          let trailing = itemNode.attrs?.trailing || "";
          if (added > 0 && index === before - 1) {
            newContent = newContent.replace(/(?:\r?\n[ \t]*)+$/, "");
            trailing = between;
          } else if (added < 0 && index === children.length - 1) trailing = slots.at(-1).trailing;
          // Hidden alignment stays with the marker, so a guard goes after it.
          const hidden = /^[ \t]+$/.exec(bodyChildren[0]?.attrs?.leading || "")?.[0] || "";
          const opening = newContent.startsWith(hidden) ? marker + hidden : marker;
          const text = newContent.slice(opening.length - marker.length);
          const guard = latexItemGuard(rendered + opening, text);
          if (guard == null) return a.raw;
          rendered += opening + controlWordGap(opening, text) + guard + text + trailing;
        }
        rendered += a.raw.slice(parts.closeStart);
        return rendered;
      }
    }
    const item = fmt === "latex"
      ? /(\\item(?:\[[^\]]*\])?\s*)([\s\S]*?)(?=\s*\\item\b|\s*\\end\{(?:enumerate|itemize)\}\s*$)/g
      : /^([ \t]*[+-][ \t]+)(.*?)(?=[ \t]*\r?$)/gm;
    if ([...a.raw.matchAll(item)].length === children.length) {
      let index = 0;
      return a.raw.replace(item, (_, marker) => {
        const child = children[index++];
        return marker + renderBlock(child, fmt) + (fmt === "typst" ? child.attrs?.trailing || "" : "");
      });
    }
  }
  if (n.type === "ordered_list" || n.type === "bullet_list") {
    if (fmt === "latex") {
      const environment = n.type === "ordered_list" ? "enumerate" : "itemize";
      const items = children.map(x => {
        const content = (x.content || []).map(y => renderBlock(y, fmt)).join("\n").replace(/(?:\r?\n)+$/, "");
        return `\\item ${latexItemGuard(`\\begin{${environment}}\\item `, content)}${content}`;
      });
      return `\\begin{${environment}}\n${items.join("\n")}\n\\end{${environment}}`;
    }
    const markers = [...(a.raw || "").matchAll(/^([ \t]*[+-][ \t]+)/gm)].map(match => match[1]);
    const newline = a.raw?.includes("\r\n") ? "\r\n" : "\n";
    const rendered = children.map((x, i) => {
      const marker = x.attrs?.raw || markers[i] || markers.at(-1) || (n.type === "ordered_list" ? "+ " : "- ");
      return `${marker}${x.content?.map(y => renderBlock(y, fmt)).join("\n") || ""}${fmt === "typst" ? x.attrs?.trailing || "" : ""}`;
    }).join(newline);
    if (fmt === "typst") {
      const leading = /^(?:\r?\n)+/.exec(a.raw || "")?.[0] || "";
      const trailing = /(?:\r?\n)+$/.exec(a.raw || "")?.[0] || "";
      return leading + rendered + trailing;
    }
    return rendered;
  }
  return children.map(x => renderBlock(x, fmt)).join("\n\n");
}
export function serialize(doc, format = "latex") {
  const a = doc.attrs || {};
  if (a.source != null && a.original && a.original === fingerprint(doc)) return a.source;
  let projected;
  if (["markdown", "quarto", "org"].includes(format)) projected = serializeMarkdown(doc, format);
  else {
    const metadata = (doc.content || []).find(block => block.type === "metadata_title");
    const fields = (doc.content || []).filter(block => block.type === "metadata_field");
    let prefix = a.prefix || "";
    if (metadata) {
      const value = format === "latex" ? renderInlineChildren(metadata.content || [], format) : plainInline(metadata.content || []);
      prefix = replaceMetadataTitle(prefix, format, value, metadata.attrs.originalValue);
      if (prefix == null) throw new Error("Cannot safely update metadata title");
    }
    for (const field of fields) {
      const value = plainInline(field.content || []);
      if (value !== field.attrs.originalValue) {
        prefix = format === "latex"
          ? replaceLatexMetadataField(prefix, field.attrs.fieldIndex, value)
          : replaceTypstField(prefix, field.attrs.fieldIndex, value);
        if (prefix == null) throw new Error("Cannot safely update metadata field");
      }
    }
    const nodes = (doc.content || []).filter(block => !["metadata_title", "metadata_field"].includes(block.type));
    const body = joinBlocks(renderBlock, nodes, format, a.source?.includes("\r\n") ? "\r\n" : "\n");
    projected = prefix + body + (a.suffix || "");
  }
  if (a.source == null) return projected;
  const restored = restoreComments(projectComments(a.source, format), projected);
  if (restored == null) throw new Error("Visual edit crosses protected source comments");
  return restored;
}
