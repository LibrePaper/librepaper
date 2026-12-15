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
import { Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { caretParked, createWidget, getLanguage, isExternal, resolveImagePath, revealingSelection, stepIntoBlocksPlugin } from "../visual-markup/markup.ts";
import "../visual-markup/visual-markup.css";
import { loadKatex } from "../katex.js";
import { applyNumbering, displaySources, typeset, untypeset } from "../math.js";
import { numberDisplays } from "../math-numbering.js";
import { foldLayer, foldPill, foldsAllOpen, mergeFolds, refreshFolds, showAllFolds } from "../visual/folds.js";
import { currentPaperRenderer, loadPaperRenderer } from "./renderer.js";
import { paperFormat } from "./formats.js";
import { paperStylesheet } from "./style.js";
import HOUSE_CSS from "../house-css.js";
import { flatten, paperOverlays, renderedOffset } from "./overlays.js";
import { alignText, normalizeSpace, sourcePoint } from "./align.js";
import { figureUrlFor, placeholderUrl } from "../missing-figures.js";
import { changeMarksField, setChangeMarks } from "../change-marks.js";
import { commentMarksField, setCommentMarks } from "../source-comment-marks.js";
import { INLINE_CLASSES, inlineSpecs } from "./inline.js";
import { mapKnown, recall } from "./known.js";

const refreshPaper = StateEffect.define();

// The taken ranges of a state that draws no block in place of a fold. Shared, so the fold layer's identity check sees no change.
const NO_RANGES = [];

// The known blocks of a renderer that cannot tell a pending block. Shared, as NO_RANGES is.
const NO_KNOWN = [];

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
  constructor(html, from, path, imageUrl, math = null, others = null, revision = "") {
    super();
    this.revision = revision;
    this.html = html;
    this.from = from;
    this.path = path;
    this.imageUrl = imageUrl;
    this.math = math;
    this.others = others;
    // Compared as text, so that a renumbering redraws the block.
    this.mathKey = math ? JSON.stringify([math.tex, math.keys, [...math.labels]]) : "";
  }

  eq(other) {
    return other.html === this.html && other.mathKey === this.mathKey && other.others === this.others && other.revision === this.revision;
  }

  toDOM(view) {
    const div = document.createElement("div");
    div.className = "cm-lp-paper";
    div.innerHTML = this.html;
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

function touches(ranges, block) {
  return ranges.some((range) => range.from <= block.to && range.to >= block.from);
}

// In an otherwise ordinary paragraph, show the rendered typography while keeping
// its original text editable. Only the syntax markers of inline markup are replaced.
// A stale block (its HTML is pending) is styled in place too, so the paragraph the caret left keeps its look.
function paragraphMarks(state, text, blocks, htmls, adapter, ranges, stale) {
  const marks = [];
  const paragraphs = [];
  // The paragraphs with a line break drawn as a space, and the breaks' decorations.
  const joined = [];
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
      .filter((join) => !specs.some((spec) => (spec.type === "hide" || spec.type === "widget") && spec.from < join.to && spec.to > join.from));
    const spaces = breaks.map((join) => Decoration.replace({ widget: new SpaceWidget() }).range(join.from, join.to));
    marks.push(...spaces);
    joins.push(...spaces);
    if (breaks.length) joined.push({ from: block.from, to: block.to });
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
  return { marks, paragraphs, joined, joins };
}

// A header's HTML is a title block when the renderer draws the header as one.
function isTitleBlock(html) {
  return /^\s*<header class="title-block[" ]/.test(html);
}

// `open` is the fold layer's "show all source" flag: with it, a header drawn over a preamble shows its source too.
// `known` is the previous build's known blocks (see known.js), moved through the edits since.
function build(state, path, imageUrl, adapter, project, revision = () => "", open = false, quartoResults = null, known = NO_KNOWN) {
  const renderer = currentPaperRenderer(adapter.module);
  if (!renderer) return { decorations: Decoration.none, rendered: [], gaps: new Set(), taken: NO_RANGES, open, known, layout: NO_RANGES, joined: NO_RANGES, joins: Decoration.none };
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
  if (!blocks) return { decorations: Decoration.none, rendered: [], gaps: new Set(), taken: NO_RANGES, open, known, layout: NO_RANGES, joined: NO_RANGES, joins: Decoration.none };
  // Every block the renderer draws, the selected ones too, so that numbers do not move when the caret enters an equation.
  const htmls = new Map();
  // The blocks whose HTML is pending and that are drawn with an older HTML, as source text, until the new one arrives.
  const stale = new Map();
  // The known blocks of this build; a renderer that cannot tell a pending block keeps the shared empty list.
  const nextKnown = renderer.has ? [] : NO_KNOWN;
  // The project's texts and the open path, read once: a Typst block counts what its included files number.
  const files = project ? project().texts : null;
  const openPath = path();
  for (const block of blocks) {
    if (!block.render) continue;
    let html = "";
    if (whole) {
      html = block.html ?? "";
    } else {
      try {
        const source = adapter.blockSource(text, block, blocks, files, openPath);
        const own = renderer.has ? text.slice(block.from, block.to) : "";
        if (renderer.has && !renderer.has(source)) {
          // Pending: the block keeps the HTML it was drawn with, if the text is the same or was edited into place.
          const found = recall(known, block, own);
          if (found?.current) html = found.entry.html;
          else if (found) stale.set(block, found.entry.html);
          if (found) nextKnown.push({ from: block.from, to: block.to, kind: block.kind, source: found.entry.source, html: found.entry.html });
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
      header = adapter.header(text, blocks, folds, renderer, files, openPath);
    } catch {
      header = null;
    }
  }
  if (header) htmls.set(header, header.html);
  // The blocks to lay out: the header stands in for the blocks under it.
  const layout = header ? [header, ...blocks.filter((block) => block.to < header.from || block.from > header.to)] : blocks;
  // Display math is numbered across the document as the preview numbers it, for the formats whose math is KaTeX's.
  const numbering = adapter.numbersMath ? numberBlocks(htmls) : null;
  // A parked caret (the layer just turned on) reveals nothing, as in the LaTeX layer.
  const ranges = revealingSelection(state);
  const taken = [];
  const marks = [];
  const inlineParagraphs = paragraphMarks(state, text, layout, htmls, adapter, ranges, stale);
  marks.push(...inlineParagraphs.marks);
  const rendered = [];
  for (const block of layout) {
    if (!htmls.has(block) || touches(ranges, block)) continue;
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
        widget: new PaperWidget(html, block.from, path, imageUrl, numbering?.get(block) ?? null, others, revision()),
        block: true,
      }).range(block.from, block.to),
    );
  }
  // Blank source lines between two drawn blocks would add a full line to the preview's spacing, so they are collapsed.
  // The collapsed lines are kept too: a keyboard move passes over them as if they were not there.
  const drawn = new Set(rendered);
  // Inline-styled paragraphs keep their source lines, but their separating
  // blank line is collapsed just like the gap beside a rendered block.
  for (const block of inlineParagraphs.paragraphs) drawn.add(block);
  const gaps = new Set();
  for (let i = 0; i + 1 < layout.length; i++) {
    if (!drawn.has(layout[i]) || !drawn.has(layout[i + 1])) continue;
    const last = state.doc.lineAt(layout[i + 1].from).number;
    for (let number = state.doc.lineAt(layout[i].to).number + 1; number < last; number++) {
      const line = state.doc.line(number);
      if (/^\s*$/.test(line.text) && !touches(ranges, line)) {
        marks.push(Decoration.line({ class: "cm-lp-paper-gap" }).range(line.from));
        gaps.add(line.from);
      }
    }
  }
  // The laid-out blocks and the joined paragraphs, for the vertical steps; the joins are atomic, so the caret skips them.
  const joined = inlineParagraphs.joined.length ? inlineParagraphs.joined : NO_RANGES;
  return { decorations: Decoration.set(marks, true), rendered, gaps, taken: taken.length ? taken : NO_RANGES, open, known: nextKnown, layout, joined, joins: Decoration.set(inlineParagraphs.joins, true) };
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

function stepInto(field, direction) {
  return (view) => {
    const selection = view.state.selection;
    if (selection.ranges.length !== 1 || !selection.main.empty) return false;
    const { doc } = view.state;
    // "The line" is the whole joined paragraph when the caret is in one.
    const head = selection.main.head;
    const joined = view.state.field(field).joined.find((block) => block.from <= head && head <= block.to);
    const unit = joined ?? doc.lineAt(head);
    // Inside a wrapped line, the default motion moves between its rows.
    const moved = view.moveVertically(selection.main, direction > 0);
    if (moved.head >= unit.from && moved.head <= unit.to && moved.head !== head) return false;
    const rendered = view.state.field(field).rendered;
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
  // A joined paragraph is one line for Vim's j and k: a step leaves it from its first or last line, to the block beside it.
  const unit = (state, pos) => {
    const value = state.field(field, false);
    const joined = value?.joined.find((block) => block.from <= pos && pos <= block.to);
    if (!joined) return null;
    const index = value.layout.findIndex((block) => block.from === joined.from);
    const previous = value.layout[index - 1];
    const next = value.layout[index + 1];
    return {
      from: joined.from,
      to: joined.to,
      before: previous ? state.doc.lineAt(previous.to).from : null,
      after: next ? next.from : null,
    };
  };
  return [
    caretParked,
    field,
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
    }),
    loaderFor(adapter, project),
    paperOverlays(field),
    EditorView.editorAttributes.of({
      class: dark ? "cm-lp-visual cm-lp-paper-editor lp-dark" : "cm-lp-visual cm-lp-paper-editor",
    }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const target = event.target;
        if (!(target instanceof Element)) return false;
        const div = target.closest(".cm-lp-paper");
        if (!div) return false;
        // A painted comment or tracked change answers a click as it does in the source:
        // the same click reaches the editor's handlers. The caret stays out of the block,
        // so the block stays drawn.
        const painted = target.closest("[data-lp-overlay][data-comment-id], [data-lp-overlay][data-change]");
        if (painted && div.contains(painted)) {
          event.preventDefault();
          painted.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, detail: 1 }));
          return true;
        }
        let pos;
        try {
          pos = view.posAtDOM(div);
        } catch {
          return false;
        }
        // The caret goes to the source of the character clicked; a click that cannot be placed goes to the block's start.
        const block = view.state.field(field, false)?.rendered.find((candidate) => candidate.from === pos);
        if (block) pos = clickedSourceOffset(view, block, div, event) ?? pos;
        event.preventDefault();
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
        view.focus();
        return true;
      },
    }),
    Prec.high(
      keymap.of([
        { key: "ArrowDown", run: stepInto(field, 1) },
        { key: "ArrowUp", run: stepInto(field, -1) },
      ]),
    ),
  ];
}
