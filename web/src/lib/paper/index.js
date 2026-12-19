// The visual mode of Markdown, Quarto, Org, Typst and LaTeX files.
// Each top-level block that the selection is not in is drawn as the HTML the
// renderer produces for it, styled with the preview page's own CSS. The block
// holding the selection shows its source. The text stays the document; only
// the drawing differs.
//
// A header that the renderer draws as a title block is drawn here, under its Preamble pill.
//
// Overlays (comments, tracked changes, authorship, lint underlines, remote
// carets) cannot reach inside a widget, so overlays.js paints copies into the
// rendered DOM.
import { EditorSelection, Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import "../visual-markup/languages/latex/index.ts";
import "../visual-markup/languages/typst/index.ts";
import "../visual-markup/languages/markdown/index.ts";
import "../visual-markup/languages/org/index.ts";
import "../visual-markup/view/widgets.ts";
import { getLanguage } from "../visual-markup/core/language.ts";
import { isExternal, resolveImagePath } from "../visual-markup/view/images.ts";
import { caretParked, revealingSelection } from "../visual-markup/view/reveal.ts";
import { stepIntoBlocksPlugin } from "../visual-markup/view/visual-editor.ts";
import { createWidget } from "../visual-markup/view/widget-registry.ts";
import "../visual-markup/visual-markup.css";
import { loadKatex } from "../katex.js";
import { applyNumbering, displaySources, typeset, untypeset } from "../math.js";
import { numberDisplays } from "../math-numbering.js";
import { foldLayer, foldPill, foldsAllOpen, mergeFolds, refreshFolds, showAllFolds } from "../visual/folds.js";
import { currentPaperRenderer, loadPaperRenderer } from "./renderer.js";
import { paperFormat } from "./formats.js";
import { paperStylesheet } from "./style.js";
import { startCellEdit } from "./table-cells.js";
import HOUSE_CSS from "../house-css.js";
import { flatten, paperOverlays, renderedOffset } from "./overlays.js";
import { alignText, normalizeSpace, sourcePoint } from "./align.js";
import { figureUrlFor, placeholderUrl } from "../missing-figures.js";
import { changeMarksField, setChangeMarks } from "../change-marks.js";
import { commentMarksField, setCommentMarks } from "../source-comment-marks.js";
import { INLINE_CLASSES, inlineSpecs } from "./inline.js";
import { mapKnown, recall } from "./known.js";
import { m } from "../paraglide/messages.js";

const refreshPaper = StateEffect.define();

// The taken ranges of a state that draws no block in place of a fold. Shared, so the fold layer's identity check sees no change.
const NO_RANGES = [];

// The known blocks of a renderer that cannot tell a pending block. Shared, as NO_RANGES is.
const NO_KNOWN = [];

// The blank lines of a state that draws none between blocks. Shared, as NO_RANGES is.
const NO_SPACES = new Map();

// The HTML a just-typed paragraph is styled by until its first compile lands; it is never drawn as a widget.
const EMPTY_PARAGRAPH = "<p></p>";

// A source/HTML key avoids parsing rendered HTML again for every caret move.
const objectKindCache = new Map();

const LATEX_LAYOUT = /^\\(?:end\{document\}|frontmatter|mainmatter|backmatter|newpage|clearpage|vspace\*?\{[-+]?[\d.]+(?:pt|mm|cm|in|em|ex)\})\s*$/;
const BLANK = /^\s*$/;

// Only block level rendered objects get a source overlay. Short equations and
// ordinary inline code remain part of their surrounding prose.
export function isPaperObject(kind, html, format = "", source = "") {
  if (!html || !/<(?:figure|table|svg|canvas|pre|math|img)\b|data-math-style=.display|katex-display|MathJax_Display|ltx_equation|ltx_theorem|ltx_proof|class=["'][^"']*\bmath\b/i.test(html)) return null;
  const cached = objectKindCache.get(html);
  if (cached && cached.format === format && cached.kind === kind && cached.source === source) return cached.result;
  const equationSource = /\\(?:begin\{(?:align\*?|equation\*?|gather\*?|multline\*?)\}|\[)|\$\$/.test(source);
  const equationLines = source.split("\n").map((line) => line.trim()).filter((line) => line && !/^\\(?:begin|end)\{/.test(line) && !/^(?:\\[\]]|\$\$|\$)\s*$/.test(line));
  const multilineMath = equationSource && equationLines.length > 1;
  const root = document.createElement("div");
  root.innerHTML = html;
  const has = (selector) => !!root.querySelector(selector);
  let result = null;
  if (format === "latex" && kind === "Environment") {
    // LaTeXML uses the generic ltx_theorem class for both built-in and custom
    // \newtheorem environments, so source names alone are never enough to
    // classify an object. This also keeps lists and quotes as ordinary blocks.
    const candidate = root.querySelectorAll(".ltx_proof, .ltx_theorem, .ltx_theoremgroup, .proof, .theorem, .lemma, .definition, .corollary, .proposition, .example, .remark");
    const first = [...candidate].find((element) => !element.closest("blockquote, .ltx_quote, ul, ol, .ltx_list"));
    if (first?.matches(".ltx_proof, .proof")) result = "proof";
    else if (first) result = "theorem";
  }
  const table = root.querySelector("table");
  if (!result && table && !has(".ltx_equation, .ltx_equationgroup, .katex-display, .MathJax_Display")) result = "table";
  const figure = root.querySelector("figure");
  if (!result && figure && !figure.closest("p")) result = "figure";
  const paragraph = root.querySelector(":scope > p:only-child");
  if (!result && paragraph?.querySelector("img") && !paragraph.textContent.trim()) result = "figure";
  if (!result && root.querySelector(":scope > svg, :scope > canvas")) result = "diagram";
  const displayMath = has("[data-math-style=display], .katex-display, .MathJax_Display, .ltx_equation, .ltx_equationgroup, math[display='block'], .math.display, .math-display, .typst-math-display");
  if (!result && (format === "typst" ? kind === "DisplayEquation" : multilineMath && displayMath)) result = "math";
  if (has("pre")) {
    // Quarto output cards and executable cells keep their existing interaction.
    if (has(".lp-paper-cell, .cell, .cell-output, [data-executable]")) result = null;
    else if (!result && (/```|~~~|\\begin\{verbatim\}|#\+begin_src/i.test(source) || root.querySelector("pre").textContent.includes("\n"))) result = "code";
  }
  if (objectKindCache.size >= 64) objectKindCache.clear();
  objectKindCache.set(html, { format, kind, source, result });
  return result;
}

// A blank line whose neighbours are blank too: an empty paragraph, or the room for one. The end of the text counts as blank.
function isSlot(doc, line) {
  return line.number > 1 && BLANK.test(doc.line(line.number - 1).text) && (line.number === doc.lines || BLANK.test(doc.line(line.number + 1).text));
}

// The TeX of a block's display formulas, by the HTML the block was drawn as, so a selection change does not parse every block again.
const sourcesByHtml = new Map();

function displaySourcesOf(html) {
  let sources = sourcesByHtml.get(html);
  if (!sources) {
    const template = document.createElement("template");
    template.innerHTML = html;
    sources = displaySources(template.content);
    if (sourcesByHtml.size >= 1000) sourcesByHtml.clear();
    sourcesByHtml.set(html, sources);
  }
  return sources;
}

// Numbers the display formulas of every drawn block together, so a counter runs down the document, and returns each block's share.
function numberBlocks(htmls) {
  const entries = [...htmls].map(([block, html]) => ({ block, sources: displaySourcesOf(html) }));
  const { tex, keys, labels } = numberDisplays(entries.flatMap((entry) => entry.sources));
  const shares = new Map();
  let offset = 0;
  for (const { block, sources } of entries) {
    const end = offset + sources.length;
    shares.set(block, { tex: tex.slice(offset, end), keys: keys.slice(offset, end), labels });
    offset = end;
  }
  return shares;
}

class PaperWidget extends WidgetType {
  // `others` is non-null only for a header's title block: the text its Preamble pill shows.
  constructor(html, from, path, imageUrl, math = null, others = null, revision = "", objectKind = null, selected = false) {
    super();
    this.revision = revision;
    this.html = html;
    this.from = from;
    this.path = path;
    this.imageUrl = imageUrl;
    this.math = math;
    this.others = others;
    this.objectKind = objectKind;
    this.selected = selected;
    // Compared as text, so that a renumbering redraws the block.
    this.mathKey = math ? JSON.stringify([math.tex, math.keys, [...math.labels]]) : "";
  }

  eq(other) {
    return other.html === this.html && other.mathKey === this.mathKey && other.others === this.others && other.revision === this.revision && other.objectKind === this.objectKind && other.selected === this.selected;
  }

  toDOM(view) {
    const div = document.createElement("div");
    div.className = "cm-lp-paper";
    div.innerHTML = this.html;
    if (this.objectKind) {
      div.classList.add("cm-lp-paper-object");
      if (this.selected) div.classList.add("cm-lp-paper-object-selected");
      div.dataset.lpObjectKind = this.objectKind;
    }
    const paragraph = div.querySelector(":scope > p:only-child");
    const figure = div.querySelector("figure") || (paragraph?.querySelector("img") && !paragraph.textContent.trim());
    if (figure) div.classList.add("cm-lp-paper-has-figure");
    if (this.objectKind && view.state.facet(EditorView.editable) && !view.state.readOnly) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "cm-lp-figure-edit";
      edit.textContent = m.common_edit();
      edit.setAttribute("aria-label", m.index_edit_in_source());
      div.append(edit);
    }
    // The numbers go in before KaTeX is here, so a link to an equation reads its number at once.
    const numbering = this.math ? applyNumbering(div, document, this.math, { ids: false }) : null;

    if (untypeset(div).length) {
      loadKatex()
        .then((katex) => typeset(katex, untypeset(div), numbering))
        .catch(() => {});
    }

    if (this.imageUrl) {
      for (const img of div.querySelectorAll("img")) {
        const src = img.getAttribute("src");
        if (!src || isExternal(src)) continue;
        const resolved = resolveImagePath("/" + this.path(), src).replace(/^\/+/, "");
        // A figure that is neither a project file nor in the last run is drawn as a placeholder.
        Promise.resolve(this.imageUrl(resolved))
          .then((url) => {
            img.src = url || placeholderUrl(resolved);
          })
          .catch(() => {
            img.src = placeholderUrl(resolved);
          });
      }
    }

    div.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
    });
    // A title block with other header lines comes under the Preamble pill that stands for them.
    if (!this.others) return div;
    const wrapper = document.createElement("div");
    wrapper.className = "cm-lp-paper-header";
    wrapper.append(foldPill(view, { kind: "preamble", detail: this.others }), div);
    return wrapper;
  }

  ignoreEvent() {
    return false;
  }

  get estimatedHeight() {
    return -1;
  }
}

// A line break inside a LaTeX paragraph, drawn as a space so the line can wrap there.
class SpaceWidget extends WidgetType {
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-lp-paper-join";
    span.textContent = " ";
    return span;
  }

  eq() {
    return true;
  }

  ignoreEvent() {
    return false;
  }
}

class HeadingPrefixWidget extends WidgetType {
  constructor(text) { super(); this.text = text; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-lp-paper-heading-prefix";
    span.textContent = this.text;
    return span;
  }
  eq(other) { return other.text === this.text; }
}

function touches(ranges, block) {
  return ranges.some((range) => range.from <= block.to && range.to >= block.from);
}

// Headings stay as source so their words and native delimiters remain directly
// editable, and the line gets the same hierarchy as the rendered heading.
function headingSource(text, block, language) {
  const source = text.slice(block.from, block.to);
  let match;
  if (language === "markdown") {
    match = /^( {0,3})(#{1,6})(?:[ \t]+|$)/.exec(source);
    if (match) return { level: match[2].length, from: block.from, to: block.from + match[0].length };
    return null;
  }
  if (language === "org") {
    match = /^(\*{1,6})[ \t]+/.exec(source);
    return match ? { level: match[1].length, from: block.from, to: block.from + match[0].length } : null;
  }
  if (language === "typst") {
    match = /^(={1,6})[ \t]+/.exec(source);
    return match ? { level: match[1].length, from: block.from, to: block.from + match[0].length } : null;
  }
  if (language === "latex") {
    match = /^\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?(?![A-Za-z])(?:\[[^\]]*\])?\s*\{/.exec(source);
    if (!match) return null;
    const level = { part: 1, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }[match[1]];
    let depth = 1;
    let close = -1;
    for (let i = match[0].length; i < source.length; i++) {
      if (source[i] === "\\") { i++; continue; }
      if (source[i] === "{") depth++;
      else if (source[i] === "}" && --depth === 0) { close = i; break; }
    }
    return { level, delimiters: [{ from: block.from, to: block.from + match[0].length }, ...(close >= 0 ? [{ from: block.from + close, to: block.from + close + 1 }] : [])] };
  }
  return null;
}

// In an otherwise ordinary paragraph, show the rendered typography while keeping
// its original text editable. Only the syntax markers of inline markup are replaced.
// A stale block (its HTML is pending) is styled in place too, so the paragraph the caret left keeps its look.
function paragraphMarks(state, text, blocks, htmls, adapter, ranges, stale) {
  const marks = [];
  const paragraphs = [];
  // The breaks' decorations.
  const joins = [];
  // The language's tokenizer, and the context its inline widgets (math) are made with.
  const language = getLanguage(adapter.module);
  // A replacement would also conceal comments and tracked changes on the markup.
  const annotated = (token) => {
    let found = false;
    for (const field of [commentMarksField, changeMarksField]) {
      state.field(field, false)?.between(token.from, token.to, () => {
        found = true;
        return false;
      });
    }
    return found;
  };
  for (const block of blocks) {
    if (!(touches(ranges, block) || stale.has(block)) || !adapter.loneParagraph.test(htmls.get(block) || stale.get(block) || "")) continue;
    // The format may know better than the HTML whether the block is a paragraph of its own.
    if (adapter.paragraphOnly && !adapter.paragraphOnly(text, block)) continue;
    // Only this paragraph is tokenized. Inline markup does not cross a paragraph
    // boundary, so the slice tokenizes the same as the whole document would for
    // it. The one exception is a Markdown reference link `[text][ref]`, which is
    // still recognised as a link without its definition, so nothing changes for it.
    const slice = text.slice(block.from, block.to);
    const found = language?.tokenize(slice);
    if (!found) continue;
    paragraphs.push(block);
    // Tokens come back in slice coordinates; the callbacks shift them to document offsets.
    const specs = inlineSpecs(found, adapter.module, { from: 0, to: slice.length }, {
      revealed: (token) => touches(ranges, { from: token.from + block.from, to: token.to + block.from }),
      annotated: (token) => annotated({ from: token.from + block.from, to: token.to + block.from }),
      text: slice,
      offset: block.from,
    });
    // A line break is drawn as a space, unless a hidden or widget range of this paragraph covers it.
    const breaks = (adapter.joins?.(slice) ?? [])
      .map(({ from, to }) => ({ from: from + block.from, to: to + block.from }))
      // A caret strictly inside a break is never inside its replaced range: the break ends at the caret.
      .map((join) => {
        const head = state.selection.ranges.find((range) => range.head > join.from && range.head < join.to)?.head;
        return head === undefined ? join : { from: join.from, to: head };
      })
      .filter((join) => !specs.some((spec) => (spec.type === "hide" || spec.type === "widget") && spec.from < join.to && spec.to > join.from));
    const spaces = breaks.map((join) => Decoration.replace({ widget: new SpaceWidget() }).range(join.from, join.to));
    marks.push(...spaces);
    joins.push(...spaces);
    // The paragraph's last visual line starts at the source line where its last join ends, walking back over joined lines.
    const doc = state.doc;
    const firstLine = doc.lineAt(block.from).number;
    let last = doc.lineAt(block.to);
    while (last.number > firstLine && breaks.some((join) => doc.lineAt(join.to).number === last.number)) last = doc.line(last.number - 1);
    marks.push(Decoration.line({ class: "cm-lp-paper-paragraph-end" }).range(last.from));
    for (const spec of specs) {
      if (spec.type === "hide") marks.push(Decoration.replace({}).range(spec.from, spec.to));
      else if (spec.type === "widget") {
        const widget = createWidget("math", { token: spec.token, source: slice, state, language });
        if (widget) marks.push(Decoration.replace({ widget }).range(spec.from, spec.to));
      } else marks.push(Decoration.mark({ class: INLINE_CLASSES[spec.kind] }).range(spec.from, spec.to));
    }
  }
  return { marks, paragraphs, joins };
}

// A header's HTML is a title block when the renderer draws the header as one.
function isTitleBlock(html) {
  return /^\s*<header class="title-block[" ]/.test(html);
}

// `open` is the fold layer's "show all source" flag: with it, a header drawn over a preamble shows its source too.
// `known` is the previous build's known blocks (see known.js), moved through the edits since.
function build(state, path, imageUrl, adapter, project, revision = () => "", open = false, quartoResults = null, known = NO_KNOWN) {
  const renderer = currentPaperRenderer(adapter.module);
  if (!renderer) return { decorations: Decoration.none, rendered: [], objects: NO_RANGES, gaps: new Set(), spaces: NO_SPACES, taken: NO_RANGES, open, known, layout: NO_RANGES, styled: NO_RANGES, joins: Decoration.none };
  // A renderer that compiles in the project (Typst, LaTeX) is told which one before it draws.
  if (project && renderer.setProject) renderer.setProject(project());
  const text = state.doc.toString();
  // The whole document rendered at once when the format can; null falls back to drawing each block alone.
  let whole = null;
  if (adapter.renderedBlocks) {
    try {
      whole = adapter.renderedBlocks(text, renderer, path(), { quartoResults: quartoResults?.(path()) ?? null });
    } catch {
      whole = null;
    }
  }
  const blocks = whole ?? adapter.splitBlocks(text);
  if (!blocks) return { decorations: Decoration.none, rendered: [], objects: NO_RANGES, gaps: new Set(), spaces: NO_SPACES, taken: NO_RANGES, open, known, layout: NO_RANGES, styled: NO_RANGES, joins: Decoration.none };
  // Every block the renderer draws, the selected ones too, so that numbers do not move when the caret enters an equation.
  const htmls = new Map();
  // The blocks whose HTML is pending and that are drawn with an older HTML, as source text, until the new one arrives.
  const stale = new Map();
  // The known blocks of this build; a renderer that cannot tell a pending block keeps the shared empty list.
  const nextKnown = renderer.has || adapter.deferBlocks ? [] : NO_KNOWN;
  // A parked caret (the layer just turned on) reveals nothing, as in the LaTeX layer.
  const ranges = revealingSelection(state);
  // The project's texts and the open path, read once: a Typst block counts what its included files number.
  const files = project ? project().texts : null;
  const openPath = path();
  const deferred = !whole && known.length > 0 && adapter.deferBlocks?.(text, renderer, openPath);
  for (const block of blocks) {
    if (!block.render) continue;
    let html = "";
    if (whole) {
      html = block.html ?? "";
      if (adapter.deferBlocks && html) nextKnown.push({ from: block.from, to: block.to, kind: block.kind, source: text.slice(block.from, block.to), html });
    } else {
      try {
        const source = deferred ? null : adapter.blockSource(text, block, blocks, files, openPath);
        const own = deferred || renderer.has ? text.slice(block.from, block.to) : "";
        if (deferred || (renderer.has && !renderer.has(source))) {
          // Pending: the block keeps the HTML it was drawn with, if the text is the same or was edited into place.
          const found = recall(known, block, own);
          if (found?.current) html = found.entry.html;
          else if (found) stale.set(block, found.entry.html);
          if (found) nextKnown.push({ from: block.from, to: block.to, kind: block.kind, source: found.entry.source, html: found.entry.html });
          else if (block.kind === "Paragraph" && touches(ranges, block) && adapter.plainParagraph?.(own)) {
            // A paragraph just typed has no entry: it is styled as one now, so it does not shift when its compile lands.
            stale.set(block, EMPTY_PARAGRAPH);
            nextKnown.push({ from: block.from, to: block.to, kind: block.kind, source: null, html: EMPTY_PARAGRAPH });
          }
        } else {
          html = renderer.render(source);
          // A template frames every block it is replayed in front of; the frame is drawn once, as the header.
          const prefix = adapter.framePrefix ? adapter.framePrefix(text, block, blocks, files, openPath) : null;
          if (prefix !== null && renderer.unframe) html = renderer.unframe(html, prefix);
          if (renderer.has && html) nextKnown.push({ from: block.from, to: block.to, kind: block.kind, source: own, html });
        }
      } catch {
        continue;
      }
    }
    htmls.set(block, html);
  }
  // The folds are found from the text here, not read from the fold layer, because the fold layer reads this layer's taken ranges.
  const folds = mergeFolds(text, adapter.folds(text));
  // A format whose header is not a block of its own (Typst: what the template writes before the body) offers it here.
  let header = null;
  if (adapter.header && !open) {
    try {
      header = adapter.header(text, blocks, folds, renderer, files, openPath, deferred);
    } catch {
      header = null;
    }
  }
  if (header) htmls.set(header, header.html);
  // The blocks to lay out: the header stands in for the blocks under it.
  const layout = header ? [header, ...blocks.filter((block) => block.to < header.from || block.from > header.to)] : blocks;
  // Display math is numbered across the document as the preview numbers it, for the formats whose math is KaTeX's.
  const numbering = adapter.numbersMath ? numberBlocks(htmls) : null;
  const objectKinds = new Map();
  for (const block of layout) {
    const html = htmls.get(block) || "";
    const source = text.slice(block.from, block.to);
    const objectKind = isPaperObject(block.kind, html, adapter.module, source);
    if (objectKind) objectKinds.set(block, objectKind);
  }
  const taken = [];
  const marks = [];
  const inlineParagraphs = paragraphMarks(state, text, objectKinds.size ? layout.filter(block => !objectKinds.has(block)) : layout, htmls, adapter, ranges, stale);
  marks.push(...inlineParagraphs.marks);
  const rendered = [];
  const gaps = new Set();
  const activeHeadings = new Set();
  for (const block of layout) {
    // Standalone Typst vertical spacing is source while selected, and a zero-
    // height line otherwise. This removes implementation spacing without
    // disturbing edits made directly to the command.
    if (adapter.module === "typst" && block.kind === "Layout" && !open) {
      const line = state.doc.lineAt(block.from);
      if (!touches(ranges, line)) {
        marks.push(Decoration.line({ class: "cm-lp-paper-gap" }).range(line.from));
        gaps.add(line.from);
      }
      continue;
    }
    // Layout commands stay editable in source mode, or when selected.
    if (adapter.module === "latex" && !open && text[block.from] === "\\" && (block.kind === "End" || block.kind === "Paragraph")) {
      const line = state.doc.lineAt(block.from);
      if ((block.kind === "End" || block.to === line.to) && LATEX_LAYOUT.test(line.text) && !touches(ranges, line)) {
        marks.push(Decoration.line({ class: "cm-lp-paper-gap" }).range(line.from));
        gaps.add(line.from);
        continue;
      }
    }
    if (!htmls.has(block)) continue;
    if (touches(ranges, block)) {
      const objectKind = objectKinds.get(block);
      if (objectKind && objectKind !== "code") {
        rendered.push(block);
        marks.push(Decoration.replace({
          widget: new PaperWidget(htmls.get(block), block.from, path, imageUrl, numbering?.get(block) ?? null, null, revision(), objectKind, true),
          block: true,
        }).range(block.from, block.to));
        continue;
      }
      const heading = headingSource(text, block, adapter.module);
      if (!heading) continue;
      activeHeadings.add(block);
      const line = state.doc.lineAt(block.from);
      const html = document.createElement("div");
      html.innerHTML = htmls.get(block) || stale.get(block) || "";
      const renderedHeading = html.querySelector("h1,h2,h3,h4,h5,h6");
      const level = Number(renderedHeading?.tagName.slice(1)) || heading.level;
      const classes = ["cm-lp-paper-heading", `cm-lp-paper-heading-${level}`];
      if (adapter.module === "latex") classes.push(`cm-lp-paper-latex-heading-level-${heading.level}`);
      marks.push(Decoration.line({ class: classes.join(" ") }).range(line.from));
      // Keep renderer supplied numbering or other heading prefix when the source is shown.
      const sectionNumber = html.querySelector(".section-number, [data-number], .header-section-number, .ltx_tag");
      const number = sectionNumber?.getAttribute("data-number") || sectionNumber?.textContent?.trim();
      if (number) {
        marks.push(Decoration.widget({ widget: new HeadingPrefixWidget(number), side: -1 }).range(block.from));
      }
      for (const delimiter of heading.delimiters ?? [{ from: heading.from, to: heading.to }]) {
        marks.push(Decoration.mark({
          class: `cm-lp-paper-heading-delimiter${adapter.module === "latex" ? " cm-lp-paper-latex-heading-delimiter" : ""}`,
        }).range(delimiter.from, delimiter.to));
      }
      continue;
    }
    const html = htmls.get(block);
    if (!html.trim()) continue;
    // A block that overlaps a fold stays source, unless it is a header's title block: that one is drawn under its pill.
    // The fold layer draws what this layer does not take.
    const overlapping = folds.filter((fold) => block.from <= fold.to && block.to >= fold.from);
    let others = null;
    if (overlapping.length) {
      const [fold] = overlapping;
      const header =
        !open &&
        overlapping.length === 1 &&
        fold.kind === "preamble" &&
        block.from <= fold.from &&
        fold.to <= block.to &&
        isTitleBlock(html);
      if (!header) continue;
      others = fold.others ?? "";
      taken.push({ from: block.from, to: block.to });
    }
    rendered.push(block);
    marks.push(
      Decoration.replace({
        widget: new PaperWidget(html, block.from, path, imageUrl, numbering?.get(block) ?? null, others, revision(), objectKinds.get(block) ?? null, false),
        block: true,
      }).range(block.from, block.to),
    );
  }
  // Blank source lines between two drawn blocks would add a full line to the preview's spacing, so they are collapsed.
  // The collapsed lines are kept too: a keyboard move passes over them as if they were not there.
  // `spaces` has every such line, the one the caret is on too, with the blocks around it.
  // The caret's line is a slot (an empty paragraph, full height) or only a separator, which takes no height.
  const drawn = new Set(rendered);
  if (adapter.module === "typst") for (const block of layout) {
    if (block.kind === "Layout" && gaps.has(block.from)) drawn.add(block);
  }
  for (const block of activeHeadings) drawn.add(block);
  // Inline-styled paragraphs keep their source lines, but their separating
  // blank line is collapsed just like the gap beside a rendered block.
  for (const block of inlineParagraphs.paragraphs) drawn.add(block);
  const spaces = new Map();
  for (let i = 0; i < layout.length; i++) {
    if (!drawn.has(layout[i])) continue;
    // After the last drawn block comes an undrawn block (the end of the document) or nothing.
    const next = layout[i + 1] ?? null;
    const between = next !== null && drawn.has(next);
    const lines = [];
    const last = next ? state.doc.lineAt(next.from).number : state.doc.lines + 1;
    for (let number = state.doc.lineAt(layout[i].to).number + 1; number < last; number++) {
      const line = state.doc.line(number);
      if (BLANK.test(line.text)) lines.push(line);
    }
    // Lines that stay at their height there, unless the caret is on an empty paragraph among them: the lines before it collapse.
    const slot = between ? null : lines.find((line) => touches(ranges, line) && isSlot(state.doc, line));
    for (const line of lines) {
      spaces.set(line.from, { before: layout[i], after: next });
      const caret = touches(ranges, line);
      if (between ? !caret : slot && line.number < slot.number) {
        marks.push(Decoration.line({ class: "cm-lp-paper-gap" }).range(line.from));
        gaps.add(line.from);
      } else if (caret && isSlot(state.doc, line)) marks.push(Decoration.line({ class: "cm-lp-paper-paragraph-end" }).range(line.from));
      else if (caret && between) marks.push(Decoration.line({ class: "cm-lp-paper-gap-caret" }).range(line.from));
    }
  }
  // The laid-out blocks and the styled paragraphs of a format with joins, for the vertical steps; the joins are atomic, so the caret skips them.
  const styled = adapter.joins && inlineParagraphs.paragraphs.length ? inlineParagraphs.paragraphs : NO_RANGES;
  const objects = rendered.filter((block) => objectKinds.has(block) && objectKinds.get(block) !== "code").map(({ from, to }) => ({ from, to }));
  return { decorations: Decoration.set(marks, true), rendered, objects, gaps, spaces, taken: taken.length ? taken : NO_RANGES, open, known: nextKnown, layout, styled, joins: Decoration.set(inlineParagraphs.joins, true) };
}

function paperField(path, imageUrl, adapter, project, revision, quartoResults) {
  return StateField.define({
    create: (state) => build(state, path, imageUrl, adapter, project, revision, foldsAllOpen(state), quartoResults, []),
    update(value, transaction) {
      // The show-all flag lives in its own field, so reading it here does not cycle
      // through the fold layer, which reads this field's taken ranges.
      const toggled = transaction.effects.some((effect) => effect.is(showAllFolds));
      const open = foldsAllOpen(transaction.state);
      if (
        toggled ||
        transaction.docChanged ||
        transaction.selection ||
        transaction.effects.some((effect) => effect.is(refreshPaper) || effect.is(setChangeMarks) || effect.is(setCommentMarks))
      ) {
        const known = transaction.docChanged ? mapKnown(value.known, (pos, assoc) => transaction.changes.mapPos(pos, assoc)) : value.known;
        return build(transaction.state, path, imageUrl, adapter, project, revision, open, quartoResults, known);
      }
      return value;
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });
}

function objectEnterPlugin(field, editSource) {
  return ViewPlugin.fromClass(class {
    constructor(view) {
      this.view = view;
      this.onKeyDown = (event) => {
        if (event.target !== view.contentDOM || event.isComposing) return;
        if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.altKey || !view.state.selection.main.empty) return;
        const pos = view.state.selection.main.head;
        const object = view.state.field(field, false)?.objects.find(({ from, to }) => from <= pos && pos <= to);
        if (!object) return;
        const div = [...view.dom.querySelectorAll(".cm-lp-paper-object")].find((candidate) => {
          try { return view.posAtDOM(candidate) === object.from; } catch { return false; }
        });
        if (!(div instanceof HTMLElement)) return;
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        editSource(view, div);
      };
      view.dom.addEventListener("keydown", this.onKeyDown, true);
    }
    destroy() {
      this.view.dom.removeEventListener("keydown", this.onKeyDown, true);
    }
  });
}

// Loads the renderer and the format's syntax tree once per view, injects the page CSS once per document, and redraws.
function loaderFor(adapter, project) {
  return ViewPlugin.define((view) => {
    // The images and packages the project needs arrive after the first draw; each arrival redraws.
    const prepare = () => {
      const renderer = currentPaperRenderer(adapter.module);
      if (!project || !renderer || !adapter.prepare) return;
      try {
        adapter.prepare(view.state.doc.toString(), renderer, project(), () => {
          if (!plugin.destroyed) view.dispatch({ effects: refreshPaper.of(null) });
        });
      } catch {
        // The view keeps showing source for what cannot be prepared.
      }
    };
    const plugin = {
      destroyed: false,
      destroy() { plugin.destroyed = true; },
      update(update) {
        if (update.docChanged) prepare();
      },
    };
    // The page stylesheet is the app's house style, which every format shares,
    // whichever renderer draws this file.
    Promise.all([loadPaperRenderer(adapter.module), adapter.ready()])
      .then(([renderer]) => {
        if (plugin.destroyed) return;
        if (!document.head.querySelector("style[data-librepaper-paper]")) {
          const style = document.createElement("style");
          style.setAttribute("data-librepaper-paper", "");
          style.textContent = paperStylesheet(HOUSE_CSS);
          document.head.appendChild(style);
        }
        // A format whose output the house stylesheet does not cover brings its own rules, injected once per id.
        const extra = adapter.headStyle?.(renderer) ?? null;
        if (extra && !document.head.querySelector(`style[data-librepaper-paper-${extra.id}]`)) {
          const style = document.createElement("style");
          style.setAttribute(`data-librepaper-paper-${extra.id}`, "");
          style.textContent = extra.css;
          document.head.appendChild(style);
        }
        prepare();
        view.dispatch({ effects: [refreshPaper.of(null), refreshFolds.of(null)] });
      })
      .catch(() => {});
    return plugin;
  });
}

// The source offset of the character a click landed on in a drawn block, or null when the click is not on its text.
function clickedSourceOffset(view, block, div, event) {
  try {
    let node;
    let offset;
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    if (caret) ({ offsetNode: node, offset } = caret);
    else {
      const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
      if (!range) return null;
      ({ startContainer: node, startOffset: offset } = range);
    }
    if (!node || !div.contains(node)) return null;
    const index = renderedOffset(div, node, offset);
    if (index === null) return null;
    const map = alignText(normalizeSpace(view.state.sliceDoc(block.from, block.to)), normalizeSpace(flatten(div).text));
    if (!map) return null;
    const at = sourcePoint(map, index);
    return at === null ? null : block.from + at;
  } catch {
    return null;
  }
}

// The source position a press at `point` on a drawn block means: the character clicked, or the block's start when that cannot be placed.
function blockPosition(view, field, div, point) {
  let pos;
  try {
    pos = view.posAtDOM(div);
  } catch {
    return null;
  }
  const block = view.state.field(field, false)?.rendered.find((candidate) => candidate.from === pos);
  return block ? clickedSourceOffset(view, block, div, point) ?? pos : pos;
}

// The column is centred, so a press beside it lands on the scroller, not on the content: it would drop the focus, or put the caret on a blank line.
// The content's own padding beside a drawn block is part of that margin.
// The press is answered as if it were just inside the column, at the same height.
function marginClicks(field) {
  return ViewPlugin.define((view) => {
    const onDown = (event) => {
      const scroller = view.scrollDOM;
      const inContent = event.target === view.contentDOM;
      if ((event.target !== scroller && !inContent) || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const box = scroller.getBoundingClientRect();
      if (event.clientX - box.left - scroller.clientLeft >= scroller.clientWidth || event.clientY - box.top - scroller.clientTop >= scroller.clientHeight) return;
      const column = view.contentDOM.getBoundingClientRect();
      const padding = getComputedStyle(view.contentDOM);
      const x = Math.min(Math.max(event.clientX, column.left + parseFloat(padding.paddingLeft) + 1), column.right - parseFloat(padding.paddingRight) - 1);
      if (inContent && x === event.clientX) return;
      const y = event.clientY;
      const div = document.elementFromPoint(x, y)?.closest(".cm-lp-paper");
      // Beside source text the editor places the caret itself, and a drag from there selects.
      if (inContent && !div) return;
      let pos;
      // The side of a soft wrap the press is on: the end of one row and the start of the next are one position.
      let assoc = 0;
      if (div) {
        // The block's text is not under the point at the column's edge, so the caret goes into the block first and the height is read on its source rows.
        let start = null;
        try {
          start = view.posAtDOM(div);
        } catch {
          // The block is gone; the press is left alone.
        }
        const block = view.state.field(field, false)?.rendered.find((candidate) => candidate.from === start);
        if (!block) return;
        const offset = y - div.getBoundingClientRect().top;
        view.dispatch({ selection: { anchor: block.from }, userEvent: "select.pointer" });
        // Reading a position measures the source rows just drawn, which the heights below need.
        view.coordsAtPos(block.from);
        const top = view.documentTop + view.lineBlockAt(block.from).top * view.scaleY;
        ({ pos, assoc } = view.posAndSideAtCoords({ x, y: top + offset }, false));
        pos = Math.min(Math.max(pos, block.from), block.to);
      } else ({ pos, assoc } = view.posAndSideAtCoords({ x, y }, false));
      const space = view.state.field(field, false)?.spaces.get(view.state.doc.lineAt(pos).from);
      if (space) pos = !space.after || pos - space.before.to <= space.after.from - pos ? space.before.to : space.after.from;
      event.preventDefault();
      // The press is answered here, before the editor's own handler on the content.
      event.stopPropagation();
      view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(pos, assoc)]), scrollIntoView: true, userEvent: "select.pointer" });
      view.focus();
    };
    view.scrollDOM.addEventListener("mousedown", onDown, true);
    return { destroy: () => view.scrollDOM.removeEventListener("mousedown", onDown, true) };
  });
}

// Enter, Backspace and Delete at the edges of a paragraph: Enter opens an empty line of its own between blank lines,
// and Backspace and Delete take the blank lines away again, or close a paragraph up with the block beside it.
function paragraphKeys(field) {
  // The state's one empty caret in a writable document, with the field's value; else null and the key is left to the others.
  const context = (view) => {
    const { state } = view;
    const { selection } = state;
    if (state.readOnly || selection.ranges.length !== 1 || !selection.main.empty) return null;
    const value = state.field(field, false);
    return value ? { state, doc: state.doc, head: selection.main.head, value } : null;
  };
  const apply = (view, changes, anchor, userEvent) => {
    view.dispatch({ changes, selection: { anchor }, scrollIntoView: true, userEvent });
    return true;
  };
  // The blank lines between a paragraph and the block beside it become one line break, or one blank line when the block is not a paragraph.
  const closeUp = (state, from, to, other, userEvent, view, anchor) => {
    const blanks = state.doc.lineAt(to).number - state.doc.lineAt(from).number - 1;
    const nl = state.lineBreak;
    if (other.kind === "Paragraph") return apply(view, { from, to, insert: nl }, anchor(nl.length), userEvent);
    if (blanks > 1) return apply(view, { from, to, insert: nl + nl }, anchor(nl.length * 2), userEvent);
    return false;
  };
  return [
    {
      key: "Enter",
      run(view) {
        const c = context(view);
        if (!c) return false;
        const { state, doc, head, value } = c;
        const nl = state.lineBreak;
        const line = doc.lineAt(head);
        if (value.spaces.has(line.from)) {
          // A slot is an empty paragraph already: a second Enter changes nothing.
          if (isSlot(doc, line)) return true;
          // A separator becomes a slot.
          const changes = [];
          let anchor = line.from;
          if (line.number > 1 && !BLANK.test(doc.line(line.number - 1).text)) {
            changes.push({ from: line.from, insert: nl });
            anchor += nl.length;
          }
          if (line.number < doc.lines && !BLANK.test(doc.line(line.number + 1).text)) changes.push({ from: line.to, insert: nl });
          return apply(view, changes, anchor, "input.type");
        }
        const block = value.layout.find((candidate) => candidate.kind === "Paragraph" && candidate.from <= head && head <= candidate.to);
        if (!block || !BLANK.test(doc.sliceString(head, block.to))) return false;
        // A blank line before and after the new line: the one after is already there unless the next line is text.
        const last = doc.lineAt(block.to);
        const next = last.number < doc.lines ? doc.line(last.number + 1) : null;
        return apply(view, { from: block.to, insert: nl.repeat(next && !BLANK.test(next.text) ? 3 : 2) }, block.to + nl.length * 2, "input.type");
      },
    },
    {
      key: "Backspace",
      run(view) {
        const c = context(view);
        if (!c) return false;
        const { state, doc, head, value } = c;
        const line = doc.lineAt(head);
        // A slot goes, and one blank line with it: back to the end of the block before.
        if (value.spaces.has(line.from) && isSlot(doc, line) && line.number > 2) {
          const from = doc.line(line.number - 2).to;
          return apply(view, { from, to: line.to }, from, "delete.backward");
        }
        const block = value.layout.find((candidate) => candidate.kind === "Paragraph" && candidate.from === head);
        if (!block || line.number < 2) return false;
        const space = value.spaces.get(doc.line(line.number - 1).from);
        if (!space || space.after !== block) return false;
        return closeUp(state, space.before.to, block.from, space.before, "delete.backward", view, (length) => space.before.to + length);
      },
    },
    {
      key: "Delete",
      run(view) {
        const c = context(view);
        if (!c) return false;
        const { state, doc, head, value } = c;
        const block = value.layout.find((candidate) => candidate.kind === "Paragraph" && candidate.to === head);
        const last = doc.lineAt(head);
        if (!block || last.number >= doc.lines) return false;
        const space = value.spaces.get(doc.line(last.number + 1).from);
        if (!space?.after || space.before !== block) return false;
        return closeUp(state, block.to, space.after.from, space.after, "delete.forward", view, () => head);
      },
    },
  ];
}

function stepInto(field, direction) {
  return (view) => {
    const selection = view.state.selection;
    if (selection.ranges.length !== 1 || !selection.main.empty) return false;
    const { doc } = view.state;
    // "The line" is the whole styled paragraph when the caret is in one.
    const head = selection.main.head;
    const value = view.state.field(field);
    const object = value.objects?.find((block) => block.from <= head && head <= block.to);
    const styled = value.styled.find((block) => block.from <= head && head <= block.to);
    const unit = object ?? styled ?? doc.lineAt(head);
    // Inside a wrapped line, the default motion moves between its rows.
    const moved = view.moveVertically(selection.main, direction > 0);
    if (!object && moved.head >= unit.from && moved.head <= unit.to && moved.head !== head) return false;
    const rendered = value.rendered;
    if (direction > 0) {
      const end = doc.lineAt(unit.to);
      if (end.number >= doc.lines) return false;
      const next = doc.line(end.number + 1);
      const block = rendered.find((candidate) => candidate.from === next.from);
      if (!block) return false;
      view.dispatch({ selection: { anchor: block.from }, scrollIntoView: true });
      return true;
    }
    const start = doc.lineAt(unit.from);
    if (start.number <= 1) return false;
    const previous = doc.line(start.number - 1);
    const block = rendered.find((candidate) => candidate.to === previous.to);
    if (!block) return false;
    view.dispatch({ selection: { anchor: doc.lineAt(block.to).from }, scrollIntoView: true });
    return true;
  };
}

/// The paper visual layer for a Markdown or Org file. `format` names the file's format ("markdown" or "org").
/// `path` returns the open file's project path (no leading slash).
/// `imageUrl(path)` resolves a project path to a URL for an <img>, or null; it may be async.
/// `project()` returns `{ main, texts, assets, assetUrl }` for a format that compiles in the project (Typst):
/// `main` the open file's path, `texts` every project text by path, `assets` each asset path to a version,
/// `assetUrl(path)` a fetchable URL for an asset or null.
/// `resultsFiles()` returns the files of the last run (or null): a figure that is not a project file is drawn from them, and one that is in neither is drawn as a placeholder.
/// `resultsRevision()` names the last run's results; a widget drawn for another revision is drawn again.
/// `quartoResults(path)` returns the saved results of the last run of the file at `path` (`{ cells, inlines, note }`), or null; a Quarto file's cell outputs are drawn under their cards.
/// `dark` puts `lp-dark` on the editor, which the house stylesheet answers.
/// `openInclude(name)` opens the file a fold's include names; without it the include fold has no button.
/// The paper field finds the folds from the text and says which ones it draws (its taken ranges); the fold layer leaves those ranges alone.
export function paperVisual({ format = "markdown", path = () => "", imageUrl = null, resultsFiles = null, resultsRevision = () => "", quartoResults = null, dark = false, project = null, openInclude = null } = {}) {
  const adapter = paperFormat(format);
  if (!adapter) return [];
  const figureUrl = imageUrl || resultsFiles ? (/** @type {string} */ file) => figureUrlFor(imageUrl ?? (() => null), resultsFiles, file) : null;
  const field = paperField(path, figureUrl, adapter, project, resultsRevision, quartoResults);
  // Selection is kept on the rendered figure so the first click does not move
  // the source selection and replace the drawing with markup.
  let activeFigureEdit = null;
  const editFigureSource = (view, div) => {
    if (!view.state.facet(EditorView.editable) || view.state.readOnly) return;
    let start;
    try {
      start = view.posAtDOM(div);
    } catch {
      return;
    }
    const block = view.state.field(field, false)?.rendered.find((candidate) => candidate.from === start);
    if (!block) return;
    const original = view.state.sliceDoc(block.from, block.to);
    const originalDocument = view.state.doc;
    const dialog = document.createElement("dialog");
    dialog.className = "cm-lp-figure-source-dialog";
    const kind = div.dataset.lpObjectKind || "figure";
    const label = ({ figure: m.common_figure, table: m.common_table, diagram: m.common_diagram, math: m.common_math, code: m.common_listing, theorem: m.insert_theorem, proof: m.insert_proof })[kind]();
    dialog.setAttribute("aria-label", label);
    const form = document.createElement("form");
    form.className = "cm-lp-figure-source-form";
    const textarea = document.createElement("textarea");
    textarea.className = "cm-lp-figure-source-editor";
    textarea.dataset.lpObjectSource = kind;
    if (kind === "code") textarea.classList.add("cm-lp-code-source-dialog");
    textarea.setAttribute("aria-label", label);
    textarea.spellcheck = false;
    textarea.value = original;
    const actions = document.createElement("div");
    actions.className = "cm-lp-figure-source-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = m.common_cancel();
    const apply = document.createElement("button");
    apply.type = "submit";
    apply.textContent = m.common_save();
    const changed = document.createElement("p");
    changed.className = "cm-lp-figure-source-changed";
    changed.textContent = m.common_item_changed({ path: label });
    changed.hidden = true;
    activeFigureEdit = { document: originalDocument, apply, changed };
    actions.append(cancel, apply);
    form.append(textarea, changed, actions);
    dialog.append(form);
    document.body.append(dialog);
    const clean = () => {
      dialog.removeEventListener("close", clean);
      activeFigureEdit = null;
      view.focus();
      dialog.remove();
    };
    dialog.addEventListener("close", clean);
    cancel.addEventListener("click", () => dialog.close());
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!view.state.facet(EditorView.editable) || view.state.readOnly) return;
      if (view.state.doc !== originalDocument) {
        apply.disabled = true;
        changed.hidden = false;
        return;
      }
      view.dispatch({ changes: { from: block.from, to: block.to, insert: textarea.value }, userEvent: "input" });
      dialog.close();
    });
    dialog.showModal();
    textarea.focus();
  };
  // A styled paragraph of a format with joins is one line for the step keys: a step leaves it from its first or last row, to the block beside it.
  const unit = (state, pos) => {
    const value = state.field(field, false);
    const object = value?.objects?.find((block) => block.from <= pos && pos <= block.to);
    const paragraph = value?.styled.find((block) => block.from <= pos && pos <= block.to);
    const block = object ?? paragraph;
    if (!block) return null;
    const index = value.layout.findIndex((candidate) => candidate.from === block.from || candidate.from <= block.from && block.from <= candidate.to);
    const previous = value.layout[index - 1];
    const next = value.layout[index + 1];
    return {
      from: block.from,
      to: block.to,
      before: previous ? { from: previous.from, to: previous.to } : null,
      after: next ? { from: next.from, to: next.to } : null,
      atomic: Boolean(object),
    };
  };
  // A step that lands on a blank line between two blocks goes on into the block beside it.
  const gap = (state, pos, forward) => {
    const space = state.field(field, false)?.spaces.get(state.doc.lineAt(pos).from);
    const block = space && (forward ? space.after : space.before);
    return block ? { from: block.from, to: block.to } : null;
  };
  return [
    caretParked,
    field,
    objectEnterPlugin(field, editFigureSource),
    EditorView.updateListener.of((update) => {
      if (!activeFigureEdit) return;
      if (update.state.doc !== activeFigureEdit.document) {
        activeFigureEdit.apply.disabled = true;
        activeFigureEdit.changed.hidden = false;
      }
      if (update.state.readOnly) activeFigureEdit.apply.disabled = true;
    }),
    EditorView.atomicRanges.of((view) => view.state.field(field, false)?.joins ?? Decoration.none),
    ...foldLayer(adapter.folds, { openInclude, taken: (state) => state.field(field, false)?.taken ?? NO_RANGES }),
    // Vim's j and k bypass the keymap below; this puts the caret on the first line of a skipped block.
    // A line counts as unseen when it is a collapsed gap before or after the move, or when it was drawn as part of a block before the move.
    stepIntoBlocksPlugin({
      hidden: (state, line, before) =>
        state.field(field).gaps.has(line.from) ||
        before.field(field).gaps.has(line.from) ||
        before.field(field).rendered.some((block) => block.from <= line.from && line.from <= block.to),
      unit,
      gap,
    }),
    marginClicks(field),
    loaderFor(adapter, project),
    paperOverlays(field),
    EditorView.editorAttributes.of({
      class: `cm-lp-visual cm-lp-paper-editor${adapter.module === "typst" ? " cm-lp-paper-typst" : ""}${dark ? " lp-dark" : ""}`,
    }),
    EditorView.domEventHandlers({
      beforeinput(event, view) {
        if (!(event instanceof InputEvent) || !/^(?:insert|delete)/.test(event.inputType) || !view.state.selection.main.empty) return false;
        const pos = view.state.selection.main.head;
        if (!view.state.field(field, false)?.objects.some((object) => object.from <= pos && pos <= object.to)) return false;
        event.preventDefault();
        return true;
      },
      click(event, view) {
        const target = event.target;
        if (!(target instanceof Element)) return false;
        const button = target.closest(".cm-lp-paper-object .cm-lp-figure-edit");
        if (!button) return false;
        const div = button.closest(".cm-lp-paper");
        if (!(div instanceof HTMLElement)) return false;
        event.preventDefault();
        editFigureSource(view, div);
        return true;
      },
      mousedown(event, view) {
        const target = event.target;
        if (!(target instanceof Element)) return false;
        if (target.closest(".cm-lp-figure-edit")) {
          event.preventDefault();
          return true;
        }
        const div = target.closest(".cm-lp-paper");
        if (!(div instanceof HTMLElement)) return false;
        let block = null;
        try {
          const start = view.posAtDOM(div);
          block = view.state.field(field, false)?.rendered.find((candidate) => candidate.from === start) ?? null;
        } catch { /* A detached widget has no source block. */ }
        if (block && div.dataset.lpObjectKind === "table" && startCellEdit(view, div, target, adapter.module, block)) return true;
        // A painted comment or tracked change answers a click as it does in the source:
        // the same click reaches the editor's handlers. The caret stays out of the block,
        // so the block stays drawn.
        const painted = target.closest("[data-lp-overlay][data-comment-id], [data-lp-overlay][data-change]");
        if (painted && div.contains(painted)) {
          event.preventDefault();
          painted.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, detail: 1 }));
          return true;
        }
        // Include the whitespace around a standalone figure in its hit area.
        if (div.classList.contains("cm-lp-paper-object") && div.dataset.lpObjectKind !== "code" && div instanceof HTMLElement) {
          event.preventDefault();
          if (event.detail > 1) {
            editFigureSource(view, div);
          } else if (document.activeElement !== div) {
            div.tabIndex = -1;
            div.classList.add("cm-lp-paper-object-selected");
            if (div.dataset.lpObjectKind === "figure") div.classList.add("cm-lp-paper-figure-selected");
            // Handle keys on the object before the editor acts on its previous caret.
            const onKey = (key) => {
              key.stopPropagation();
              if (key.key === "Tab" || key.ctrlKey || key.metaKey) return;
              key.preventDefault();
              if (key.key === "Enter") editFigureSource(view, div);
              else if (key.key === "Escape") view.focus();
              else if (key.key.startsWith("Arrow") || key.key === "j" || key.key === "k") {
                const start = view.posAtDOM(div);
                const layout = view.state.field(field).layout;
                const index = layout.findIndex((block) => block.from === start);
                const forward = key.key === "ArrowDown" || key.key === "ArrowRight" || key.key === "j";
                const next = layout[index + (forward ? 1 : -1)];
                if (next) {
                  view.dispatch({ selection: { anchor: forward ? next.from : next.to }, scrollIntoView: true });
                  view.focus();
                }
              }
            };
            div.addEventListener("keydown", onKey);
            div.addEventListener("blur", () => {
              div.classList.remove("cm-lp-paper-object-selected", "cm-lp-paper-figure-selected");
              div.removeEventListener("keydown", onKey);
            }, { once: true });
            div.focus({ preventScroll: true });
          }
          return true;
        }
        const pos = blockPosition(view, field, div, event);
        if (pos === null) return false;
        event.preventDefault();
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
        view.focus();
        return true;
      },
    }),
    Prec.high(
      keymap.of([
        { key: "Backspace", run(view) {
          const { from, to } = view.state.selection.main;
          return from === to && !!view.state.field(field, false)?.objects.some((object) => object.from <= from && from <= object.to);
        } },
        { key: "Delete", run(view) {
          const { from, to } = view.state.selection.main;
          return from === to && !!view.state.field(field, false)?.objects.some((object) => object.from <= from && from <= object.to);
        } },
        { key: "ArrowDown", run: stepInto(field, 1) },
        { key: "ArrowUp", run: stepInto(field, -1) },
        ...(adapter.joins ? paragraphKeys(field) : []),
      ]),
    ),
  ];
}
