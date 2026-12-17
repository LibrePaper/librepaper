import { graphemeSelection, foldedSearchText, snapCaret } from "./caret-boundary.js";
import { projectComments } from "./comments.js";
import { iconElement } from "../icons.js";
import katex from "katex";
import "katex/dist/katex.min.css";
import "./editor.css";
import "./tables.css";
import "./cells.css";
import "./frame-controls.css";
import "./blockquote.css";
import "./styles.css";
import "./callouts.css";
import { Schema } from "prosemirror-model";
import { Mapping } from "prosemirror-transform";
import { EditorState, NodeSelection, Selection, TextSelection, Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { undo, redo, history, closeHistory } from "prosemirror-history";
import { baseKeymap, toggleMark, setBlockType } from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import { wrapInList, liftListItem, sinkListItem } from "prosemirror-schema-list";
import { typstRectFigure, parse, serialize, nodeSpecs, markSpecs } from "./core.js";
import { typstFigureShape } from "./typst-figure-shape.js";
import { createPositionMap } from "./positions.js";
import { planTransaction } from "./planner.js";
import { blockCommand, dropEmptiedRows, emptyRowAt, leaveWaiting, outsideTitle, paragraphKeys, resumePending, splitPendingDrop, waitAgain, withdrawPending } from "./paragraphs.js";
import { tableNavigationPlugin } from "./tables.js";
import { htmlTablePlugin } from "./markdown-html-table.js";
import { visualVim } from "./vim.js";
import { figureWidth } from "./figure-width.js";
import { resolvePath } from "../completion/paths.js";
import DOMPurify from "dompurify";
import { createPreviews } from "./previews.js";
import { createReviewPlugin, updateReview, keepsMappedComments } from "./review.js";
import { parseQuartoCell, renderQuartoCell } from "./cells.js";
import { createQuartoCellIntegration } from "./cell-integration.js";
import { isCompleteTypstFigure } from "./typst-figure.js";
import { captureEditorContext, createFrameAction, hasFigureAt, nestedFigureOwner, replaceTypstContainerTitle, restoreEditorContext } from "./frame-controls.js";
import { latexHeadingCommandForLevel } from "./headings.js";
import { nativeCitation } from "./citations.js";
import { createSnapshotCache } from "./snapshot.js";
import { visibleClipboardText } from "./clipboard.js";
import { scanInlineCode } from "./inline-scanner.js";
import { toggleStyle } from "./style-toggle.js";
import { createCompositionBuffer, mapCompositionPosition, rebaseCompositionChanges } from "./composition.js";
import { fillsBlankList, transactionChangesContextDefinition, mapSourceOffset, applyProjectionUpdate, keptPlace, sameTextLayout, sourceChangeBetween } from "./context-reconcile.js";
import { addsDocumentName } from "./quarto-metadata-nested.js";
import { blankParagraphAt, blankParagraphPadding, exposeBlankParagraphs, keepBlankParagraph, pendingBlankStays } from "./blank-paragraphs.js";
import { emptyDivDepth, placeEmptyDivs, touchesEmptyDiv } from "./empty-div.js";
import { exposeCommittedTableSpaces } from "./table-spaces.js";
import { exposeCommittedItemSpaces } from "./latex-item-text.js";
import { exposeCommittedUrls } from "./typst-urls.js";
import { refreshOriginal } from "./native.js";
import { latexSourceSnapshot } from "./latex-item-spaces.js";
import { splitItem } from "./latex-item-label.js";
import { leaveListPlan, resumeAfterList } from "./leave-list.js";

const effectsImage = new URL("./effects.svg", import.meta.url).href;
const expressionAttr = attrs => ["expression", "value", "tex", "source"].find(key => key in attrs);
const footnoteReference = node => node?.type?.name === "literal" && ["markdown", "quarto"].includes(node.attrs.format) && /^\[\^[^\]\r\n]+\]$/.test(node.attrs.raw || "");
const footnoteDefinition = node => node?.type?.name === "paragraph" && /^\[\^[^\]\r\n]+\]:/.test(node.attrs?.leading || "");

function keepPositionVisible(view, pos, margin = 24, centerIfClipped = false) {
  const scroller = view.dom.closest(".pm-app-scroll");
  if (!scroller) return;
  try {
    const bounds = scroller.getBoundingClientRect();
    const caret = view.coordsAtPos(pos);
    const top = bounds.top + margin;
    const bottom = bounds.bottom - margin;
    if (centerIfClipped) {
      const place = view.state.doc.resolve(pos);
      const block = place.depth ? view.nodeDOM(place.before()) : null;
      const box = block instanceof HTMLElement ? block.getBoundingClientRect() : null;
      const target = box && box.height <= bottom - top ? box : caret;
      if (target.top < top || target.bottom > bottom) {
        scroller.scrollTop += (target.top + target.bottom - top - bottom) / 2;
      }
    } else if (caret.top < top) scroller.scrollTop -= top - caret.top;
    else if (caret.bottom > bottom) scroller.scrollTop += caret.bottom - bottom;
  } catch { /* The position may be an opaque atom boundary without DOM coordinates. */ }
}

function labelsFor(labels) {
  return {
    document: labels.document ?? "",
    editMath: labels.editMath ?? "",
    apply: labels.apply ?? "",
    delete: labels.delete ?? "",
    cancel: labels.cancel ?? "",
    discard: labels.discard ?? "",
    editCitation: labels.editCitation ?? "",
    editSource: labels.editSource ?? "",
    figure: labels.figure ?? "",
    containerTitle: labels.containerTitle ?? "",
    card: labels.card ?? "",
    cellFenceOptions: labels.cellFenceOptions ?? "",
    cellOptions: labels.cellOptions ?? "",
    cellSource: labels.cellSource ?? "",
    cellOutput: labels.cellOutput ?? "",
    staleOutput: labels.staleOutput ?? "",
  };
}

function mathNodeView({ node, view, getPos, label, actionLabel = label, display = false, open, typstRenderer }) {
  const dom = document.createElement(display ? "div" : "span");
  const content = display ? document.createElement("div") : dom;
  dom.className = display ? "pm-display-math-frame" : "pm-atom pm-math";
  content.className = display ? "pm-atom pm-display-math" : dom.className;
  content.setAttribute("role", "button");
  content.setAttribute("tabindex", "0");
  content.setAttribute("aria-label", label);
  content.title = label;
  let current = node;
  let renderRevision = 0;

  const render = () => {
    const attr = expressionAttr(current.attrs);
    let source = attr ? String(current.attrs[attr] ?? "") : "";
    if (display && current.attrs.format === "latex") source = source.replace(/\\label\s*\{[^{}]*\}/g, "");
    // Keep the localized action name stable for keyboard and voice controls.
    // Its AX description supplies the expression that the action operates on.
    const commentFormat = current.attrs.format === "typst" ? "typst" : "latex";
    const expression = projectComments(source, commentFormat).text.replace(/\s+/g, " ").trim();
    if (expression) content.setAttribute("aria-description", expression);
    else content.removeAttribute("aria-description");
    if (current.attrs.format === "typst") {
      const revision = ++renderRevision;
      if (!content.querySelector("math")) content.textContent = source;
      typstRenderer?.().then(renderer => {
        if (revision !== renderRevision || current.attrs.format !== "typst" || view.isDestroyed) return;
        if (!renderer) { content.textContent = source; return; }
        try {
          const formula = display ? `$\n${source}\n$` : `$${source}$`;
          const html = renderer.render(formula);
          if (!html) { content.textContent = source; return; }
          const clean = DOMPurify.sanitize(html, { USE_PROFILES: { mathMl: true } });
          const template = document.createElement("template");
          template.innerHTML = clean;
          const math = template.content.querySelector("math");
          content.replaceChildren(math || source);
        } catch { content.textContent = source; }
      });
      return;
    }
    content.replaceChildren();
    try {
      const rendered = katex.renderToString(String(source ?? ""), {
        displayMode: display,
        throwOnError: false,
        strict: "ignore",
        trust: false,
        output: "html",
      });
      const template = document.createElement("template");
      template.innerHTML = rendered;
      content.append(template.content);
    } catch {
      content.textContent = String(source ?? "");
    }
  };
  render();
  const select = (edit = true) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const context = captureEditorContext(view);
    const tr = view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos));
    view.dispatch(tr);
    view.focus();
    if (edit) open?.(context);
  };
  if (display) dom.append(createFrameAction(actionLabel, () => select()), content);
  content.addEventListener("click", event => { event.preventDefault(); select(); });
  content.addEventListener("keydown", event => {
    if (event instanceof KeyboardEvent && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); select(); }
  });
  return {
    dom,
    update(next) {
      if (next.type !== current.type) return false;
      const previousSource = String(current.attrs[expressionAttr(current.attrs)] ?? "");
      const previousFormat = current.attrs.format;
      const nextSource = String(next.attrs[expressionAttr(next.attrs)] ?? "");
      current = next;
      if (previousSource !== nextSource || next.attrs.format !== previousFormat) render();
      return true;
    },
    selectNode() { dom.classList.add("ProseMirror-selectednode"); },
    deselectNode() { dom.classList.remove("ProseMirror-selectednode"); },
    ignoreMutation: () => true,
  };
}

function atomNodeView({ node, view, getPos, label, className, open }) {
  const block = node.type.name === "raw_block";
  const hasCaption = block && node.childCount > 0;
  const dom = document.createElement(block ? "div" : "span");
  const content = block ? document.createElement("div") : dom;
  const contentDOM = hasCaption ? document.createElement("div") : null;
  dom.className = block ? "pm-raw-frame" : `pm-atom ${className}`;
  if (block) content.className = `pm-atom ${className} pm-raw-block`;
  if (block) content.contentEditable = "false";
  if (contentDOM) {
    contentDOM.className = "pm-raw-caption";
  }
  const updateLatexPresentation = n => {
    if (!block || n.attrs.format !== "latex") return;
    const maketitle = /^\\maketitle\s*$/.test(String(n.attrs.value ?? "").trim());
    dom.classList.toggle("pm-latex-maketitle", maketitle);
  };
  updateLatexPresentation(node);
  content.setAttribute("role", "button");
  content.setAttribute("tabindex", "0");
  content.setAttribute("aria-label", label);
  const sourceOf = n => {
    const raw = String(n.attrs.key ?? n.attrs.label ?? n.attrs.value ?? n.attrs.source ?? "");
    if (n.type.name === "literal") {
      const footnote = /^\[\^([^\]\r\n]+)\]$/.exec(String(n.attrs.raw ?? raw));
      content.classList.toggle("pm-footnote-reference", Boolean(footnote));
      return footnote ? footnote[1] : raw;
    }
    if (n.type.name === "citation" && n.attrs.format === "typst") return `@${n.attrs.value}${n.attrs.locator ? `[${n.attrs.locator}]` : ""}`;
    if (n.type.name === "raw_inline" && ["latex", "typst"].includes(n.attrs.format)) {
      const span = scanInlineCode(raw, n.attrs.format).find(item => item.from === 0 && item.to === raw.length);
      content.classList.toggle("pm-inline-code", Boolean(span?.code));
      return span?.visible ?? raw;
    }
    if (n.type.name !== "raw_inline" || !["markdown", "quarto"].includes(n.attrs.format)) return raw;
    const span = /^(`+)(?!`)([\s\S]+?)\1$/.exec(raw);
    content.classList.toggle("pm-inline-code", Boolean(span));
    if (!span) return raw;
    const literal = span[2].replace(/\r?\n/g, " ");
    return literal.trim() && literal.startsWith(" ") && literal.endsWith(" ") ? literal.slice(1, -1) : literal;
  };
  const fallback = document.createElement(block ? "pre" : "span");
  if (block) fallback.className = "pm-raw-source";
  fallback.textContent = sourceOf(node);
  content.append(fallback);
  content.title = label;
  const select = () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const context = captureEditorContext(view);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    view.focus();
    open(context);
  };
  if (block) {
    const action = createFrameAction(label, select);
    action.contentEditable = "false";
    dom.append(action, content, ...(contentDOM ? [contentDOM] : []));
  }
  content.addEventListener("click", event => { event.preventDefault(); select(); });
  content.addEventListener("keydown", event => {
    if (event instanceof KeyboardEvent && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); select(); }
  });
  return {
    dom,
    ...(contentDOM ? { contentDOM } : {}),
    update(next) {
      if (next.type !== node.type || Boolean(block && next.childCount) !== hasCaption) return false;
      node = next;
      updateLatexPresentation(next);
      const value = sourceOf(next);
      if (fallback.textContent !== value) fallback.textContent = value;
      return true;
    },
    ...(contentDOM ? {
      stopEvent: event => !contentDOM.contains(event.target),
      ignoreMutation: mutation => !contentDOM.contains(mutation.target),
    } : { ignoreMutation: () => true }),
  };
}

/** @returns {import("prosemirror-view").NodeView | null} */
function footnoteDefinitionNodeView({ node, view, getPos, label, open }) {
  if (!footnoteDefinition(node)) return null;
  const dom = document.createElement("div");
  dom.className = "pm-footnote-definition";
  const contentDOM = document.createElement("p");
  contentDOM.className = "pm-footnote-definition-content";
  const action = createFrameAction(label, () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const context = captureEditorContext(view);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    view.focus();
    open(context);
  });
  const marker = document.createElement("sup");
  marker.contentEditable = "false";
  marker.textContent = node.attrs.leading.trim().slice(2, -2);
  dom.append(action, marker, contentDOM);
  return { dom, contentDOM, update: next => footnoteDefinition(next) && next.attrs.leading === node.attrs.leading };
}

function figureNodeView({ node, view, getPos, label, actionLabel, imageUrl, openFrame }) {
  const dom = document.createElement("figure");
  dom.className = `pm-figure${node.attrs.figureLayout ? ` pm-figure-${node.attrs.figureLayout}` : ""}`;
  if (node.attrs.figureLayout === "wrapfigure-left" || node.attrs.figureLayout === "wrapfigure-right") {
    dom.style.width = String(node.attrs.wrapWidth || "");
  }
  const imageSource = String(node.attrs.src ?? "");
  const imageSources = Array.isArray(node.attrs.images) && node.attrs.images.length ? node.attrs.images.map(String) : imageSource ? [imageSource] : [];
  const columnWidths = Array.isArray(node.attrs.columnWidths) ? node.attrs.columnWidths.map(String) : [];
  const imageWidths = Array.isArray(node.attrs.imageWidths) ? node.attrs.imageWidths.map(String) : [];
  const images = [];
  const gallery = node.attrs.figureLayout ? document.createElement("div") : dom;
  if (node.attrs.figureLayout) {
    gallery.className = "pm-figure-images";
    const columns = columnWidths.length === imageSources.length && columnWidths.every(width => /^\d+(?:\.\d+)?%$/.test(width))
      ? columnWidths.map(width => `minmax(0, ${width})`).join(" ") : `repeat(${imageSources.length}, minmax(0, 1fr))`;
    gallery.style.gridTemplateColumns = columns;
  }
  for (const [index, source] of imageSources.entries()) {
    const cell = node.attrs.figureLayout ? document.createElement("div") : null;
    if (cell) cell.className = "pm-figure-image-cell";
    const resolvedUrl = imageUrl ? imageUrl(source) : (["effects.svg", "./effects.svg"].includes(source) ? effectsImage : null);
    if (resolvedUrl) {
      const image = document.createElement("img");
      Promise.resolve(resolvedUrl).then(url => {
        if (url) image.src = url;
        else image.alt = source;
      }).catch(() => { image.alt = source; });
      image.alt = "";
      image.draggable = false;
      image.style.width = node.attrs.figureLayout ? (imageWidths[index] || "100%") : figureWidth(node.attrs);
      image.addEventListener("click", event => {
        event.preventDefault();
        const pos = getPos();
        if (typeof pos === "number") view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
      });
      images.push(image);
      (cell || gallery).append(image);
    } else {
      const placeholder = document.createElement("span");
      placeholder.className = "pm-figure-placeholder";
      placeholder.textContent = source;
      images.push(placeholder);
      (cell || gallery).append(placeholder);
    }
    if (cell) gallery.append(cell);
  }
  if (node.attrs.figureLayout) dom.append(gallery);
  if (!imageSources.length && node.attrs.format === "typst") {
    // Draw only bounded numeric shape literals. Arbitrary Typst remains source
    // content; this path never evaluates user code.
    const shape = typstFigureShape(String(node.attrs.raw ?? ""));
    if (shape) {
      const graphic = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      graphic.classList.add("pm-typst-figure-shape", `pm-typst-shape-${shape.kind}`);
      graphic.setAttribute("aria-hidden", "true");
      if (shape.kind === "circle") {
        graphic.setAttribute("viewBox", "0 0 100 100");
        graphic.style.width = `${shape.radius.amount * 2}${shape.radius.unit}`;
        graphic.style.height = `${shape.radius.amount * 2}${shape.radius.unit}`;
        const circle = document.createElementNS(graphic.namespaceURI, "circle");
        circle.setAttribute("cx", "50");
        circle.setAttribute("cy", "50");
        circle.setAttribute("r", "46");
        graphic.append(circle);
      } else {
        graphic.setAttribute("viewBox", shape.height ? "0 0 100 100" : "0 0 160 100");
        graphic.setAttribute("preserveAspectRatio", "none");
        graphic.style.width = shape.width.css;
        if (shape.height) graphic.style.height = shape.height.css;
        const rect = document.createElementNS(graphic.namespaceURI, "rect");
        rect.setAttribute("x", "0");
        rect.setAttribute("y", "0");
        rect.setAttribute("width", shape.height ? "100" : "160");
        rect.setAttribute("height", "100");
        graphic.append(rect);
      }
      dom.append(graphic);
    } else {
      // Retain the prior source-placeholder behavior for literal rectangle
      // bodies that the shape renderer intentionally does not interpret.
      const rect = typstRectFigure.exec(String(node.attrs.raw ?? ""));
      if (rect) {
        const placeholder = document.createElement("span");
        placeholder.className = "pm-figure-placeholder";
        placeholder.textContent = rect[1];
        dom.append(placeholder);
      }
    }
  }
  const contentDOM = document.createElement("figcaption");
  contentDOM.className = "pm-caption";
  if (node.attrs.figureLayout) contentDOM.style.gridTemplateColumns = gallery.style.gridTemplateColumns;
  if (["multiple-minipage", "subcaptionbox", "subfloat"].includes(node.attrs.figureLayout) && (node.attrs.captionRanges?.length || 0) === imageSources.length + 1) {
    contentDOM.dataset.mainCaption = "true";
  }
  dom.setAttribute("aria-label", label);
  dom.append(createFrameAction(actionLabel, () => openFrame?.(getPos())), contentDOM);
  return {
    dom,
    contentDOM,
    ignoreMutation: mutation => mutation.type === "attributes" && images.includes(mutation.target),
    update(next) {
      const nextImages = Array.isArray(next.attrs.images) && next.attrs.images.length ? next.attrs.images.map(String) : next.attrs.src ? [String(next.attrs.src)] : [];
      const nextColumnWidths = Array.isArray(next.attrs.columnWidths) ? next.attrs.columnWidths.map(String) : [];
      const nextImageWidths = Array.isArray(next.attrs.imageWidths) ? next.attrs.imageWidths.map(String) : [];
      if (next.type !== node.type || String(next.attrs.src ?? "") !== imageSource || next.attrs.figureLayout !== node.attrs.figureLayout ||
          String(next.attrs.wrapWidth ?? "") !== String(node.attrs.wrapWidth ?? "") ||
          nextImages.join("\0") !== imageSources.join("\0") || nextColumnWidths.join("\0") !== columnWidths.join("\0") ||
          nextImageWidths.join("\0") !== imageWidths.join("\0")) return false;
      if (!imageSource && next.attrs.raw !== node.attrs.raw) return false;
      for (const image of images) if (image instanceof HTMLImageElement && !next.attrs.figureLayout) image.style.width = figureWidth(next.attrs);
      return true;
    },
  };
}

function tableNodeView({ node, view, getPos, actionLabel, openFrame }) {
  const pos = getPos();
  if (typeof pos !== "number") return null;
  const $pos = view.state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const parent = $pos.node(depth);
    if (parent.type.name === "container" && ["figure", "table", "table*", "threeparttable", "longtable"].includes(parent.attrs.environment)) return null;
  }
  const dom = document.createElement("div");
  dom.className = "pm-table-frame";
  const table = document.createElement("table");
  table.className = node.attrs.environment === "typst-grid" ? "pm-table-grid pm-layout-grid" : "pm-table-grid";
  if (node.attrs.environment === "typst-grid") table.setAttribute("role", "presentation");
  const updateSpacing = attrs => {
    if (attrs.latexArrayStretch) table.style.setProperty("--pm-array-stretch", attrs.latexArrayStretch);
    else table.style.removeProperty("--pm-array-stretch");
    if (attrs.latexTabColSep) table.style.setProperty("--pm-tab-col-sep", attrs.latexTabColSep);
    else table.style.removeProperty("--pm-tab-col-sep");
  };
  updateSpacing(node.attrs);
  const body = document.createElement("tbody");
  table.append(body);
  dom.append(createFrameAction(actionLabel, () => openFrame?.(getPos())), table);
  return { dom, contentDOM: body, update: next => {
    if (next.type !== node.type || next.attrs.raw !== node.attrs.raw) return false;
    updateSpacing(next.attrs);
    return true;
  } };
}

function containerNodeView({ node, view, getPos, label, cardLabel = "", actionLabel, format, openFrame }) {
  const dom = document.createElement("section");
  dom.className = "pm-container";
  const title = document.createElement("input");
  title.className = "pm-container-title";
  const sourceFrameTitle = format === "latex" && ["frame", "letter", "frontmatter", "questions", "parts", "choices", "oneparchoices", "solution", "IEEEkeywords", "cventry", "tcolorbox", "mdframed", "fullwidth", "table", "table*", "threeparttable", "longtable"].includes(node.attrs.environment);
  title.type = "text";
  title.value = String(node.attrs.title ?? "");
  let titleBaseRaw = node.attrs.raw;
  title.addEventListener("focus", () => { titleBaseRaw = node.attrs.raw; });
  title.setAttribute("aria-label", node.attrs.environment);
  title.placeholder = node.attrs.environment;
  title.hidden = sourceFrameTitle || ["none", "content-call"].includes(node.attrs.titleMode) || format === "quarto" || format === "typst" && node.attrs.environment === "block" && !node.attrs.title;
  title.addEventListener("input", () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const current = view.state.doc.nodeAt(pos);
    if (!current || current.type !== node.type || current.attrs.raw !== titleBaseRaw) { title.setAttribute("aria-invalid", "true"); return; }
    const updatedRaw = format === "typst" ? replaceTypstContainerTitle(current.attrs.raw || "", current.attrs, title.value) : null;
    if (format === "typst" && !updatedRaw) { title.setAttribute("aria-invalid", "true"); return; }
    const attrs = { ...current.attrs, title: title.value, ...(updatedRaw || {}) };
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, attrs));
    titleBaseRaw = view.state.doc.nodeAt(pos)?.attrs.raw;
    title.removeAttribute("aria-invalid");
  });
  const contentDOM = document.createElement("div");
  contentDOM.className = "pm-container-body";
  const heading = document.createElement("div");
  heading.className = "pm-env-heading";
  heading.contentEditable = "false";
  const frameAction = createFrameAction(actionLabel, () => openFrame?.(getPos()));
  const kind = document.createElement("span");
  const callout = format === "quarto" && node.attrs.environment.startsWith("callout-");
  dom.classList.toggle("pm-callout", callout);
  kind.textContent = callout ? node.attrs.environment.slice("callout-".length) : node.attrs.environment;
  heading.append(frameAction, kind, title);
  dom.append(heading, contentDOM);
  if (format === "typst" && node.attrs.environment === "quote" && ["typst-quote-attribution", "typst-quote-label"].includes(node.attrs.titleMode)) {
    const attribution = document.createElement("div");
    attribution.className = "pm-typst-quote-attribution";
    attribution.append(title);
    dom.append(attribution);
  }
  const updateLayout = current => {
    const environment = String(current.attrs.environment || "");
    const latexLayout = format === "latex" && environment.startsWith("latex-layout-");
    const latexAbstract = format === "latex" && environment === "abstract";
    const quartoLayout = format === "quarto" && environment === "quarto-layout" &&
      (Number.isInteger(current.attrs.layoutNrow) || Array.isArray(current.attrs.layoutArray));
    const descriptionList = (format === "markdown" || format === "quarto") && environment === "markdown-description-list";
    const layout = environment === "native-div" || descriptionList || quartoLayout || format === "typst" && (["align", "block", "columns", "par", "quote", "figure", "scope", "rect", "typst-subfigures-grid"].includes(environment) || environment.startsWith("typst-list-") || environment.startsWith("typst-geometry-"));
    const quoteAttribution = format === "typst" && environment === "quote" && ["typst-quote-attribution", "typst-quote-label"].includes(current.attrs.titleMode);
    const quartoStructure = format === "quarto" && environment.startsWith("quarto-");
    dom.className = `pm-container${latexLayout ? ` pm-latex-layout pm-${environment}` : ""}${latexAbstract ? " pm-latex-abstract" : ""}${layout && format === "typst" ? ` pm-typst-layout pm-typst-${environment}` : ""}${descriptionList ? " pm-markdown-description-list" : ""}${quartoStructure ? ` pm-${environment}` : ""}`;
    dom.dataset.env = environment;
    if (quartoLayout && Number.isInteger(current.attrs.layoutNrow)) {
      dom.dataset.layoutNrow = String(current.attrs.layoutNrow);
      dom.style.setProperty("--pm-quarto-layout-rows", String(current.attrs.layoutNrow));
    } else {
      delete dom.dataset.layoutNrow;
      dom.style.removeProperty("--pm-quarto-layout-rows");
    }
    if (quartoLayout && Array.isArray(current.attrs.layoutArray)) dom.dataset.layoutArray = current.attrs.layoutArray.map(row => row.length).join("-");
    else delete dom.dataset.layoutArray;
    if (format === "quarto" && environment === "quarto-table" && Number.isInteger(current.attrs.layoutNcol) && current.attrs.layoutNcol > 1) {
      dom.dataset.layoutNcol = String(current.attrs.layoutNcol);
    } else delete dom.dataset.layoutNcol;
    if (format === "latex" && ["cventry", "tcolorbox", "mdframed", "fullwidth"].includes(environment)) kind.textContent = String(current.attrs.title || environment);
    if (format === "quarto" && environment === "quarto-card") {
      // The card title is display-only: the header and the hidden input show it, never the raw environment name.
      const text = String(current.attrs.title || cardLabel);
      kind.textContent = text;
      title.setAttribute("aria-label", text);
      title.placeholder = text;
    }
    heading.hidden = layout || latexLayout;
    if ((layout || latexLayout) && frameAction.parentNode === heading) dom.insertBefore(frameAction, heading);
    else if (!layout && !latexLayout && frameAction.parentNode === dom) heading.insertBefore(frameAction, kind);
    title.hidden = sourceFrameTitle || ["none", "content-call", "latex-title-paragraph", "tcb-theorem"].includes(current.attrs.titleMode) || latexLayout || layout && !quoteAttribution || latexAbstract || format === "quarto" || format === "typst" && environment === "block" && !current.attrs.title;
    dom.style.textAlign = "";
    dom.style.width = "";
    dom.style.padding = "";
    dom.style.marginInline = "";
    dom.style.columnCount = "";
    dom.style.columnGap = "";
    dom.style.backgroundColor = "";
    if (!layout) return;
    const args = String(current.attrs.args || "");
    if (environment === "align") {
      const align = /^\s*(left|center|right|start|end)(?:\s*\+\s*(?:left|center|right|top|middle|bottom|horizon|start|end))*\s*$/i.exec(args);
      if (align) dom.style.textAlign = align[1].toLowerCase();
    } else if (environment === "rect") {
      // The text colour is rendered by the text style, so the fill must back it up as a background.
      const fill = /(?:^|,)\s*fill\s*:\s*([a-z]+)\s*(?:,|$)/i.exec(args)?.[1]?.toLowerCase();
      dom.style.padding = "5pt";
      if (fill) dom.style.backgroundColor = `var(--typst-${fill}, transparent)`;
    } else if (environment === "block") {
      const safeLength = /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px|%)$/;
      for (const part of args.split(",")) {
        const match = /^\s*(width|inset)\s*:\s*(\S+)\s*$/.exec(part);
        if (!match || !safeLength.test(match[2])) continue;
        if (match[1] === "width") { dom.style.width = match[2]; dom.style.marginInline = "auto"; }
        else dom.style.padding = match[2];
      }
    } else {
      const count = /^\s*([1-8])(?:\s*,|\s*$)/.exec(args)?.[1];
      const gutter = /(?:^|,)\s*gutter\s*:\s*(\S+)/.exec(args)?.[1];
      if (count) dom.style.columnCount = count;
      if (gutter && /^(?:\d+(?:\.\d+)?|\.\d+)(?:pt|pc|in|cm|mm|em|rem|px)$/i.test(gutter)) dom.style.columnGap = gutter;
    }
  };
  updateLayout(node);
  const stopEvent = event => event.target === title;
  return {
    dom,
    contentDOM, stopEvent,
    update(next) {
      if (next.type !== node.type || next.attrs.environment !== node.attrs.environment) return false;
      node = next;
      updateLayout(next);
      if (document.activeElement !== title || next.attrs.title === title.value) titleBaseRaw = next.attrs.raw;
      if (document.activeElement !== title && title.value !== String(next.attrs.title ?? "")) title.value = String(next.attrs.title ?? "");
      return true;
    },
  };
}

function deleteButton(label) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.pmDeleteBlock = "";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(iconElement("trash"));
  return button;
}

function makeObjectEditor(view, labels, { getSource, onDraft }) {
  let active = null;
  const matchesOwner = (node, owner) => node?.type?.name === owner.type && (node.attrs[owner.attr] ?? null) === (owner.value ?? null) && (node.attrs.raw ?? null) === (owner.raw ?? null);
  const close = ({ discard = false, stale = false, restore = true } = {}) => {
    if (!active) return false;
    const current = active;
    active = null;
    if (!discard && !current.committed && current.input.value !== current.initialValue) {
      onDraft({
        kind: "object", reason: stale || getSource() !== current.baseSource ? "source-changed" : "dialog-draft",
        stale: stale || getSource() !== current.baseSource,
        draft: current.input.value, originalValue: current.originalValue, baseSource: current.baseSource, owner: current.owner,
      });
    }
    if (current.dialog.open) current.dialog.close();
    current.dialog.remove();
    if (restore && current.restoreContext) restoreEditorContext(view, current.restoreContext);
    return true;
  };
  const openNode = (pos, node, recovered = null, restoreContext = null) => {
    const attr = node.type.name === "quarto_cell" || node.type.name === "literal" || footnoteDefinition(node) ? "raw" : expressionAttr(node.attrs) ?? ("key" in node.attrs ? "key" : null);
    if (!attr) return false;
    const dialog = document.createElement("dialog");
    dialog.className = "pm-object-editor";
    dialog.setAttribute("aria-label", node.type.name === "citation" ? labels.editCitation : ["raw_block", "raw_inline", "literal", "quarto_cell"].includes(node.type.name) || footnoteDefinition(node) ? labels.editSource : labels.editMath);
    const input = document.createElement("textarea");
    const nativeValue = footnoteDefinition(node)
      ? serialize({ type: "doc", content: [node.toJSON()] }, node.attrs.format)
      : node.type.name === "quarto_cell" ? renderQuartoCell(node) : node.attrs[attr] ?? "";
    const initialValue = String(nativeValue).replace(/\r\n?/g, "\n");
    const owner = recovered?.owner || { pos, type: node.type.name, attr, value: node.attrs[attr], raw: node.attrs.raw ?? null };
    const baseSource = recovered?.baseSource ?? getSource();
    const stale = Boolean(recovered?.stale || getSource() !== baseSource);
    input.value = recovered?.draft ?? initialValue;
    input.setAttribute("aria-label", dialog.getAttribute("aria-label"));
    input.rows = ["raw_block", "math_display", "quarto_cell"].includes(node.type.name) || footnoteDefinition(node) ? 8 : node.type.name === "raw_inline" ? 5 : 2;
    const apply = document.createElement("button");
    apply.type = "button";
    apply.textContent = labels.apply;
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = labels.cancel;
    const remove = ["math_inline", "math_display", "quarto_cell", "raw_block", "raw_inline", "literal", "citation"].includes(node.type.name) ? deleteButton(labels.delete) : null;
    if (remove) {
      remove.addEventListener("click", () => {
        const current = pos >= 0 && pos < view.state.doc.content.size ? view.state.doc.nodeAt(pos) : null;
        if (stale || getSource() !== baseSource || !matchesOwner(current, owner) || current.type !== originalNode.type) { close({ stale: true }); return; }
        view.dispatch(view.state.tr.delete(pos, pos + current.nodeSize).setMeta("isolateUndo", true));
        if (active) active.committed = true;
        close({ discard: true, restore: false });
      });
    }
    const originalNode = node;
    const commit = () => {
      const currentNode = pos >= 0 && pos < view.state.doc.content.size ? view.state.doc.nodeAt(pos) : null;
      if (stale || getSource() !== baseSource || !matchesOwner(currentNode, owner) || currentNode.type !== originalNode.type || !(attr in currentNode.attrs)) {
        close({ stale: true });
        return;
      }
      const original = String(currentNode.attrs[attr] ?? "");
      const value = original.includes("\r\n") ? input.value.replace(/\r?\n/g, "\r\n") : input.value;
      let updated = { ...currentNode.attrs, [attr]: value }, captions = null;
      if (currentNode.type.name === "quarto_cell") {
        const parsed = parseQuartoCell(value, { cellIndex: currentNode.attrs.cellIndex, startLine: currentNode.attrs.startLine });
        if (!parsed) { input.setAttribute("aria-invalid", "true"); return; }
        updated = parsed.attrs;
        captions = parsed.content.map(json => view.state.schema.nodeFromJSON(json));
      }
      if (currentNode.type.name === "literal") {
        const footnote = /^\[\^([^\]\r\n]+)\]$/.exec(value);
        if (!footnote) { input.setAttribute("aria-invalid", "true"); return; }
        updated = { ...updated, raw: value, value: footnote[1] };
      }
      const tr = view.state.tr;
      if (footnoteDefinition(currentNode) && !value.trim()) {
        tr.delete(pos, pos + currentNode.nodeSize);
        tr.setSelection(Selection.near(tr.doc.resolve(snapCaret(tr.doc, Math.min(pos, tr.doc.content.size)))));
      } else {
        if (footnoteDefinition(currentNode)) {
          const format = currentNode.attrs.format;
          let parsedDoc;
          try { parsedDoc = view.state.schema.nodeFromJSON(parse(value, format)); }
          catch { input.setAttribute("aria-invalid", "true"); return; }
          const parsed = parsedDoc.childCount === 1 ? parsedDoc.firstChild : null;
          if (!footnoteDefinition(parsed) || serialize(parsedDoc.toJSON(), format) !== value) { input.setAttribute("aria-invalid", "true"); return; }
          tr.replaceWith(pos, pos + currentNode.nodeSize, parsed);
        } else tr.setNodeMarkup(pos, undefined, updated);
        // The captions of a cell come from its new source, which the old ones would overwrite.
        if (captions) tr.replaceWith(pos + 1, pos + currentNode.nodeSize - 1, captions);
        tr.setSelection(NodeSelection.create(tr.doc, pos));
      }
      if (active) active.committed = true;
      // Dialog edits are deliberate source transactions. Keep each one in
      // its own undo group so it cannot merge with neighboring typing.
      tr.setMeta("isolateUndo", true);
      view.dispatch(tr);
      if (active && getSource() === baseSource && input.value !== initialValue) {
        active.committed = false;
        input.setAttribute("aria-invalid", "true");
        return;
      }
      close({ discard: true, restore: false });
      view.focus();
    };
    apply.addEventListener("click", commit);
    const cancelDraft = () => { close({ discard: input.value !== initialValue }); };
    const dismissDialog = () => {
      if (input.value !== initialValue) { cancel.focus(); return; }
      close();
    };
    cancel.addEventListener("click", cancelDraft);
    dialog.addEventListener("cancel", event => { event.preventDefault(); dismissDialog(); });
    input.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); dismissDialog(); }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(); }
    });
    const heading = document.createElement("strong");
    heading.textContent = dialog.getAttribute("aria-label");
    const footer = document.createElement("footer");
    footer.append(apply, ...(remove ? [remove] : []), cancel);
    dialog.append(heading, input, footer);
    document.body.append(dialog);
    dialog.addEventListener("close", () => { if (active?.dialog === dialog) active = null; });
    dialog.addEventListener("click", event => { if (event.target === dialog) dismissDialog(); });
    active = { dialog, input, initialValue, originalValue: recovered?.originalValue ?? initialValue, baseSource, owner, recovered: Boolean(recovered), committed: false, restoreContext: restoreContext || captureEditorContext(view) };
    const updateCancelLabel = () => { cancel.textContent = input.value !== initialValue ? labels.discard : labels.cancel; };
    input.addEventListener("input", updateCancelLabel);
    updateCancelLabel();
    dialog.showModal();
    input.focus();
    input.select();
    return true;
  };
  const open = restoreContext => {
    const selection = view.state.selection;
    if (!(selection instanceof NodeSelection) || !(footnoteDefinition(selection.node) || footnoteReference(selection.node) || ["math_inline", "math_display", "citation", "raw_block", "raw_inline", "quarto_cell"].includes(selection.node.type.name))) return false;
    close();
    return openNode(selection.from, selection.node, null, restoreContext);
  };
  const resume = record => {
    if (!record?.owner) return false;
    if (record.stale || getSource() !== record.baseSource) return false;
    close();
    const owner = record.owner;
    const currentSource = getSource();
    let found = null;
    const atOriginal = owner.pos >= 0 && owner.pos < view.state.doc.content.size ? view.state.doc.nodeAt(owner.pos) : null;
    if (currentSource === record.baseSource && matchesOwner(atOriginal, owner)) found = { node: atOriginal, pos: owner.pos };
    if (!found) {
      const matches = [];
      view.state.doc.descendants((node, pos) => { if (matchesOwner(node, owner)) matches.push({ node, pos }); });
      if (matches.length === 1) found = matches[0];
    }
    if (!found) return false;
    const restoreContext = captureEditorContext(view);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, found.pos)));
    return openNode(found.pos, found.node, { ...record, stale: Boolean(record.stale || currentSource !== record.baseSource) }, restoreContext);
  };
  return { open, close, resume };
}

function makeFrameSourceEditor(view, labels, { getSource, getSnapshot, format, onDraft, replaceSource }) {
  let active = null;
  const close = ({ discard = false, stale = false, restore = true } = {}) => {
    if (!active) return false;
    const current = active;
    active = null;
    if (!discard && !current.committed && current.input.value !== current.initialValue) {
      const changed = stale || getSource() !== current.baseSource;
      onDraft({
        kind: "frame", reason: changed ? "source-changed" : "dialog-draft", stale: changed,
        draft: current.input.value, originalValue: current.initialValue, baseSource: current.baseSource, owner: current.owner,
      });
    }
    if (current.dialog.open) current.dialog.close();
    current.dialog.remove();
    if (restore && current.restoreContext) {
      restoreEditorContext(view, current.restoreContext);
      if (current.keyboardOpener?.isConnected) current.keyboardOpener.focus({ preventScroll: true });
    }
    return true;
  };
  const openAt = (pos, recovered = null) => {
    if (active || !Number.isInteger(pos)) return false;
    const keyboardOpener = !recovered && document.activeElement?.matches?.(".pm-frame-action:focus-visible")
      ? document.activeElement
      : null;
    const restoreContext = captureEditorContext(view);
    const source = getSource();
    const originalNode = pos >= 0 && pos < view.state.doc.content.size ? view.state.doc.nodeAt(pos) : null;
    if (!originalNode || !["figure", "container", "table"].includes(originalNode.type.name)) return false;
    const snapshot = getSnapshot(source);
    const owner = snapshot.map.blocks.find(block => block.from === pos && block.node.type === originalNode.type && block.node.nodeSize === originalNode.nodeSize)
      ?? (originalNode.type.name === "figure" ? nestedFigureOwner(snapshot, source, pos, originalNode.nodeSize) : null);
    if (!owner || !Number.isInteger(owner.start) || !Number.isInteger(owner.end) || owner.start > owner.end) return false;
    const original = source.slice(owner.start, owner.end);
    const normalizedOriginal = original.replace(/\r\n?/g, "\n");
    const baseSource = recovered?.baseSource ?? source;
    const stale = Boolean(recovered?.stale || source !== baseSource);
    const ownerIdentity = recovered?.owner || { pos, type: originalNode.type.name, raw: originalNode.attrs.raw, start: owner.start, end: owner.end };
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    const dialog = document.createElement("dialog");
    dialog.className = "pm-frame-source-editor";
    dialog.setAttribute("aria-label", labels.editSource);
    const heading = document.createElement("strong");
    heading.textContent = labels.editSource;
    const input = document.createElement("textarea");
    input.value = recovered?.draft ?? normalizedOriginal;
    input.setAttribute("aria-label", labels.editSource);
    input.spellcheck = false;
    const apply = document.createElement("button");
    apply.type = "button";
    apply.textContent = labels.apply;
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = labels.cancel;
    const footer = document.createElement("footer");
    const deletable = ["figure", "table"].includes(originalNode.type.name) ||
      originalNode.type.name === "container" && ["table", "table*", "threeparttable", "longtable", "figure"].includes(originalNode.attrs.environment) && originalNode.content.content.some(child => child.type.name === "table");
    if (deletable) {
      const remove = deleteButton(labels.delete);
      remove.addEventListener("click", () => {
        const current = pos >= 0 && pos < view.state.doc.content.size ? view.state.doc.nodeAt(pos) : null;
        if (stale || getSource() !== baseSource || !current || current.type !== originalNode.type || (current.attrs.raw ?? null) !== (originalNode.attrs.raw ?? null)) { close({ stale: true }); return; }
        view.dispatch(view.state.tr.delete(pos, pos + current.nodeSize).setMeta("isolateUndo", true));
        if (active) active.committed = true;
        close({ discard: true, restore: false });
      });
      footer.append(apply, remove, cancel);
    } else footer.append(apply, cancel);
    dialog.append(heading, input, footer);
    document.body.append(dialog);
    const commit = () => {
      if (stale || getSource() !== baseSource) { close({ stale: true }); return; }
      if (input.value === normalizedOriginal) { close({ restore: false }); view.focus(); return; }
      const currentSource = getSource();
      const currentNode = pos >= 0 && pos < view.state.doc.content.size ? view.state.doc.nodeAt(pos) : null;
      if (stale || currentSource !== baseSource || currentSource !== source || !currentNode || currentNode.type !== originalNode.type || (currentNode.attrs.raw ?? null) !== (originalNode.attrs.raw ?? null)) {
        close({ stale: true });
        return;
      }
      const newline = /\r\n|\r|\n/.exec(original)?.[0] || "\n";
      const replacement = newline === "\n" ? input.value : input.value.replace(/\r\n?/g, "\n").replace(/\n/g, newline);
      const nextSource = source.slice(0, owner.start) + replacement + source.slice(owner.end);
      let nextSnapshot;
      try { nextSnapshot = getSnapshot(nextSource); } catch { input.setAttribute("aria-invalid", "true"); return; }
      const nextOwner = nextSnapshot.map.blocks.find(block => block.from === pos && block.start === owner.start && block.node.type.name === originalNode.type.name)
        ?? (originalNode.type.name === "figure" ? nestedFigureOwner(nextSnapshot, nextSource, pos) : null);
      if (!nextOwner || nextOwner.start !== owner.start || nextOwner.end !== owner.start + replacement.length) {
        // A figure can join or leave its list when its options change, so the blocks around it change too.
        const figure = replacement.trim();
        const figureFrom = owner.start + replacement.indexOf(figure);
        if (format === "typst" && isCompleteTypstFigure(original.trim()) && isCompleteTypstFigure(figure) &&
            hasFigureAt(nextSnapshot, nextSource, figureFrom, figureFrom + figure.length)) {
          if (active) active.committed = true;
          if (replaceSource({ from: owner.start, to: owner.end, expected: original, insert: replacement }, nextSource)) {
            close({ discard: true, restore: false });
            view.focus();
            return;
          }
          if (active) active.committed = false;
        }
        input.setAttribute("aria-invalid", "true");
        return;
      }
      const transaction = view.state.tr.replaceWith(pos, pos + currentNode.nodeSize, nextOwner.node);
      transaction.setSelection(NodeSelection.create(transaction.doc, pos));
      transaction.setMeta("isolateUndo", true);
      if (active) active.committed = true;
      view.dispatch(transaction);
      // The edit was refused, so the text stays here.
      if (active && getSource() === baseSource) {
        active.committed = false;
        input.setAttribute("aria-invalid", "true");
        return;
      }
      close({ discard: true, restore: false });
      view.focus();
    };
    apply.addEventListener("click", commit);
    const cancelDraft = () => { close({ discard: input.value !== normalizedOriginal }); };
    const dismissDialog = () => {
      if (input.value !== normalizedOriginal) { cancel.focus(); return; }
      close();
    };
    cancel.addEventListener("click", cancelDraft);
    dialog.addEventListener("cancel", event => {
      event.preventDefault(); dismissDialog();
    });
    dialog.addEventListener("click", event => {
      if (event.target === dialog) dismissDialog();
    });
    input.addEventListener("keydown", event => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); commit(); }
    });
    dialog.addEventListener("close", () => { if (active?.dialog === dialog) active = null; });
    active = { dialog, input, initialValue: normalizedOriginal, baseSource, owner: ownerIdentity, recovered: Boolean(recovered), committed: false, restoreContext, keyboardOpener };
    const updateCancelLabel = () => { cancel.textContent = input.value !== normalizedOriginal ? labels.discard : labels.cancel; };
    input.addEventListener("input", updateCancelLabel);
    updateCancelLabel();
    dialog.showModal();
    input.focus();
    input.select();
    return true;
  };
  const open = pos => {
    if (active) return false;
    return openAt(pos);
  };
  const resume = record => {
    if (!record?.owner) return false;
    const currentSource = getSource();
    if (record.stale || currentSource !== record.baseSource) return false;
    const matches = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === record.owner.type && (node.attrs.raw ?? null) === (record.owner.raw ?? null)) matches.push({ node, pos });
    });
    let found = matches.length === 1 ? matches[0] : null;
    if (!found && currentSource === record.baseSource) {
      const node = record.owner.pos >= 0 && record.owner.pos < view.state.doc.content.size ? view.state.doc.nodeAt(record.owner.pos) : null;
      if (node?.type?.name === record.owner.type && (node.attrs.raw ?? null) === (record.owner.raw ?? null)) found = { node, pos: record.owner.pos };
    }
    if (!found) return false;
    return openAt(found.pos, { ...record, stale: Boolean(record.stale || currentSource !== record.baseSource) });
  };
  return { open, close, resume };
}

export function createEditor(host, { source, format, initialSourceSelection = null, onChange = (_plan) => false, onRejectedDraft = (_draft, _reason) => {}, onSelect = (_selection) => {}, onSearch = () => {}, onMode = (_mode) => {}, onUnsupported = (_keys) => {}, vim = false, labels = {}, project = null, onUndo = null, onRedo = null, review = null, quartoResults = null, resultsRevision = "" }) {
  const text = labelsFor(labels);
  const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
  const surface = document.createElement("div");
  surface.className = "pm-surface";
  host.replaceChildren(surface);
  let updating = false;
  let draft = source; // authoritative native source last confirmed by the mounted source view
  const cellIntegration = format === "quarto" ? createQuartoCellIntegration({
    labels: text,
    project,
    quartoResults,
    resultsRevision,
    source: () => draft,
    path: () => project?.()?.main || "main.qmd",
    openSource: context => objectEditor.open(context),
  }) : null;
  let recoverableDraft = null;
  const retainDialogDraft = record => {
    recoverableDraft = record;
    try { onRejectedDraft(record, record.reason); } catch { /* Keep the local recovery copy. */ }
  };
  const staleDialogDraftFor = nextSource => {
    if (!recoverableDraft || typeof recoverableDraft !== "object" || recoverableDraft.stale || nextSource === recoverableDraft.baseSource) return;
    recoverableDraft = { ...recoverableDraft, stale: true, reason: "source-changed" };
    try { onRejectedDraft(recoverableDraft, recoverableDraft.reason); } catch { /* Keep the local recovery copy. */ }
  };
  const clearRetainedDraft = record => {
    if (typeof recoverableDraft === "string" && recoverableDraft === record?.source) {
      recoverableDraft = null;
      return;
    }
    if (!recoverableDraft || typeof recoverableDraft !== "object" || !record || recoverableDraft.kind !== record.kind ||
        recoverableDraft.baseSource !== record.baseSource || recoverableDraft.draft !== record.draft) return;
    recoverableDraft = null;
  };
  let committedState;
  let pendingTransactions = [];
  let scrollRestoreFrame = 0;
  const composition = createCompositionBuffer();
  let compositionTransactions = [];
  let compositionUnsafe = false;
  let compositionFinishTimer = null;
  let reviewData = { ...(review || {}) };
  const hasReviewMarks = value => Boolean(value?.clean || value?.comments?.length || value?.authors?.spans?.length || value?.gaps?.length || value?.authors?.length || value?.changes?.length || value?.changes?.changes?.length);
  let reviewWasActive = hasReviewMarks(reviewData);
  const reviewSnapshot = () => {
    let { changes = [], gaps = [], ...rest } = reviewData;
    if (!Array.isArray(changes)) {
      gaps = changes?.gaps || gaps;
      changes = changes?.changes || [];
    }
    return { ...rest, changes, gaps, source: draft, format };
  };
  let reviewRefreshPending = false;
  const refreshReview = (preserveMapped = false) => {
    // Local PM transactions already mapped comments through their exact steps.
    // Old host offsets must not overwrite that mapping before props catch up.
    if (preserveMapped && keepsMappedComments(reviewData)) return;
    if (!reviewWasActive && !hasReviewMarks(reviewData)) return;
    reviewWasActive = hasReviewMarks(reviewData);
    if (reviewRefreshPending) return;
    reviewRefreshPending = true;
    queueMicrotask(() => {
      reviewRefreshPending = false;
      if (!view.isDestroyed) updateReview(view, reviewSnapshot());
    });
  };
  const plannerMode = typeof onUndo === "function";
  const previews = createPreviews(format, { project });
  let previewGeneration = 0;
  const displayed = new WeakMap();
  const refreshPreviews = nativeSource => {
    if (format !== "latex" && format !== "typst") return;
    const mine = ++previewGeneration;
    const atoms = surface.querySelectorAll(".pm-raw-block");
    const expected = Array.from(atoms, atom => atom.querySelector(".pm-raw-source").textContent);
    previews.prepare(nativeSource, expected, results => {
      if (mine !== previewGeneration) return;
      for (const [ordinal, html] of results) {
        const dom = atoms[ordinal];
        if (!dom?.isConnected) continue;
        if (displayed.get(dom) === html) continue;
        displayed.set(dom, html);
        const fallback = /** @type {HTMLElement} */ (dom.querySelector(".pm-raw-source"));
        if (!html) {
          dom.querySelector(".pm-raw-rendered")?.remove();
          if (fallback) fallback.hidden = false;
          continue;
        }
        const clean = DOMPurify.sanitize(html, {
          ALLOWED_TAGS: ["span", "div", "section", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "li", "p", "em", "strong", "b", "i", "sub", "sup", "code", "pre", "math", "mi", "mn", "mo", "mrow", "msup", "msub", "mfrac", "mtext", "annotation"],
          ALLOWED_ATTR: ["class", "role", "aria-hidden", "display", "xmlns", "mathvariant"],
          FORBID_TAGS: ["a", "img", "iframe", "script", "style", "link", "svg", "audio", "video"],
          FORBID_ATTR: ["href", "src", "style", "id"],
        });
        const template = document.createElement("template");
        template.innerHTML = clean;
        for (const element of template.content.querySelectorAll("[role]")) {
          if (!element.matches('section[role="doc-bibliography"]')) element.removeAttribute("role");
        }
        for (const element of template.content.querySelectorAll("[class]")) {
          for (const name of [...element.classList]) if (!name.startsWith("ltx_") && name !== "hanging-indent") element.classList.remove(name);
        }
        let rendered = dom.querySelector(".pm-raw-rendered");
        if (!rendered) { rendered = document.createElement("div"); rendered.className = "pm-raw-rendered"; dom.prepend(rendered); }
        if (!template.content.textContent.trim() || template.content.querySelector(".ltx_ERROR, .ltx_error")) { rendered.remove(); if (fallback) fallback.hidden = false; continue; }
        rendered.replaceChildren(template.content);
        if (fallback) fallback.hidden = true;
      }
    });
  };
  const exposeTrailingWhitespace = (node, inTable = false) => {
    const insideTable = inTable || ["table", "table_row", "table_cell"].includes(node.type);
    let changed = false;
    if (plannerMode && !insideTable) {
      if (node.type === "paragraph" || (node.type === "heading" && format !== "latex")) {
        const trailing = String(node.attrs?.trailing ?? "");
        const visible = /^[ \t]+/.exec(trailing)?.[0] || "";
        if (visible) {
          node.attrs.trailing = trailing.slice(visible.length);
          node.content ||= [];
          node.content.push({ type: "text", text: visible });
          changed = true;
        }
      }
    }
    for (const child of node.content || []) if (exposeTrailingWhitespace(child, insideTable)) changed = true;
    // Deleting the space must not look like the unedited source.
    if (changed && format === "latex") refreshOriginal(node);
    return changed;
  };
  const toDoc = (value, live = value === draft ? committedState?.doc : null) => {
    const json = parse(value, format);
    if (!json || json.type !== "doc") throw new TypeError("Parser did not return a document");
    if (plannerMode) exposeBlankParagraphs(json, live);
    if (plannerMode && format === "quarto" && live) placeEmptyDivs(json, live);
    if (plannerMode && format === "typst" && live) exposeCommittedUrls(json, live);
    if (plannerMode && live) exposeCommittedTableSpaces(json, live);
    if (format === "latex" && live) exposeCommittedItemSpaces(json, live);
    exposeTrailingWhitespace(json);
    return schema.nodeFromJSON(json);
  };
  const snapshots = createSnapshotCache({
    parse: toDoc,
    map: (doc, value) => createPositionMap(doc, value, format),
  });
  const getSnapshot = value => snapshots.get(value);
  // The blank paragraph that Enter added joins the committed view once something other than its first text happens.
  const keepPendingBlank = (state, /** @type {readonly any[]} */ applied = [], after = state) => {
    if (!pendingBlankStays(pendingTransactions, applied, state.doc, after.doc)) return;
    const { pos } = pendingTransactions[0].getMeta("pendingParagraph"), unkept = [committedState, pendingTransactions];
    committedState = state;
    pendingTransactions = [];
    snapshots.clear();
    if (blankParagraphAt(getSnapshot(draft).map, pos + 1)) return;
    // The source has no place for it, so withdrawPending takes it out of the view.
    [committedState, pendingTransactions] = unkept;
    snapshots.clear();
  };
  /** Take the list rows that the edits emptied out of the view, as part of the same edit. */
  const dropEmptied = (state, /** @type {readonly any[]} */ transactions) => {
    const emptied = format === "typst" ? dropEmptiedRows(state, transactions) : null;
    if (!emptied) return { state, transactions, place: null };
    const dropped = state.applyTransaction(emptied.tr);
    view.updateState(dropped.state);
    return { state: dropped.state, transactions: [...transactions, ...dropped.transactions], place: emptied.place };
  };
  const showEmptyRow = place => {
    const row = place && emptyRowAt(view.state, place);
    if (row) view.dispatch(row);
  };
  const initialSnapshot = getSnapshot(source);
  const initialDoc = initialSnapshot.doc;
  const initialMap = initialSnapshot.map;
  let initialState = EditorState.create({ schema, doc: initialDoc, plugins: [] });
  if (initialSourceSelection) {
    const { anchor, head } = initialSourceSelection;
    const anchorAssoc = anchor === head ? initialSourceSelection.anchorAssoc ?? 1 : anchor < head ? -1 : 1;
    const headAssoc = anchor === head ? anchorAssoc : -anchorAssoc;
    const start = initialMap.toVisualCaret(anchor, anchorAssoc);
    const end = initialMap.toVisualCaret(head, headAssoc);
    if (start != null && end != null) {
      initialState = initialState.apply(initialState.tr.setSelection(graphemeSelection(initialDoc, start, end, anchorAssoc, headAssoc)));
    }
  }
  const objectEditor = { open: (..._args) => false, close: (_options = {}) => false };
  const frameEditor = { open: (_pos) => false, close: (_options = {}) => false };

  const heading = level => (state, dispatch, view) => {
    const block = state.selection.$from.parent;
    const bookLike = Boolean(state.doc.attrs.latexBookLike || block.attrs.bookLike);
    const star = format === "latex" && block.type === schema.nodes.heading && String(block.attrs.command || "").endsWith("*") ? "*" : "";
    const command = format === "latex" ? `${latexHeadingCommandForLevel(level, bookLike)}${star}` : "";
    const attrs = { level, ...(format === "latex" ? { command, bookLike: bookLike || null } : {}) };
    if (block.type === schema.nodes.heading && state.selection.$from.sameParent(state.selection.$to)) {
      if (block.attrs.level === level && (format !== "latex" || block.attrs.command === command)) return true;
      Object.assign(attrs, block.attrs, { level, ...(format === "latex" ? { command, bookLike: bookLike || null } : {}) });
    }
    return blockCommand(setBlockType(schema.nodes.heading, attrs))(state, dispatch, view);
  };
  const undoCommand = onUndo ? (_state, _dispatch, _view) => { onUndo(); return true; } : undo;
  const redoCommand = onRedo ? (_state, _dispatch, _view) => { onRedo(); return true; } : redo;
  const scriptMark = (type, name, delimiter) => toggleMark(type, format === "latex"
    ? { sourceOpen: "\\text" + type.name + "{", sourceClose: "}" }
    : format === "typst" ? { sourceOpen: "#" + name + "[", sourceClose: "]" }
    : { sourceOpen: delimiter, sourceClose: delimiter });
  function blockTarget(sel) {
    if (sel instanceof NodeSelection && ["math_display", "table"].includes(sel.node.type.name)) return { from: sel.from, node: sel.node };
    const { $from, $to } = sel;
    for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
      if ($from.node(depth).type.name !== "table") continue;
      const parent = $from.node(depth - 1);
      if (parent.type.name === "container" && ["figure", "table", "table*", "threeparttable", "longtable"].includes(parent.attrs.environment)) depth--;
      return { from: $from.before(depth), node: $from.node(depth) };
    }
    return null;
  }
  const commands = {
    bold: toggleStyle(schema.marks.strong, format, toggleMark(schema.marks.strong)),
    italic: toggleStyle(schema.marks.em, format, toggleMark(schema.marks.em)),
    superscript: scriptMark(schema.marks.superscript, "super", "^"),
    subscript: scriptMark(schema.marks.subscript, "sub", "~"),
    paragraph: outsideTitle(setBlockType(schema.nodes.paragraph)),
    h1: heading(1),
    h2: heading(2),
    h3: heading(3),
    h4: heading(4),
    h5: heading(5),
    h6: heading(6),
    bullet: blockCommand(wrapInList(schema.nodes.bullet_list)),
    ordered: blockCommand(wrapInList(schema.nodes.ordered_list)),
    undo: undoCommand,
    redo: redoCommand,
    math: insertAtom("math_inline", "x"),
    displayMath: outsideTitle(insertAtom("math_display", "x")),
    editMath: () => objectEditor.open(),
    selectBlock: (state, dispatch) => {
      const target = blockTarget(state.selection);
      if (!target) return false;
      dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, target.from)));
      return true;
    },
    deleteBlock: (state, dispatch) => {
      const target = blockTarget(state.selection);
      if (!target) return false;
      dispatch?.(state.tr.delete(target.from, target.from + target.node.nodeSize).setMeta("isolateUndo", true));
      return true;
    },
  };

  function insertAtom(name, value) {
    const type = schema.nodes[name];
    if (!type) return () => false;
    return (state, dispatch) => {
      const attrs = Object.fromEntries(Object.entries(type.spec.attrs ?? {}).map(([key, spec]) => [key, spec.default ?? null]));
      const attr = expressionAttr(attrs) ?? expressionAttr(Object.fromEntries(Object.keys(type.spec.attrs ?? {}).map(key => [key, null])));
      const nodeAttrs = { ...attrs, ...(attr ? { [attr]: value } : {}) };
      if ("format" in nodeAttrs) nodeAttrs.format = format;
      const node = type.create(nodeAttrs);
      if (!dispatch) return true;
      dispatch(state.tr.replaceSelectionWith(node).scrollIntoView());
      return true;
    };
  }

  const reviewPlugin = createReviewPlugin({
    ...reviewSnapshot(),
    onComment: id => reviewData.onComment?.(id),
    onChangeSelect: id => reviewData.onChangeSelect?.(id),
  }, (source, requestedFormat) => requestedFormat === format ? snapshots.peek(source) : null);
  const landingKey = new PluginKey("pm-landing-flash");
  let landingTimer = 0;
  const landingPlugin = new Plugin({
    key: landingKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, decorations) => tr.getMeta(landingKey) ?? decorations.map(tr.mapping, tr.doc),
    },
    props: { decorations: state => landingKey.getState(state) },
  });
  // A refused key leaves nothing pending. A composition must not be cut off, so its name is saved and then leaves the view.
  const documentNamePlugin = new Plugin({ filterTransaction: tr => composition.active || !addsDocumentName(tr) });
  const basePlugins = [landingPlugin, reviewPlugin, tableNavigationPlugin(), ...(["markdown", "quarto"].includes(format) ? [htmlTablePlugin()] : []), ...(format === "quarto" ? [documentNamePlugin] : []), ...(onUndo ? [paragraphKeys({format})] : [history()]), keymap({
    "Mod-z": undoCommand,
    "Mod-y": redoCommand,
    "Mod-Shift-z": redoCommand,
    "Mod-f": () => { onSearch(); return true; },
    "Mod-Shift-a": commands.selectBlock,
    "Mod-b": commands.bold,
    "Mod-i": commands.italic,
    ...baseKeymap,
    Enter: (state, dispatch, view) => {
      const item = schema.nodes.list_item;
      if (item && state.selection.empty && state.selection.$from.parent.type.name === "paragraph" && state.selection.$from.parentOffset === 0 && state.selection.$from.parent.content.size === 0) {
        for (let depth = state.selection.$from.depth; depth > 0; depth--) {
          if (state.selection.$from.node(depth).type !== item) continue;
          const listItem = state.selection.$from.node(depth);
          if (listItem.childCount === 1 && listItem.firstChild?.type.name === "paragraph") {
            const exit = liftListItem(item);
            if (exit(state, tr => {
              const pos = tr.selection.$from;
              if (format === "typst" && pos.depth > 1 && pos.node(-1).type.name === "container") {
                const marker = state.selection.$from.node(depth - 1).firstChild?.attrs.raw || "";
                const leading = /^[ \t]+(?=[+-][ \t])/.exec(marker)?.[0];
                if (leading) tr.setNodeMarkup(pos.before(), undefined, { ...pos.parent.attrs, leading });
              }
              // A list that is not in the source yet becomes a blank paragraph at once. So does the only item of a conditional div.
              const { map } = getSnapshot(draft), inSource = !emptyDivDepth(pos) && !blankParagraphAt(map, state.selection.head);
              if (inSource) tr.setMeta("pendingParagraph", { action: "create", format });
              const plan = inSource && plannerMode && dispatch && view && !pendingTransactions.length && !composition.active
                ? leaveListPlan({ state, lifted: tr, source: draft, format, map, parse: toDoc }) : null;
              if (plan) {
                dispatch(plan.removal);
                if (draft === plan.source && !pendingTransactions.length) return view.dispatch(plan.wait(view.state));
                // The host refused it: put the item back and leave the list in the view alone.
                pendingTransactions = [];
                view.updateState(state);
              }
              dispatch?.(tr);
            }, view)) return true;
          }
          break;
        }
      }
      if (item && splitItem(item)(state, dispatch, view)) return true;
      return baseKeymap.Enter(state, dispatch, view);
    },
    Backspace: (state, dispatch, view) => {
      const selected = state.selection instanceof NodeSelection ? state.selection.node.type.name : "";
      if (["math_display", "table"].includes(selected)) return commands.deleteBlock(state, dispatch);
      return baseKeymap.Backspace(state, dispatch, view);
    },
    Delete: (state, dispatch, view) => {
      const selected = state.selection instanceof NodeSelection ? state.selection.node.type.name : "";
      if (["math_display", "table"].includes(selected)) return commands.deleteBlock(state, dispatch);
      return baseKeymap.Delete(state, dispatch, view);
    },
    Tab: schema.nodes.list_item ? sinkListItem(schema.nodes.list_item) : () => false,
    "Shift-Tab": schema.nodes.list_item ? liftListItem(schema.nodes.list_item) : () => false,
  })];
  let vimEnabled = Boolean(vim);
  const vimPlugin = visualVim({
    onUndo: onUndo || (() => undoCommand(view.state, view.dispatch, view)),
    onRedo: onRedo || (() => redoCommand(view.state, view.dispatch, view)),
    onSearch, onMode, onUnsupported,
  });
  const plugins = () => [...(vimEnabled ? [vimPlugin] : []), ...basePlugins];

  const retainRejectedDraft = (state, reason, plan = null, baseSource = draft) => {
    if (reason === "transaction-crosses-hidden-comment") {
      // Serializing a transaction that crossed hidden native syntax is
      // intentionally rejected. Keep the user's visible proposal readable
      // instead of exposing an implementation-shaped JSON fallback.
      recoverableDraft = visibleClipboardText(state.doc, format);
      const record = {
        source: recoverableDraft,
        reason,
        from: plan?.from ?? null,
        to: plan?.to ?? null,
        baseSource,
      };
      try { onRejectedDraft(record, reason); } catch { /* Keep the draft even if a host callback fails. */ }
      return;
    }
    try { recoverableDraft = serialize(state.doc.toJSON(), format); }
    catch {
      try { recoverableDraft = visibleClipboardText(state.doc, format); }
      catch { recoverableDraft = String(state.doc.textBetween(0, state.doc.content.size, "\n", "\ufffc")); }
    }
    try { onRejectedDraft(recoverableDraft, reason); } catch { /* Keep the draft even if a host callback fails. */ }
  };
  const retainCompositionProposal = (state, plan, session) => {
    const change = plan?.changes?.length === 1 ? plan.changes[0] : null;
    if (!change || typeof change.insert !== "string" || !change.insert) {
      retainRejectedDraft(state, "composition-conflict");
      return;
    }
    // A deleted anchor can still identify a nearby caret, never a replacement range.
    let from = session.mappings.length ? change.from : null;
    for (const mapping of session.mappings) {
      from = mapping.mapPos(from, -1);
      if (!Number.isInteger(from)) break;
    }
    const record = { kind: "composition", source: change.insert, reason: "composition-conflict", from, to: from, baseSource: session.latestSource };
    recoverableDraft = record;
    try { onRejectedDraft(record, record.reason); } catch { /* Preserve the proposal locally. */ }
  };

  function reconcileAfterCommit({ sourceForMap, nextSource, changes = [], transactions = [] }) {
    if (composition.active || view.isDestroyed) return;
    const currentState = view.state;
    const snapshot = getSnapshot(nextSource);
    // The live caret is already right when the new source shows the same text.
    const aligned = fillsBlankList(transactions) ? currentState.doc.content.size === snapshot.doc.content.size : (format === "latex" || !currentState.selection.$head.parent.content.size) && sameTextLayout(currentState.doc, snapshot.doc);
    const tr = applyProjectionUpdate(currentState.tr, snapshot.doc);
    if (!tr.docChanged) return;
    const map = getSnapshot(sourceForMap).map;
    const transactionMapping = new Mapping();
    for (const transaction of transactions) if (transaction?.mapping) transactionMapping.appendMapping(transaction.mapping);
    const inverse = transactionMapping.invert();
    const toNative = (pos, assoc) => {
      const oldPos = inverse.map(pos, assoc);
      const offset = map.toSource(oldPos, assoc);
      if (!Number.isInteger(offset)) return null;
      return mapSourceOffset(offset, changes, assoc);
    };

    const selection = currentState.selection;
    const anchorAssoc = selection.empty ? 1 : selection.anchor <= selection.head ? -1 : 1;
    const headAssoc = selection.empty ? anchorAssoc : selection.head >= selection.anchor ? 1 : -1;
    const sourceAnchor = toNative(selection.anchor, anchorAssoc);
    const sourceHead = toNative(selection.head, headAssoc);
    const nextMap = snapshot.map;
    // A break can leave the caret between a new escape's backslash and its character, which is no visual position.
    const toVisual = (offset, assoc) => offset == null ? null : nextMap.toVisualCaret(offset, assoc) ??
      (nextSource[offset - 1] === "\\" ? nextMap.toVisualCaret(offset - 1, assoc) : null);
    // The splice for a new Typst list row or a LaTeX heading reaches past the typed text, so an unchanged place wins over the mapped offset.
    const kept = pos => aligned ? pos : format === "typst" || format === "latex" ? keptPlace(currentState.doc, snapshot.doc, pos, format) : null;
    const visualAnchor = kept(selection.anchor) ?? toVisual(sourceAnchor, anchorAssoc);
    const visualHead = kept(selection.head) ?? toVisual(sourceHead, headAssoc);

    const scrollPort = view.dom.closest(".pm-app-scroll");
    let scrollAnchor = null;
    if (scrollPort) {
      const bounds = scrollPort.getBoundingClientRect();
      const page = view.dom.getBoundingClientRect();
      const y = Math.min(bounds.bottom - 24, bounds.top + Math.max(40, bounds.height * 0.32));
      const point = view.posAtCoords({ left: Math.min(page.right - 12, page.left + 80), top: y });
      if (point) {
        const offset = toNative(point.pos, 1);
        if (offset != null) {
          try { scrollAnchor = { offset, y: view.coordsAtPos(point.pos).top }; } catch { /* Ignore a transient boundary. */ }
        }
      }
    }

    let restoredNodeSelection = false;
    if (selection instanceof NodeSelection && visualAnchor != null) {
      const candidate = tr.doc.nodeAt(visualAnchor);
      if (candidate?.type === selection.node.type && NodeSelection.isSelectable(candidate)) {
        try { tr.setSelection(NodeSelection.create(tr.doc, visualAnchor)); restoredNodeSelection = true; } catch { /* Fall back to a nearby text selection. */ }
      }
    }
    if (!restoredNodeSelection) {
      if (visualAnchor != null && visualHead != null) {
        tr.setSelection(graphemeSelection(tr.doc, visualAnchor, visualHead, anchorAssoc, headAssoc));
      } else {
        tr.setSelection(Selection.near(tr.doc.resolve(snapCaret(tr.doc, Math.min(selection.from, tr.doc.content.size)))));
      }
    }
    tr.setMeta("addToHistory", false).setMeta("contextReconcile", true);
    updating = true;
    try {
      draft = nextSource;
      view.dispatch(tr);
      committedState = view.state;
      pendingTransactions = [];
      refreshPreviews(draft);
      cellIntegration?.refresh();
      refreshReview();
    } finally {
      updating = false;
    }
    if (scrollRestoreFrame) cancelAnimationFrame(scrollRestoreFrame);
    scrollRestoreFrame = scrollAnchor && scrollPort?.isConnected ? requestAnimationFrame(() => {
      scrollRestoreFrame = 0;
      if (view.isDestroyed || !scrollPort.isConnected) return;
      const pos = nextMap.toVisual(scrollAnchor.offset, 1);
      if (pos == null) return;
      try { scrollPort.scrollTop += view.coordsAtPos(pos).top - scrollAnchor.y; } catch { /* The boundary may not render. */ }
    }) : 0;
  }

  const finishComposition = () => {
    const session = composition.finish();
    if (!session || view.isDestroyed) return;
    let state = view.state;
    const sourceChanged = session.latestSource !== session.source;
    const unsafe = compositionUnsafe;
    compositionUnsafe = false;
    if (unsafe) {
      compositionTransactions = [];
      retainRejectedDraft(state, "composition-conflict");
      if (sourceChanged) setSource(session.latestSource);
      return;
    }
    if (!compositionTransactions.some(transaction => transaction.docChanged)) {
      compositionTransactions = [];
      if (sourceChanged) setSource(session.latestSource);
      return;
    }
    let completedTransactions = compositionTransactions.slice();
    if (!plannerMode) {
      if (sourceChanged) {
        retainRejectedDraft(state, "composition-conflict");
        setSource(session.latestSource);
        return;
      }
      const baseSource = session.source;
      const contextChanged = transactionChangesContextDefinition(completedTransactions, format);
      draft = serialize(state.doc.toJSON(), format);
      committedState = state;
      const accepted = onChange(draft) !== false;
      refreshPreviews(draft);
      cellIntegration?.refresh();
      refreshReview();
      if (accepted && contextChanged) reconcileAfterCommit({
        sourceForMap: baseSource, nextSource: draft, changes: sourceChangeBetween(baseSource, draft),
        transactions: completedTransactions,
      });
      return;
    }
    const emptied = dropEmptied(state, completedTransactions);
    state = emptied.state;
    if (emptied.transactions !== completedTransactions) completedTransactions = [...emptied.transactions];
    if (pendingTransactions.length) {
      // A cancelled composition leaves the document as Enter made it, so that Enter still waits for its text.
      // So does one that gave only spaces after a list.
      const waiting = typeof pendingTransactions[0].getMeta("pendingParagraph")?.leftFrom === "string" &&
        waitAgain([...pendingTransactions, ...completedTransactions], state);
      if (waiting || sameTextLayout(state.doc, pendingTransactions[0].doc)) {
        compositionTransactions = [];
        if (waiting) view.updateState(waiting);
        if (sourceChanged) setSource(session.latestSource);
        else view.dispatch(resumePending(pendingTransactions[0], view.state.tr));
        return;
      }
      const withdrawn = withdrawPending(session.state, pendingTransactions, completedTransactions, state);
      completedTransactions = withdrawn?.transactions ?? [...pendingTransactions, ...completedTransactions];
      pendingTransactions = [];
      if (withdrawn) view.updateState(state = withdrawn.state);
    }
    let plan;
    try {
      plan = planTransaction({
        before: session.state,
        after: state,
        source: session.source,
        format,
        map: getSnapshot(session.source).map,
        transactions: completedTransactions,
      });
    } catch { plan = { reason: "planner-failed" }; }
    compositionTransactions = [];
    if (plan.reason) {
      retainRejectedDraft(state, plan.reason, plan, session.source);
      if (sourceChanged) setSource(session.latestSource);
      return;
    }
    if (!sourceChanged) {
      let committed = false;
      try { committed = onChange({ ...plan, baseSource: session.source }) === true; } catch { committed = false; }
      if (!committed) {
        retainRejectedDraft(state, "source-changed");
        return;
      }
      const advancedSnapshot = snapshots.advancePlainWordEdit({ source: session.source, plan, beforeDoc: session.state.doc, afterDoc: state.doc, format, transactions: completedTransactions });
      draft = plan.source;
      committedState = view.state;
      if (plan.source === session.source) snapshots.clear();
      pendingTransactions = [];
      cellIntegration?.refresh();
      refreshReview(Boolean(advancedSnapshot));
      refreshPreviews(draft);
      if (transactionChangesContextDefinition(completedTransactions, format)) reconcileAfterCommit({
        sourceForMap: session.source, nextSource: plan.source, changes: plan.changes, transactions: completedTransactions,
      });
      showEmptyRow(emptied.place);
      return;
    }
    const rebased = rebaseCompositionChanges(plan.changes, session.mappings, session.latestSource, session.source);
    if (!rebased) {
      retainCompositionProposal(state, plan, session);
      setSource(session.latestSource);
      return;
    }
    const rebasedPlan = { changes: rebased.changes, source: rebased.source, baseSource: session.latestSource };
    let committed = false;
    try { committed = onChange(rebasedPlan) === true; } catch { committed = false; }
    if (!committed) {
      retainCompositionProposal(state, plan, session);
      setSource(session.latestSource);
      return;
    }
    const currentMap = getSnapshot(plan.source).map;
    const selection = view.state.selection;
    const assoc = selection.empty ? 1 : selection.head >= selection.anchor ? 1 : -1;
    const compositionOffset = currentMap.toSource(selection.head, assoc);
    const rebasedOffset = mapCompositionPosition(compositionOffset, plan.changes, session.mappings, rebased.changes, assoc);
    draft = rebased.source;
    setSource(rebased.source, null, Number.isInteger(rebasedOffset) ? { sourceOffset: rebasedOffset } : null);
    pendingTransactions = [];
  };

  const view = new EditorView(surface, {
    state: initialState.reconfigure({ plugins: plugins() }),
    dispatchTransaction(tr) {
      const before = view.state;
      const moved = plannerMode && !composition.active && !addsDocumentName(tr) ? splitPendingDrop(pendingTransactions, tr) : null;
      if (moved) {
        view.dispatch(before.tr.step(moved[0]));
        const cut = view.state.tr.step(moved[1]);
        if (sameTextLayout(cut.doc, tr.doc)) cut.setSelection(Selection.fromJSON(cut.doc, tr.selection.toJSON()));
        view.dispatch(cut);
        return;
      }
      const applied = before.applyTransaction(tr);
      let state = applied.state;
      view.updateState(state);
      const changed = applied.transactions.some(transaction => transaction.docChanged);
      if (changed && !updating) {
        if (composition.active) {
          compositionTransactions.push(...applied.transactions);
          if (tr.docChanged || tr.selectionSet || tr.storedMarksSet) notifySelection(view.state);
          return;
        }
        if (!plannerMode) {
          const baseSource = draft;
          const contextChanged = transactionChangesContextDefinition(applied.transactions, format);
          draft = serialize(state.doc.toJSON(), format);
          committedState = state;
          const accepted = onChange(draft) !== false;
          refreshPreviews(draft);
          cellIntegration?.refresh();
          refreshReview();
          if (accepted && contextChanged) reconcileAfterCommit({
            sourceForMap: baseSource, nextSource: draft,
            changes: sourceChangeBetween(baseSource, draft), transactions: applied.transactions.slice(),
          });
          if (tr.docChanged || tr.selectionSet || tr.storedMarksSet) notifySelection(view.state);
          return;
        }
        const emptied = dropEmptied(state, applied.transactions);
        state = emptied.state;
        keepPendingBlank(before, emptied.transactions, state);
        const withdrawn = withdrawPending(committedState, pendingTransactions, emptied.transactions, state);
        if (withdrawn) {
          pendingTransactions = [];
          view.updateState(state = withdrawn.state);
        }
        pendingTransactions.push(...(withdrawn ?? emptied).transactions);
        if (tr.getMeta("pendingParagraph")?.action === "create") {
          notifySelection(view.state);
          return;
        }
        const baseSource = draft;
        const transactionsToCommit = pendingTransactions.slice();
        const waiting = waitAgain(pendingTransactions, state), afterList = typeof pendingTransactions[0]?.getMeta("pendingParagraph")?.leftFrom === "string";
        let plan;
        try {
          const snapshot = getSnapshot(baseSource);
          // Spaces after a list could read back as part of its last item.
          plan = waiting && afterList ? { reason: "no-text-yet" }
            : planTransaction({ before: committedState, after: state, source: baseSource, format, map: snapshot.map, transactions: transactionsToCommit });
        } catch {
          plan = { reason: "planner-failed" };
        }
        if (plan.reason && waiting) {
          const spaces = state.selection.$from.parent.textContent;
          view.updateState(waiting);
          pendingTransactions = [transactionsToCommit[0]];
          // A blank paragraph between top-level blocks can hold them. Elsewhere Enter waits for the first letter.
          if (!afterList && waiting.selection.$from.depth === 1) keepPendingBlank(waiting);
          if (!pendingTransactions.length) return view.dispatch(view.state.tr.insertText(spaces));
        } else if (plan.reason && transactionsToCommit.length === applied.transactions.length && touchesEmptyDiv(transactionsToCommit)) {
          // The source cannot hold half an empty div, and a hidden comment in it has to stay. The edit does nothing.
          pendingTransactions = [];
          view.updateState(committedState);
        } else if (plan.reason) {
          retainRejectedDraft(state, plan.reason, plan, baseSource);
        } else {
          let committed = false;
          try { committed = onChange({ ...plan, baseSource, isolateUndo: tr.getMeta("isolateUndo") }) === true; } catch { committed = false; }
          if (committed !== true) {
            retainRejectedDraft(state, "source-changed");
          } else {
            const advancedSnapshot = snapshots.advancePlainWordEdit({
              source: baseSource, plan, beforeDoc: committedState.doc, afterDoc: state.doc, format, transactions: transactionsToCommit,
            });
            draft = plan.source;
            if (typeof recoverableDraft === "string") {
              recoverableDraft = null;
              try { onRejectedDraft(null, null); } catch { /* Commit already succeeded. */ }
            } else {
              staleDialogDraftFor(draft);
              if (!recoverableDraft) {
                try { onRejectedDraft(null, null); } catch { /* Commit already succeeded. */ }
              }
            }
            committedState = state;
            // A space typed over fixed-width table padding leaves the source
            // unchanged, but the cached document no longer matches the view.
            if (plan.source === baseSource) snapshots.clear();
            pendingTransactions = [];
            cellIntegration?.refresh();
            refreshReview(Boolean(advancedSnapshot));
            refreshPreviews(draft);
            if (transactionChangesContextDefinition(transactionsToCommit, format)) reconcileAfterCommit({
              sourceForMap: baseSource, nextSource: plan.source, changes: plan.changes, transactions: transactionsToCommit,
            });
            showEmptyRow(emptied.place);
          }
        }
      } else if (!changed && !pendingTransactions.length && !updating) {
        committedState = state;
      }
      if (tr.docChanged || tr.selectionSet || tr.storedMarksSet) notifySelection(view.state);
    },
    attributes: { class: "pm-content", role: "textbox", "aria-multiline": "true", "aria-label": text.document },
    clipboardTextSerializer: slice => visibleClipboardText(slice, format),
    nodeViews: {
      ...(cellIntegration?.nodeViews || {}),
      paragraph: (node, view, getPos) => footnoteDefinitionNodeView({ node, view, getPos, label: text.editSource, open: context => objectEditor.open(context) }),
      math_inline: (node, view, getPos) => mathNodeView({ node, view, getPos, label: text.editMath, open: context => objectEditor.open(context), typstRenderer: previews.typstRenderer }),
      math_display: (node, view, getPos) => mathNodeView({ node, view, getPos, label: text.editMath, actionLabel: text.editSource, display: true, open: context => objectEditor.open(context), typstRenderer: previews.typstRenderer }),
      citation: (node, view, getPos) => atomNodeView({ node, view, getPos, label: text.editCitation, className: "pm-citation", open: context => objectEditor.open(context) }),
      literal: (node, view, getPos) => ["markdown", "quarto"].includes(node.attrs.format) && /^\[\^[^\]\r\n]+\]$/.test(node.attrs.raw || "")
        ? atomNodeView({ node, view, getPos, label: text.editSource, className: "pm-raw-inline", open: context => objectEditor.open(context) })
        : null,
      raw_inline: (node, view, getPos) => atomNodeView({ node, view, getPos, label: text.editSource, className: "pm-raw-inline", open: context => objectEditor.open(context) }),
      raw_block: (node, view, getPos) => atomNodeView({ node, view, getPos, label: text.editSource, className: "pm-raw", open: context => objectEditor.open(context) }),
      figure: (node, view, getPos) => figureNodeView({
        node, view, getPos, label: text.figure, actionLabel: text.editSource, openFrame: pos => frameEditor.open(pos),
        imageUrl: project ? (src) => {
          const current = project();
          const path = resolvePath(current?.main?.includes("/") ? current.main.slice(0, current.main.lastIndexOf("/")) : "", src);
          return current?.assetUrl?.(path) ?? null;
        } : null,
      }),
      table: (node, view, getPos) => tableNodeView({ node, view, getPos, actionLabel: text.editSource, openFrame: pos => frameEditor.open(pos) }),
      container: (node, view, getPos) => containerNodeView({ node, view, getPos, label: text.containerTitle, cardLabel: text.card, actionLabel: text.editSource, format, openFrame: pos => frameEditor.open(pos) }),
    },
    handleKeyDown(_view, event) {
      if (event.key === "Escape" && objectEditor.close()) return true;
      if (event.key === "Enter" && view.state.selection instanceof NodeSelection) return objectEditor.open();
      return false;
    },
    handleDOMEvents: {
      keydown(currentView, event) {
        if ((event.key === "Home" || event.key === "End") && !event.isComposing && !currentView.composing) {
          // ProseMirror's recent-focus guard treats a DOM selection at the
          // document start as an accidental browser reset. Home immediately
          // after a click is intentional navigation, including in the first
          // title. Disarm only that guard and let the browser perform its
          // native wrapped-line, bidi and Shift-selection movement.
          const input = /** @type {any} */ (currentView).input;
          if (typeof input?.lastFocus === "number") input.lastFocus = 0;
        }
        return false;
      },
      beforeinput(_view, event) {
        if (!event.cancelable || event.isComposing || view.composing || event.inputType !== "insertText" || event.data !== " ") return false;
        const selection = view.state.selection;
        if (!selection.empty) return false;
        let inTableCell = false;
        for (let depth = selection.$from.depth; depth > 0; depth--) {
          if (selection.$from.node(depth).type.name === "table_cell") { inTableCell = true; break; }
        }
        if (!inTableCell) return false;
        event.preventDefault();
        view.dispatch(view.state.tr.insertText(" ", selection.from, selection.to));
        return true;
      },
      compositionstart() {
        if (compositionFinishTimer != null) {
          clearTimeout(compositionFinishTimer);
          compositionFinishTimer = null;
          finishComposition();
        }
        if (composition.active) finishComposition();
        keepPendingBlank(view.state);
        // finishComposition plans a lone Enter together with the composed text.
        compositionUnsafe = pendingTransactions.length > 1 ||
          pendingTransactions.length === 1 && pendingTransactions[0].getMeta("pendingParagraph")?.action !== "create";
        compositionTransactions = [];
        composition.begin(draft, compositionUnsafe ? view.state : committedState);
        return false;
      },
      compositionend() {
        if (compositionFinishTimer != null) clearTimeout(compositionFinishTimer);
        compositionFinishTimer = setTimeout(() => {
          compositionFinishTimer = null;
          finishComposition();
        }, 0);
        return false;
      },
    },
  });
  committedState = view.state;
  // Visual mode may be opened from a source caret well below the fold. Restore
  // that native location into view without focusing or changing document text.
  if (initialSourceSelection) keepPositionVisible(view, view.state.selection.head);

  // Commit a source change that regroups blocks, which no single document transaction describes.
  const replaceSource = (change, next) => {
    keepPendingBlank(view.state);
    if (!plannerMode || view.composing || pendingTransactions.length) return false;
    let committed = false;
    try { committed = onChange({ changes: [change], source: next, baseSource: draft, isolateUndo: true }) === true; } catch { committed = false; }
    if (committed) setSource(next, null, { sourceOffset: change.from });
    return committed;
  };
  const objectControls = makeObjectEditor(view, text, { getSource: () => draft, onDraft: retainDialogDraft });
  objectEditor.open = objectControls.open;
  objectEditor.close = objectControls.close;
  const frameControls = makeFrameSourceEditor(view, text, { getSource: () => draft, getSnapshot, format, onDraft: retainDialogDraft, replaceSource });
  frameEditor.open = frameControls.open;
  frameEditor.close = frameControls.close;
  function notifySelection(state) {
    const sel = state.selection;
    const $from = sel.$from;
    const block = $from.parent;
    const marks = state.storedMarks ?? $from.marks();
    onSelect({
      level: block.type.name === "heading" ? block.attrs.level : 0,
      maxHeading: format === "latex" && !state.doc.attrs.latexBookLike ? 5 : 6,
      strong: marks.some(mark => mark.type.name === "strong"),
      em: marks.some(mark => mark.type.name === "em"),
      from: sel.from,
      to: sel.to,
    });
  }

  host.pmEditor = view;
  refreshPreviews(draft);
  notifySelection(view.state);
  const setSource = (next, sourceChanges = null, selectionOverride = null) => {
    if (composition.deferSource(next, sourceChanges)) return;
    staleDialogDraftFor(next);
    objectEditor.close({ stale: next !== draft, restore: false });
    frameEditor.close({ stale: next !== draft, restore: false });
    const parseNext = () => format === "latex" ? latexSourceSnapshot(snapshots, draft, next, sourceChanges) : getSnapshot(next);
    const left = leaveWaiting(committedState, pendingTransactions, view.state);
    const resumed = !left && !selectionOverride && pendingTransactions.length ? resumeAfterList({
      pending: pendingTransactions, map: getSnapshot(draft).map, parseNext, source: draft, next, changes: sourceChanges, format,
    }) : null;
    if (!resumed) keepPendingBlank(view.state);
    if (left && pendingTransactions.length) {
      view.updateState(committedState = left);
      pendingTransactions = [];
    }
    const oldDoc = view.state.doc;
    const selectionState = pendingTransactions.length ? committedState : view.state;
    const oldSelection = selectionState.selection;
    const oldMap = getSnapshot(draft).map;
    const parsedSnapshot = resumed?.snapshot ?? parseNext();
    const blank = resumed ? resumed.caret && { snapshot: parsedSnapshot, caret: resumed.caret } : !plannerMode || selectionOverride ? null : keepBlankParagraph({
      snapshots, snapshot: parsedSnapshot, selection: oldSelection, map: oldMap, before: draft, after: next, changes: sourceChanges, format,
    });
    const nextSnapshot = blank?.snapshot ?? parsedSnapshot;
    const doc = nextSnapshot.doc;
    // When source changes arrive from collaboration or the source editor,
    // keep the same native position at the same screen coordinate. A fixed
    // scrollTop is unstable when edits above the viewport change page height.
    const scrollPort = view.dom.closest(".pm-app-scroll");
    let scrollAnchor = null;
    if (scrollPort) {
      const bounds = scrollPort.getBoundingClientRect();
      const page = view.dom.getBoundingClientRect();
      const y = Math.min(bounds.bottom - 24, bounds.top + Math.max(40, bounds.height * 0.32));
      const point = view.posAtCoords({ left: Math.min(page.right - 12, page.left + 80), top: y });
      const offset = point ? oldMap.toSource(point.pos, 1) : null;
      if (offset != null) {
        try { scrollAnchor = { offset, y: view.coordsAtPos(point.pos).top }; } catch { /* Ignore a transient non-rendered boundary. */ }
      }
    }
    const active = selectionState.storedMarks ?? oldSelection.$head.marks();
    const anchorAssoc = oldSelection.empty ? (active.length ? -1 : 1) : oldSelection.anchor <= oldSelection.head ? -1 : 1;
    const headAssoc = oldSelection.empty ? anchorAssoc : oldSelection.head >= oldSelection.anchor ? 1 : -1;
    let sourceAnchor = selectionOverride?.sourceOffset ?? oldMap.toSource(oldSelection.anchor, anchorAssoc);
    let sourceHead = selectionOverride?.sourceOffset ?? oldMap.toSource(oldSelection.head, headAssoc);
    if (sourceAnchor != null && sourceHead != null && sourceChanges?.mapPos) {
      sourceAnchor = sourceChanges.mapPos(sourceAnchor, anchorAssoc);
      sourceHead = sourceChanges.mapPos(sourceHead, headAssoc);
    }
    const nextMap = nextSnapshot.map;
    if (scrollAnchor && sourceChanges?.mapPos) scrollAnchor.offset = sourceChanges.mapPos(scrollAnchor.offset, 1);
    const visualAnchor = blank?.caret ?? (sourceAnchor == null ? null : nextMap.toVisualCaret(sourceAnchor, anchorAssoc));
    const visualHead = blank?.caret ?? (sourceHead == null ? null : nextMap.toVisualCaret(sourceHead, headAssoc));
    const tr = closeHistory(view.state.tr).replaceWith(0, oldDoc.content.size, doc.content);
    for (const [key, value] of Object.entries(doc.attrs)) tr.setDocAttribute(key, value);
    if (plannerMode) tr.setMeta("addToHistory", false);
    if (visualAnchor != null && visualHead != null) {
      tr.setSelection(graphemeSelection(tr.doc, visualAnchor, visualHead, anchorAssoc, headAssoc));
    } else {
      tr.setSelection(Selection.near(tr.doc.resolve(snapCaret(tr.doc, Math.min(oldSelection.from, tr.doc.content.size)))));
    }
    updating = true;
    try {
      draft = next;
      view.dispatch(tr);
      view.dispatch(closeHistory(view.state.tr));
      committedState = view.state;
      pendingTransactions = [];
      refreshPreviews(draft);
      cellIntegration?.refresh();
      refreshReview();
    } finally {
      updating = false;
    }
    if (resumed?.wait) view.dispatch(resumed.wait(view.state));
    if (scrollRestoreFrame) cancelAnimationFrame(scrollRestoreFrame);
    scrollRestoreFrame = scrollAnchor && scrollPort?.isConnected ? requestAnimationFrame(() => {
      scrollRestoreFrame = 0;
      if (view.isDestroyed || !scrollPort.isConnected) return;
      const pos = nextMap.toVisual(scrollAnchor.offset, 1);
      if (pos == null) return;
      try { scrollPort.scrollTop += view.coordsAtPos(pos).top - scrollAnchor.y; } catch { /* The position may be a non-rendered opaque boundary. */ }
    }) : 0;
    notifySelection(view.state);
  };
  const insertCitation = key => {
    const insertion = nativeCitation(format, key);
    const selection = view.state.selection;
    const marks = view.state.storedMarks ?? selection.$from.marks();
    if (!insertion || view.composing || !selection.empty || !selection.$from.parent.inlineContent ||
        ["metadata_title", "metadata_field"].includes(selection.$from.parent.type.name) || marks.some(mark => mark.type.name === "code") || pendingTransactions.length) return false;
    const map = getSnapshot(draft).map;
    const assoc = view.state.storedMarks?.length ? -1 : 1;
    const blank = blankParagraphPadding(map, selection.head, draft, format);
    const from = blank ? blank.offset : map.toSource(selection.head, assoc);
    if (!Number.isInteger(from) || !blank && map.toVisual(from, assoc) !== selection.head ||
        (map.spans || []).some(span => from > span.from && from < span.to)) return false;
    const change = { from, to: from, expected: "", insert: (blank?.before ?? "") + insertion + (blank?.after ?? "") };
    const next = draft.slice(0, from) + change.insert + draft.slice(from);
    let committed = false;
    try { committed = onChange({ changes: [change], source: next, baseSource: draft }) === true; }
    catch { committed = false; }
    if (!committed) return false;
    setSource(next, null, { sourceOffset: from + (blank?.before.length ?? 0) + insertion.length });
    return true;
  };
  return {
    view,
    focus: () => view.focus(),
    find(query, direction = 1, restart = false) {
      const needle = String(query ?? "");
      if (!needle) return null;
      let searchable = "";
      const starts = [], ends = [], positionToIndex = new Map();
      const appendText = (value, fromAt, toAt) => {
        for (let offset = 0; offset < value.length; offset++) {
          const index = searchable.length;
          searchable += value[offset] === "\n" || value[offset] === "\r" ? " " : value[offset];
          const from = fromAt(offset), to = toAt(offset);
          starts.push(from);
          ends.push(to);
          if (from != null && !positionToIndex.has(from)) positionToIndex.set(from, index);
          if (to != null) positionToIndex.set(to, index + 1);
        }
      };
      let hadTextBlock = false;
      view.state.doc.descendants((block, blockPos) => {
        if (!block.isTextblock) return true;
        if (hadTextBlock) {
          searchable += "\n";
          starts.push(null);
          ends.push(null);
        }
        hadTextBlock = true;
        block.descendants((child, relativePos) => {
          const childPos = blockPos + 1 + relativePos;
          if (child.isText) {
            appendText(child.text, offset => childPos + offset, offset => childPos + offset + 1);
          } else if (child.isInline && child.isAtom) {
            const visible = view.nodeDOM(childPos)?.textContent ?? "";
            appendText(visible, () => childPos, () => childPos + child.nodeSize);
            return false;
          }
          return true;
        });
        return false;
      });
      const folded = foldedSearchText(searchable);
      const haystack = folded.value;
      const queryText = needle.toLocaleLowerCase();
      const matches = [];
      for (let at = haystack.indexOf(queryText); at >= 0; at = haystack.indexOf(queryText, at + Math.max(1, queryText.length))) {
        const originalAt = folded.starts ? folded.starts[at] : at;
        const originalEnd = folded.ends ? folded.ends[at + queryText.length - 1] : at + queryText.length;
        const from = starts[originalAt], to = ends[originalEnd - 1];
        if (from != null && to != null) matches.push({ at: originalAt, from, to });
      }
      if (!matches.length) return { current: 0, total: 0 };
      const selection = view.state.selection;
      const cursorPos = direction < 0 ? selection.from : selection.to;
      const cursor = restart ? (direction < 0 ? searchable.length : 0) : positionToIndex.get(cursorPos) ?? (direction < 0 ? searchable.length : 0);
      const found = direction < 0
        ? [...matches].reverse().find(match => match.at < cursor) ?? matches[matches.length - 1]
        : matches.find(match => match.at >= cursor) ?? matches[0];
      const index = matches.indexOf(found);
      view.dispatch(view.state.tr.setSelection(graphemeSelection(view.state.doc, found.from, found.to)).scrollIntoView());
      return { current: index + 1, total: matches.length };
    },
    setVim(enabled) {
      const next = Boolean(enabled);
      if (next === vimEnabled) return;
      vimEnabled = next;
      view.updateState(view.state.reconfigure({ plugins: plugins() }));
      if (!next) onMode("insert");
    },
    setReview(next = {}) {
      reviewData = { ...reviewData, ...next };
      refreshReview();
    },
    setQuartoResults(next, revision = "") {
      cellIntegration?.setResults(next, revision);
    },
    selectSource(anchor, head = anchor, focus = true, flashMs = 0) {
      const doc = view.state.doc;
      const map = getSnapshot(draft).map;
      const anchorAssoc = anchor === head ? 1 : anchor < head ? -1 : 1;
      const headAssoc = head >= anchor ? 1 : -1;
      const visualAnchor = map.toVisualCaret(anchor, anchorAssoc);
      const visualHead = map.toVisualCaret(head, headAssoc);
      if (visualAnchor == null || visualHead == null) return false;
      const tr = view.state.tr.setSelection(graphemeSelection(doc, visualAnchor, visualHead, anchorAssoc, headAssoc));
      const { $head } = tr.selection;
      if (landingTimer) {
        clearTimeout(landingTimer);
        landingTimer = 0;
        tr.setMeta(landingKey, DecorationSet.empty);
      }
      if (flashMs > 0 && $head.depth) {
        const mark = Decoration.node($head.before(), $head.after(), { class: "pm-landing-flash" });
        tr.setMeta(landingKey, DecorationSet.create(doc, [mark]));
        landingTimer = setTimeout(() => {
          landingTimer = 0;
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(landingKey, DecorationSet.empty));
        }, flashMs);
      }
      view.dispatch(tr.scrollIntoView());
      keepPositionVisible(view, visualHead, 24, true);
      if (focus) view.focus();
      return true;
    },
    command(name) {
      const cmd = commands[name];
      if (typeof cmd === "function") {
        view.focus();
        const done = cmd(view.state, view.dispatch, view);
        view.focus();
        return done;
      }
    },
    insertCitation,
    resumeDraft(record) {
      const resumed = record?.kind === "object" ? objectControls.resume(record)
        : record?.kind === "frame" ? frameControls.resume(record) : false;
      if (resumed) clearRetainedDraft(record);
      return resumed;
    },
    discardDraft(record) {
      const restore = pendingTransactions.length > 0 && typeof recoverableDraft === "string" && recoverableDraft === record?.source;
      clearRetainedDraft(record);
      if (restore) setSource(draft);
    },
    getSource: () => draft,
    getRecoverableDraft: () => recoverableDraft,
    getSourceSelection() {
      const state = pendingTransactions.length ? committedState : view.state;
      const selection = state.selection;
      const map = getSnapshot(draft).map;
      const active = state.storedMarks ?? selection.$head.marks();
      const anchorAssoc = selection.empty ? (active.length ? -1 : 1) : selection.anchor <= selection.head ? 1 : -1;
      const headAssoc = selection.empty ? anchorAssoc : selection.head >= selection.anchor ? -1 : 1;
      const anchor = map.toSource(selection.anchor, anchorAssoc);
      const head = map.toSource(selection.head, headAssoc);
      return anchor == null || head == null ? null : { anchor, head, anchorAssoc, headAssoc };
    },
    setSource,
    destroy() {
      if (landingTimer) clearTimeout(landingTimer);
      if (scrollRestoreFrame) cancelAnimationFrame(scrollRestoreFrame);
      if (compositionFinishTimer != null) clearTimeout(compositionFinishTimer);
      if (composition.active && compositionTransactions.some(transaction => transaction.docChanged)) {
        retainRejectedDraft(view.state, "composition-interrupted");
      }
      composition.cancel();
      compositionTransactions = [];
      objectEditor.close({ restore: false });
      frameEditor.close({ restore: false });
      previewGeneration++;
      previews.destroy();
      cellIntegration?.destroy();
      view.destroy();
      host.replaceChildren();
      delete host.pmEditor;
    },
  };
}
