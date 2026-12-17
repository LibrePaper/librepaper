import { createReviewPlugin, updateReview } from "../prosemirror/review.js";
import { reviewMap } from "./review-map.js";
import { visualVim } from "../prosemirror/vim.js";
import { schema, projection, visibleText } from "./projection.js";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { keymap } from "prosemirror-keymap";
import { ReplaceStep } from "prosemirror-transform";
import { m } from "../paraglide/messages.js";
import { parseDocument } from "./parse.js";
import { planEdit, planSpan } from "./model.js";
import { sourceRange } from "./clipboard.js";
import { createSourceOverlay } from "./overlay.js";
import { renderObject } from "./render.js";
import { figureNodeView } from "./figure.js";
import { loadTypst } from "../prosemirror/engines.js";
import "./view.css";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// Decoded escape fields expose only their two proven native endpoints.
const nativeLocal = (field, offset) => field.value == null ? offset
  : offset === 0 ? 0 : field.text.length;
const visualLocal = (field, offset) => field.value == null ? offset
  : offset <= 0 ? 0 : visibleText(field).length;

/** Lazily own the same native Typst compiler used by V1 previews. */
export function createNativeMathRenderer(project = null, getSource = () => "") {
  let pending, owned, destroyed = false;
  return {
    async render(source, { signal }) {
      pending ??= loadTypst(project).then(renderer => {
        if (destroyed) { renderer.destroy(); return null; }
        owned = renderer;
        return renderer;
      });
      const renderer = await pending;
      if (!renderer || destroyed || signal.aborted) return null;
      const files = project?.() ?? { main: "main.typ", texts: { "main.typ": getSource() }, assets: {} };
      await renderer.prepare(files, "", () => {});
      if (destroyed || signal.aborted) return null;
      return renderer.render(source);
    },
    destroy() { destroyed = true; owned?.destroy(); owned = null; },
  };
}

/**
 * @typedef {Object} EditorOptions
 * @property {string} [source]
 * @property {"latex" | "typst" | "markdown" | "quarto"} [format]
 * @property {(plan: NonNullable<ReturnType<typeof planEdit>> & {baseSource: string, isolateUndo?: boolean}) => boolean} [onChange]
 * @property {() => boolean} [onUndo]
 * @property {() => boolean} [onRedo]
 * @property {object} [review]
 * @property {boolean} [vim]
 * @property {(mode: string) => void} [onMode]
 * @property {(keys: string) => void} [onUnsupported]
 * @property {() => void} [onSearch]
 * @property {(path: string) => string | null | Promise<string | null>} [resolveImage]
 * @property {(source: string, options: {inline: boolean, signal: AbortSignal}) => string | null | Promise<string | null>} [renderTypst]
 * @property {(selection: {anchor: number | null, head: number | null, from: number | null, to: number | null}) => void} [onSelection]
 */

/**
 * Native source is authoritative; the host accepts guarded plans and owns history.
 * @param {HTMLElement & {pmV2?: {view: EditorView, getSnapshot: () => ReturnType<typeof parseDocument>}}} host
 * @param {EditorOptions} options
 */
export function createEditor(host, { source = "", format = "markdown", onChange = () => false,
  onUndo = () => false, onRedo = () => false, review = null, vim = false, onMode = () => {}, onUnsupported = () => {}, onSearch = () => {}, onSelection = () => {}, renderTypst, resolveImage } = {}) {
  let snapshot, ranges, objects, view, overlay, renderContext = "";
  let reviewData = review, reviewSource = source, reviewDoc, mappedReview;
  // Only current projection coordinates reach the shared presentation plugin.
  // A source change withholds old host ranges until setReview supplies fresh ones.
  const reviewState = () => reviewSource === source && reviewData ? { ...reviewData, source, format } : null;
  const lookupReview = () => ({ source, format, doc: reviewDoc,
    map: mappedReview ??= reviewMap(snapshot, ranges, objects, reviewDoc) });
  /** @type {Set<() => void>} */
  const objectRefreshers = new Set();
  const nativeMath = format === "typst" && !renderTypst ? createNativeMathRenderer(null, () => source) : null;
  const renderNative = renderTypst ?? nativeMath?.render;
  const fieldFor = (from, to = from) => snapshot.fields.find(field => {
    const range = ranges.get(field.id);
    return range && from >= range.from && to <= range.to;
  });
  const nativeAt = (pos, assoc = 1) => {
    const candidates = snapshot.fields.filter(field => {
      const range = ranges.get(field.id);
      return range && pos >= range.from && pos <= range.to;
    });
    const field = assoc < 0 ? candidates.at(-1) : candidates[0];
    return field ? field.from + nativeLocal(field, pos - ranges.get(field.id).from) : null;
  };
  const notify = () => onSelection({ anchor: nativeAt(view.state.selection.anchor), head: nativeAt(view.state.selection.head),
    from: nativeAt(view.state.selection.from), to: nativeAt(view.state.selection.to) });
  const selectionAt = (doc, offset) => {
    let field = null, distance = Infinity;
    for (const candidate of snapshot.fields) {
      if (!ranges.has(candidate.id)) continue;
      const gap = offset < candidate.from ? candidate.from - offset : offset > candidate.to ? offset - candidate.to : 0;
      if (gap < distance) { field = candidate; distance = gap; }
    }
    if (!field) return TextSelection.atStart(doc);
    const range = ranges.get(field.id);
    const text = visibleText(field);
    let local = Math.min(text.length, Math.max(0, visualLocal(field, offset - field.from)));
    if (local > 0 && local < text.length && /[^\x20-\x7e]/.test(text)) {
      const cluster = segmenter.segment(text).containing(local);
      if (cluster && cluster.index < local) local = cluster.index + cluster.segment.length;
    }
    return TextSelection.create(doc, range.from + local);
  };
  const getSourceSelection = () => {
    const anchor = nativeAt(view.state.selection.anchor), head = nativeAt(view.state.selection.head);
    return Number.isInteger(anchor) && Number.isInteger(head) ? { anchor, head } : null;
  };
  const selectionFor = (doc, value) => {
    if (value && typeof value === "object") {
      const anchor = selectionAt(doc, value.anchor).anchor, head = selectionAt(doc, value.head).head;
      return TextSelection.between(doc.resolve(anchor), doc.resolve(head));
    }
    return selectionAt(doc, value ?? 0);
  };
  const transactionSelection = (doc, transaction) => {
    if (!(transaction?.selection instanceof TextSelection) || doc.content.size !== transaction.doc.content.size) return null;
    for (const pos of [transaction.selection.anchor, transaction.selection.head]) {
      const expected = transaction.doc.resolve(pos), actual = doc.resolve(pos);
      if (expected.depth !== actual.depth || expected.parent.type !== actual.parent.type || expected.parent.content.size !== actual.parent.content.size ||
          expected.parent.textBetween(0, expected.parent.content.size, "", "\ufffc") !== actual.parent.textBetween(0, actual.parent.content.size, "", "\ufffc")) return null;
      for (let depth = 0; depth < actual.depth; depth++) if (expected.index(depth) !== actual.index(depth) || expected.node(depth).type !== actual.node(depth).type) return null;
    }
    return TextSelection.between(doc.resolve(transaction.selection.anchor), doc.resolve(transaction.selection.head));
  };
  function setSource(next, nextFormat = format, caret = null, transaction = null) {
    const previous = view && getSourceSelection();
    overlay?.sourceChanged(next);
    if (next !== source || nextFormat !== format) reviewSource = null;
    source = next;
    format = nextFormat;
    snapshot = parseDocument(source, format);
    const projected = projection(snapshot);
    ranges = projected.ranges;
    objects = projected.objects;
    reviewDoc = projected.doc;
    mappedReview = null;
    const contextChanged = renderContext !== projected.context;
    renderContext = projected.context;
    const state = EditorState.create({ schema, doc: projected.doc, plugins: plugins(),
      selection: transactionSelection(projected.doc, transaction) ?? selectionFor(projected.doc, caret ?? previous ?? 0) });
    if (view) {
      view.updateState(state);
      if (contextChanged) for (const refresh of objectRefreshers) refresh();
      notify();
    }
    return state;
  }
  const guarded = plan => {
    if (!plan || typeof plan.source !== "string" || !Array.isArray(plan.changes)) return false;
    let written = source;
    let end = source.length;
    for (const change of [...plan.changes].sort((a, b) => b.from - a.from)) {
      if (!Number.isInteger(change.from) || !Number.isInteger(change.to) || change.from < 0 || change.to < change.from ||
          change.to > end || source.slice(change.from, change.to) !== change.expected || typeof change.insert !== "string") return false;
      written = written.slice(0, change.from) + change.insert + written.slice(change.to);
      end = change.from;
    }
    return written === plan.source;
  };
  const commit = (plan, isolateUndo = false, transaction = null) => {
    if (!guarded(plan)) return false;
    const baseSource = source;
    try { if (onChange({ ...plan, baseSource, isolateUndo }) !== true) return false; }
    catch { return false; }
    setSource(plan.source, format, plan.caret, transaction);
    return true;
  };
  const edit = op => commit(planEdit(snapshot, op), op.kind !== "replace");
  const replace = (from, to, text, transaction = null, isolateUndo = false) => {
    const field = fieldFor(from, to);
    if (!field) {
      if (!view.state.doc.resolve(from).sameParent(view.state.doc.resolve(to))) return false;
      const pieces = selectedPieces(from, to);
      return pieces ? commit(planSpan(snapshot, { pieces, text }), isolateUndo, transaction) : false;
    }
    const range = ranges.get(field.id);
    return commit(planEdit(snapshot, { kind: "replace", id: field.id, from: nativeLocal(field, from - range.from),
      to: nativeLocal(field, to - range.from), text }), isolateUndo, transaction);
  };
  const selectedPieces = (from, to) => {
    const pieces = [];
    for (const field of snapshot.fields) {
      const range = ranges.get(field.id);
      if (!range || range.from === range.to || range.to <= from || range.from >= to) continue;
      pieces.push({ at: range.from, piece: { id: field.id,
        from: nativeLocal(field, Math.max(from, range.from) - range.from),
        to: nativeLocal(field, Math.min(to, range.to) - range.from) } });
    }
    view.state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isAtom && !node.isText) pieces.push({ at: pos, piece: { ...objects.get(node.attrs.owner) } });
    });
    return pieces.sort((a, b) => a.at - b.at).map(({ piece }) => piece);
  };
  const selectedSource = (from, to) => {
    const pieces = selectedPieces(from, to);
    const range = pieces && sourceRange(snapshot, pieces);
    return range && source.slice(range.from, range.to);
  };
  // A handled event never reaches ProseMirror's HTML serializer. A refused one
  // sets no data, which leaves both the source and the system clipboard alone.
  const writeClipboard = (event, cut) => {
    const { from, to } = view.state.selection;
    if (from === to) return false;
    event.preventDefault();
    const data = event.clipboardData, text = data && selectedSource(from, to);
    if (text && (!cut || replace(from, to, "", null, true))) data.setData("text/plain", text);
    return true;
  };
  const command = kind => {
    const { from, to } = view.state.selection, field = fieldFor(from, to);
    if (!field) return false;
    const range = ranges.get(field.id);
    return edit({ kind, id: field.id, from: nativeLocal(field, from - range.from) });
  };
  const toggleMark = mark => {
    const { from, to } = view.state.selection, field = fieldFor(from, to);
    if (!field || from === to) return false;
    const range = ranges.get(field.id);
    return edit({ kind: "mark", id: field.id, from: nativeLocal(field, from - range.from), to: nativeLocal(field, to - range.from), mark });
  };
  overlay = createSourceOverlay({ host, readSource: () => source, onClose: () => view.focus(),
    replace(owner, text) {
      if (source !== owner.baseSource || source.slice(owner.from, owner.to) !== owner.expected) return false;
      const next = source.slice(0, owner.from) + text + source.slice(owner.to);
      return commit({ source: next, changes: [{ from: owner.from, to: owner.to, expected: owner.expected, insert: text }],
        caret: owner.from + text.length }, true);
    },
  });
  // An equal node keeps its view without update(), so look the range up when used.
  const openObject = id => {
    const range = objects.get(id);
    return range ? overlay.open(range.from, range.to) : false;
  };
  const opaqueView = node => {
    const dom = document.createElement(node.type === schema.nodes.opaque ? "pre" : "span");
    dom.className = "pmv2-opaque";
    dom.textContent = node.attrs.text;
    dom.contentEditable = "false";
    dom.tabIndex = 0;
    dom.setAttribute("role", "button");
    dom.setAttribute("aria-label", m.pm_edit_source());
    const open = () => openObject(node.attrs.owner);
    dom.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); open(); });
    dom.addEventListener("keydown", event => {
      if (event instanceof KeyboardEvent && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); event.stopPropagation(); open(); }
    });
    // Presentation uses the parser's comment-filtered spelling. The overlay
    // still owns the complete, untouched native from/to range.
    let renderedText = node.attrs.text, renderedFormat = format, renderedContext = renderContext;
    const render = () => renderObject(dom, { source: node.attrs.text, format,
      inline: node.type === schema.nodes.inline_opaque }, { renderTypst: renderNative });
    let cleanup = render();
    const refresh = () => {
      if (node.attrs.text === renderedText && format === renderedFormat && renderContext === renderedContext) return;
      renderedText = node.attrs.text;
      renderedFormat = format;
      renderedContext = renderContext;
      cleanup = render();
    };
    objectRefreshers.add(refresh);
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        node = next; // The owner id may have shifted.
        refresh();
        return true;
      },
      destroy() { objectRefreshers.delete(refresh); cleanup(); },
      stopEvent: event => event.type === "click" || event.type === "keydown",
    };
  };
  let vimEnabled = Boolean(vim);
  const makeVim = () => visualVim({ onUndo, onRedo, onMode, onUnsupported, onSearch });
  let vimPlugin;
  const plugins = () => [createReviewPlugin(reviewState(), lookupReview), ...(vimEnabled ? [vimPlugin ??= makeVim()] : []), keymap({
    "Mod-z": () => onUndo() === true, "Mod-Shift-z": () => onRedo() === true, "Mod-y": () => onRedo() === true,
    "Mod-b": () => { toggleMark("strong"); return true; }, "Mod-i": () => { toggleMark("em"); return true; },
    Enter: () => { command("split"); return true; },
    Backspace: () => {
      const { from, to, $from } = view.state.selection;
      if (from === to && $from.parentOffset === 0) { command("join"); return true; }
      return false;
    },
  })];
  const initial = setSource(source, format);
  view = new EditorView(host, {
    state: initial,
    nodeViews: { opaque: opaqueView, inline_opaque: opaqueView,
      figure: node => figureNodeView(node, { resolveImage, openSource: openObject }) },
    attributes: { class: "pm-content pmv2-content", role: "textbox", "aria-multiline": "true", "aria-label": m.pm_document() },
    handleTextInput(_view, from, to, text, defaultTr) {
      // IME updates may replace the entire DOM text node; its native default
      // transaction carries the caret inside that replacement.
      if (from !== to && typeof defaultTr === "function") view.dispatch(defaultTr());
      else replace(from, to, text);
      return true;
    },
    handleDOMEvents: {
      copy: (_view, event) => writeClipboard(event, false),
      cut: (_view, event) => writeClipboard(event, true),
    },
    handlePaste(_view, event) {
      const text = event.clipboardData?.getData("text/plain");
      if (text == null) return false;
      replace(view.state.selection.from, view.state.selection.to, text);
      return true;
    },
    dispatchTransaction(transaction) {
      if (!transaction.docChanged) { view.updateState(view.state.apply(transaction)); notify(); return; }
      // Native browser deletion and composition produce ReplaceSteps. Refuse
      // anything that does not prove one literal-field replacement.
      if (transaction.steps.length === 1) {
        const step = transaction.steps[0];
        if (step instanceof ReplaceStep && step.slice.openStart === 0 && step.slice.openEnd === 0) {
          let plain = true;
          step.slice.content.forEach(node => { if (!node.isText) plain = false; });
          if (plain && view.state.doc.resolve(step.from).sameParent(view.state.doc.resolve(step.to))) {
            const before = view.state.doc.textBetween(step.from, step.to, "", "\ufffc");
            const after = step.slice.content.textBetween(0, step.slice.content.size);
            const boundary = (text, at) => at === 0 || at === text.length || !/[^\x20-\x7e]/.test(text) || segmenter.segment(text).containing(at)?.index === at;
            let start = 0, end = 0;
            while (start < before.length && start < after.length && before[start] === after[start]) start++;
            while (start && (!boundary(before, start) || !boundary(after, start))) start--;
            while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
            while (end && (!boundary(before, before.length - end) || !boundary(after, after.length - end))) end--;
            replace(step.from + start, step.to - end, after.slice(start, after.length - end), transaction);
          }
        }
      }
      // Reapply authoritative state after rejected DOM mutations as well.
      view.updateState(view.state);
    },
  });
  host.pmV2 = { view, getSnapshot: () => snapshot };
  return { view, getSnapshot: () => snapshot, applyPlan: plan => commit(plan, true), getSource: () => source, getSourceSelection, setSource, toggleMark, focus: () => view.focus(),
    setReview(next = {}) {
      reviewData = next;
      reviewSource = source;
      updateReview(view, reviewState());
    },
    setVim(enabled) {
      const next = Boolean(enabled);
      if (next === vimEnabled) return;
      vimEnabled = next;
      view.updateState(view.state.reconfigure({ plugins: plugins() }));
      if (!next) { vimPlugin = undefined; onMode("insert"); }
    },
    selectSource(anchor, head = anchor, focus = true) {
      if (!Number.isInteger(anchor) || !Number.isInteger(head)) return false;
      view.dispatch(view.state.tr.setSelection(selectionFor(view.state.doc, { anchor, head })));
      if (focus) view.focus();
      return true;
    },
    destroy() { overlay.destroy(); delete host.pmV2; view.destroy(); nativeMath?.destroy(); } };
}
