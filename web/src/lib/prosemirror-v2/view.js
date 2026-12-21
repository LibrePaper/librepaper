import { importClipboard } from "../clipboard-import.js";
import { clipboardSource } from "../clipboard-write.js";
import { listDepth } from "./list-actions.js";
import { equationClipboard, equationPaste, equationSelection, selectedEquation } from "../prosemirror-shared/equation-clipboard.js";
import { nativeField } from "./field-spelling.js";
import { compileSourceEdits } from "../source-edits.js";
import { planTaskCycle, taskDecorations } from "./tasks.js";
import { installEditorDocumentCss } from "../editor-document-css.js";
import { snap, changedMiddle, compoundBefore } from "./graphemes.js";
import { planVimBlock } from "./vim-block.js";
import { planDisplayMath } from "./display.js";
import { addSourceHighlight, createReviewPlugin, isReviewUpdate, updateReview } from "./review.js";
import { reviewMap, fitReview, shiftAuthors } from "./review-map.js";
import { visualVim } from "../prosemirror-shared/vim.js";
import { includedSource } from "./includes.js";
import { createKatexMacros } from "./katex-macros.js";
import { DOMSerializer } from "prosemirror-model";
import { schema, projection, visibleText, incrementalProjection } from "./projection.js";
import { incrementalSnapshot } from "./incremental.js";
import { AllSelection, EditorState, Plugin, NodeSelection, Selection, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { keymap } from "prosemirror-keymap";
import { ReplaceStep } from "prosemirror-transform";
import { m } from "../paraglide/messages.js";
import { parseDocument, commentIndex } from "./parse.js";
import { planEdit, planParagraph, planSpan, planParagraphSpan, planDeleteParagraphs, planMove } from "./model.js";
import { sourceRange, createRichClipboard, richClipboardType, planStyledPaste, pasteText, selectedClipboardText } from "./clipboard.js";
import { mapCompositionPosition } from "../prosemirror-shared/composition.js";
import { scriptMark, styleDelimiter, styleMarks } from "./styles.js";
import { markState, planMarkRange } from "./mark-range.js";
import { planReplaceRange } from "./replace-range.js";
import { continueTypingStyle, planTypingStyle, typingStyleField } from "./typing-style.js";
import { createSourceOverlay } from "./overlay.js";
import { renderObject } from "./render.js";
import { resolvedText } from "./resolved.js";
import { latexFragment, latexRenderable } from "./latex-blocks.js";
import { createSearch } from "./search.js";
import { figureNodeView, sourceNodeView } from "./figure.js";
import { bindSourceControl } from "./source-control.js";
import { loadTypst } from "../prosemirror-shared/engines.js";
import { typstHasTemplate, typstSetupPrefix } from "./typst-blocks.js";
import "./view.css";

function presenceDecorations(peers, map, length) {
  return peers.flatMap(peer => {
    const sourceHead = peer.head ?? peer.anchor;
    const classes = String(peer.colorClassName || "");
    const decorations = [];
    if (sourceHead !== peer.anchor) {
      const range = map.fit(Math.min(peer.anchor, sourceHead), Math.max(peer.anchor, sourceHead));
      if (range) addSourceHighlight(decorations, map, length, range, {
        class: `pm-peer-selection ${classes}`, "data-peer-name": peer.name || "",
      });
    }
    const head = map.toVisual(sourceHead, sourceHead > peer.anchor ? -1 : 1);
    if (!Number.isInteger(head)) return decorations;
    decorations.push(Decoration.widget(head, () => {
      const dom = document.createElement("span");
      dom.className = `pm-peer-caret ${classes}`; dom.dataset.peerName = peer.name || ""; return dom;
    }, { side: 1, key: `peer:${peer.peer}:${peer.name || ""}:${classes}` }));
    return decorations;
  });
}

// Decoded escape fields expose only their two proven native endpoints.
const nativeLocal = (field, offset) => field.value == null ? offset
  : offset === 0 ? 0 : field.text.length;
const visualLocal = (field, offset) => field.value == null ? offset
  : offset <= 0 ? 0 : visibleText(field).length;

/** Lazily own the same native Typst compiler used by V1 previews. */
export function createNativeMathRenderer(project = null, getSource = () => "") {
  let pending, owned, destroyed = false;
  // Math and blocks share one prepared preamble: a different one per call would re-prepare every time.
  let preamble = "";
  const load = () => {
    pending ??= loadTypst(project).then(renderer => {
      if (destroyed) { renderer.destroy(); return null; }
      owned = renderer;
      return renderer;
    });
    return pending;
  };
  const files = () => project?.() ?? { main: "main.typ", texts: { "main.typ": getSource() }, assets: {} };
  return {
    async render(source, { signal }) {
      const renderer = await load();
      if (!renderer || destroyed || signal.aborted) return null;
      await renderer.prepare(files(), preamble, () => {});
      if (destroyed || signal.aborted) return null;
      return renderer.render(source);
    },
    // One block of a document, compiled after the document's setup `prefix`.
    // The prefix's own output and any frame it writes around the body are removed.
    async renderBlock(source, { prefix = "", signal }) {
      const renderer = await load();
      if (!renderer || destroyed || signal.aborted) return null;
      preamble = prefix;
      await renderer.prepare(files(), prefix, () => {});
      if (destroyed || signal.aborted) return null;
      const setup = prefix.trim() !== "";
      let html = renderer.render(setup ? prefix + "\n\n" + source : source);
      if (!html) return null;
      if (setup) {
        if (typstHasTemplate(prefix)) html = renderer.unframe(html, prefix);
        const alone = renderer.render(prefix);
        if (alone && html.startsWith(alone)) html = html.slice(alone.length);
      }
      return html.trim() ? html : null;
    },
    destroy() { destroyed = true; owned?.destroy(); owned = null; },
  };
}

/**
 * @typedef {Object} EditorOptions
 * @property {string} [source]
 * @property {"latex" | "typst" | "markdown" | "quarto"} [format]
 * @property {(plan: NonNullable<ReturnType<typeof planEdit>> & {baseSource: string, isolateUndo?: boolean}) => boolean | {source: string, revision: number}} [onChange]
 * @property {() => boolean} [onUndo]
 * @property {() => boolean} [onRedo]
 * @property {(record: any, reason: string) => void} [onRejectedDraft]
 * @property {any} [recoveryDraft]
 * @property {any} [cellOutputOptions]
 * @property {() => {main: string, texts: Record<string, string>} | null} [includeProject]
 * @property {any} [review]
 * @property {boolean} [vim]
 * @property {(mode: string) => void} [onMode]
 * @property {(keys: string) => void} [onUnsupported]
 * @property {() => void} [onSearch]
 * @property {(path: string) => string | null | Promise<string | null>} [resolveImage]
 * @property {(source: string, options: {inline: boolean, signal: AbortSignal}) => string | null | Promise<string | null>} [renderTypst]
 * @property {(source: string, options: {signal: AbortSignal, prefix?: string}) => string | null | Promise<string | null>} [renderTypstBlock] Draws one Typst call after the document's setup rules.
 * @property {(documentSource: string, blockSource: string, options: {signal: AbortSignal, blockFrom?: number}) => string | null | Promise<string | null>} [renderLatexBlock] Draws one allow-listed LaTeX block of the document with the LaTeX engine.
 * @property {import("./resolved.js").Resolved | null} [resolved] Preview-resolved reference and citation text.
 * @property {(selection: {anchor: number | null, head: number | null, from: number | null, to: number | null, activeMarks: string[], mixedMarks: string[]}) => void} [onSelection]
 */

/**
 * Native source is authoritative; the host accepts guarded plans and owns history.
 * @param {HTMLElement & {pmV2?: {view: EditorView, getSnapshot: () => ReturnType<typeof parseDocument>}}} host
 * @param {EditorOptions} options
 */
export function createEditor(host, { source = "", format = "markdown", onChange = () => false,
  onUndo = () => false, onRedo = () => false, onRejectedDraft = null, recoveryDraft = null, review = null, vim = false, onMode = () => {}, onUnsupported = () => {}, onSearch = () => {}, onSelection = () => {}, renderTypst, renderTypstBlock, renderLatexBlock, resolveImage, includeProject, cellOutputOptions = null, resolved = null } = {}) {
  let snapshot, previousProjection, objects, view, overlay, renderContext = "";
  // The table is read by object views; each re-renders only when its own resolved text changes.
  let resolvedTable = resolved;
  // Bumped when other project files change: a drawn LaTeX block compiles with them.
  let projectTexts = format === "latex" ? includeProject?.()?.texts ?? null : null, projectVersion = 0;
  // Bumped by the debounced pass after LaTeX source edits: a drawn block re-checks its document context once per pass.
  let latexContextVersion = 0, latexContextTimer = null;
  const LATEX_CONTEXT_DELAY = 800;
  const scheduleLatexContext = () => {
    clearTimeout(latexContextTimer);
    latexContextTimer = setTimeout(() => {
      latexContextTimer = null;
      latexContextVersion++;
      for (const refresh of objectRefreshers) refresh();
    }, LATEX_CONTEXT_DELAY);
  };
  let inputScrollFrame = 0;
  let landing = null, landingTimer = null;
  const clearLanding = () => { if (landingTimer != null) clearTimeout(landingTimer); landingTimer = null; landing = null; };

  installEditorDocumentCss(host.ownerDocument);
  const editStatus = document.createElement("div");
  editStatus.className = "pmv2-edit-status";
  editStatus.setAttribute("role", "status");
  editStatus.setAttribute("aria-live", "polite");
  editStatus.setAttribute("aria-atomic", "true");
  host.append(editStatus);
  let statusTimer = null;
  const clearEditStatus = () => {
    if (statusTimer == null) return;
    clearTimeout(statusTimer);
    statusTimer = null;
    editStatus.textContent = "";
  };
  const refusedEdit = (message = m.pm_edit_not_applied()) => {
    if (statusTimer != null) { if (editStatus.textContent !== message) editStatus.textContent = message; return; }
    editStatus.textContent = message;
    statusTimer = setTimeout(clearEditStatus, 5000);
  };
  let nativeVimRegister = null;
  let retainedDraft = recoveryDraft;
  const pendingSourceDraft = () => {
    if (!retainedDraft || !onRejectedDraft) return false;
    refusedEdit(retainedDraft.kind === "composition" ? m.pm_composition_conflict() : retainedDraft.stale ? m.pm_dialog_draft_stale() : m.pm_resolve_source_first());
    return true;
  };
  const retainDraft = (record, reason) => { retainedDraft = record; try { onRejectedDraft?.(record, reason); } catch { /* Keep the local copy. */ } };
  let reviewData = review, reviewSource = source, reviewDoc, mappedReview, presencePeers = [];
  let hostAuthors = review?.authors;
  // Only current projection coordinates reach the shared presentation plugin.
  // A source change withholds old host ranges until setReview supplies fresh ones.
  const reviewState = () => reviewSource === source && reviewData
    ? { ...reviewData, ...fitReview(reviewData, () => lookupReview().map), source, format } : null;
  const lookupReview = () => ({ source, format, doc: reviewDoc,
    map: mappedReview ??= reviewMap(snapshot, nativeFields, objects, reviewDoc) });
  // The shared plugin draws inline marks only; a comment over a protected block marks the block itself.
  const blockMarks = new Plugin({ props: { decorations: state => DecorationSet.create(state.doc,
    [...(landing ? [landing] : []),
    ...(presencePeers.length ? presenceDecorations(presencePeers, lookupReview().map, state.doc.content.size) : []),
    ...(reviewSource === source && !reviewData?.clean && reviewData?.comments || []).flatMap(comment =>
      lookupReview().map.blocks(comment.from, comment.to).map(({ start, end }) => Decoration.node(start, end, {
        class: `pm-review-comment${comment.highlight ? " pm-review-highlight" : ""}${comment.selected ? " pm-review-selected" : ""}`,
        "data-review-comment": String(comment.id), style: /^#[0-9a-f]{6}$/i.test(comment.color) ? `--pm-review-color: ${comment.color}` : undefined })))]) } });
  /** @type {Set<() => void>} */
  const objectRefreshers = new Set(), includeRefreshers = new Set();
  // KaTeX gets the macros of the edited source and, in LaTeX, of its project files.
  const katexMacroSet = createKatexMacros();
  let macroSet = katexMacroSet.resolve(source, format, includeProject);
  const figureRefreshers = new Set();
  const nativeMath = format === "typst" && !renderTypst ? createNativeMathRenderer(null, () => source) : null;
  const renderNative = renderTypst ?? nativeMath?.render;
  // A Typst call is drawn after the document's setup rules, read from the current snapshot.
  const renderBlockNative = renderTypstBlock ?? nativeMath?.renderBlock;
  let nativeFields = [], visualFields = [], tasks = [];
  // Native order and visual order can differ inside spanning grid cells.
  // Inclusive endpoints intentionally keep the original first/last tie rules.
  const lowerBound = (entries, offset, key, after = false) => {
    let low = 0, high = entries.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const value = key(entries[middle]);
      if (value < offset || after && value === offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const visualOwner = (from, to = from, assoc = 0) => {
    if (!assoc && from === to) {
      // A caret at the opening edge of inline code edits inside its native wrapper.
      const opening = visualFields[lowerBound(visualFields, from, entry => entry.range.from)];
      if (opening?.range.from === from && opening.field.codec === "inline-code") return opening;
    }
    let index;
    if (assoc < 0) {
      index = lowerBound(visualFields, from, entry => entry.range.from, true) - 1;
    } else index = lowerBound(visualFields, to, entry => entry.range.to);
    const entry = visualFields[index];
    return entry && entry.range.from <= from && entry.range.to >= to ? entry : null;
  };
  const fieldFor = (from, to = from) => visualOwner(from, to)?.field;
  const nativeAt = (pos, assoc = 0) => {
    const entry = visualOwner(pos, pos, assoc);
    return entry ? entry.field.from + nativeLocal(entry.field, pos - entry.range.from) : null;
  };
  // A selection edge belongs to what it covers: a whole object, never a hidden delimiter outside it.
  const edgeAt = (pos, side) => {
    const $pos = view.state.doc.resolve(pos), owner = objects.get((side > 0 ? $pos.nodeAfter : $pos.nodeBefore)?.attrs.owner);
    return owner ? side > 0 ? owner.from : owner.to : nativeAt(pos, -side);
  };
  const selectionMarks = () => {
    const { selection, storedMarks } = view.state;
    if (!selection.empty) return markState(snapshot, selectedPieces(selection.from, selection.to));
    const marks = storedMarks ? storedMarks.map(mark => mark.type.name) : fieldFor(selection.from)?.marks ?? [];
    return { activeMarks: marks.filter(mark => styleMarks.includes(mark)), mixedMarks: [] };
  };
  const notify = () => {
    const range = getSourceSelection() ?? { anchor: null, head: null };
    onSelection({ ...range, ...selectionMarks(), from: range.anchor < range.head ? range.anchor : range.head, to: range.anchor < range.head ? range.head : range.anchor });
  };
  const selectionAt = (doc, offset) => {
    const index = lowerBound(nativeFields, offset, entry => entry.field.to);
    let entry = nativeFields[index];
    if (!entry || offset < entry.field.from) {
      const previous = nativeFields[index - 1];
      if (previous && (!entry || offset - previous.field.to <= entry.field.from - offset)) {
        // Equal-distance and repeated empty-field ties choose the first owner.
        entry = nativeFields[lowerBound(nativeFields, previous.field.to, item => item.field.to)];
      }
    }
    const { field, range } = entry || {};
    if (!field) return TextSelection.atStart(doc);
    const text = visibleText(field);
    const local = snap(text, Math.min(text.length, Math.max(0, visualLocal(field, offset - field.from))), 1);
    return TextSelection.create(doc, range.from + local);
  };
  const getSourceSelection = () => {
    const { anchor, head, from, to, empty } = view.state.selection;
    if (view.state.selection instanceof AllSelection) {
      const range = sourceRange(snapshot, selectedPieces(from, to));
      return range && { anchor: range.from, head: range.to };
    }
    if (visualFields !== nativeFields && !view.state.selection.$from.sameParent(view.state.selection.$to)) {
      let unrepresentable = false;
      view.state.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type !== schema.nodes.table) return;
        if (from <= pos && to >= pos + node.nodeSize) return false;
        // Only partial table selections can include native text outside the selected cells.
        const first = lowerBound(visualFields, pos, entry => entry.range.from);
        for (let i = first + 1; i < visualFields.length && visualFields[i].range.from < pos + node.nodeSize; i++) {
          if (visualFields[i].field.from < visualFields[i - 1].field.from) { unrepresentable = true; break; }
        }
        return false;
      });
      if (unrepresentable) return null;
    }
    const start = empty ? nativeAt(from) : edgeAt(from, 1), end = empty ? start : edgeAt(to, -1);
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    return anchor <= head ? { anchor: start, head: end } : { anchor: end, head: start };
  };
  const selectionFor = (doc, value) => {
    if (value && typeof value === "object") {
      if (value.anchor === value.head) return selectionAt(doc, value.anchor);
      const from = Math.min(value.anchor, value.head), to = Math.max(value.anchor, value.head);
      const { map } = lookupReview(), range = from < to && map.fit(from, to);
      const start = range ? map.toVisual(range.from, 1) : null, end = range ? map.toVisual(range.to, -1) : null;
      if (start != null && end != null) return value.anchor < value.head ? TextSelection.between(doc.resolve(start), doc.resolve(end))
        : TextSelection.between(doc.resolve(end), doc.resolve(start));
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
  function setSource(next, nextFormat = format, caret = null, transaction = null, preserveMarks = false, changes = null) {
    const sameFormat = nextFormat === format;
    const pending = preserveMarks && caret && typeof caret === "object" && nextFormat === format && view && !view.composing && view.state.storedMarks &&
      view.state.selection instanceof TextSelection && view.state.selection.empty &&
      typingStyleField(fieldFor(view.state.selection.from)) ? view.state : null;
    clearLanding();
    if (nextFormat !== format) nativeVimRegister = null;
    const previous = view && getSourceSelection();
    overlay?.sourceChanged(next);
    if (retainedDraft && !retainedDraft.stale && retainedDraft.baseSource !== next) {
      retainedDraft = { ...retainedDraft, stale: true, reason: "source-changed" };
      retainDraft(retainedDraft, retainedDraft.reason);
    }
    if (next !== source || nextFormat !== format) reviewSource = null;
    if (next !== source && reviewData?.authors) reviewData = { ...reviewData, authors: shiftAuthors(reviewData.authors, source, next) };
    const latexSourceChanged = nextFormat === "latex" && next !== source;
    source = next;
    format = nextFormat;
    const previousMacroKey = macroSet.key;
    macroSet = katexMacroSet.resolve(source, format, includeProject);
    const nativeSelection = caret ?? previous;
    const nativeCaret = Number.isInteger(nativeSelection) ? nativeSelection
      : nativeSelection?.anchor === nativeSelection?.head ? nativeSelection?.head : undefined;
    const oldSnapshot = snapshot;
    let nextSnapshot = null, projected = null;
    // Keep the full parse as the fallback whenever the guarded incremental path cannot prove the update.
    if (globalThis.__LP_INCREMENTAL_VISUAL__ !== false && sameFormat && changes?.length === 1 && view &&
        !view.composing && !view.state.storedMarks && !previousProjection?.tasks.length && view.state.doc === previousProjection?.doc) {
      const result = incrementalSnapshot(oldSnapshot, source, changes[0]);
      if (result) {
        const incremental = incrementalProjection(previousProjection, result.snapshot, result.index, changes[0]);
        if (incremental) { nextSnapshot = result.snapshot; projected = incremental; }
      }
    }
    nextSnapshot ??= parseDocument(source, format, { caret: nativeCaret });
    projected ??= projection(nextSnapshot, view && sameFormat ? view.state.doc : null);
    snapshot = nextSnapshot;
    previousProjection = projected;
    nativeFields = projected.nativeFields;
    visualFields = projected.visualFields;
    tasks = projected.tasks;
    objects = projected.objects;
    if (cellOutputOptions) {
      const placed = sameFormat && outputSaved ? outputPlace(projected.doc, objects, source, outputSaved) : null;
      outputSet = placed ?? DecorationSet.empty;
      outputDoc = placed ? projected.doc : null;
      if (!placed) outputSaved = null;
    }
    reviewDoc = projected.doc;
    mappedReview = null;
    const contextChanged = renderContext !== projected.context;
    renderContext = projected.context;
    const selection = transactionSelection(projected.doc, transaction) ?? selectionFor(projected.doc, nativeSelection ?? 0);
    const storedMarks = pending && selection instanceof TextSelection && selection.empty &&
      pending.selection.$from.parentOffset === selection.$from.parentOffset && pending.selection.$from.parent.eq(selection.$from.parent) &&
      typingStyleField(fieldFor(selection.from)) ? pending.storedMarks : null;
    const state = EditorState.create({ schema, doc: projected.doc, plugins: plugins(), selection, storedMarks });
    if (view) {
      view.updateState(state);
      if (contextChanged || macroSet.key !== previousMacroKey) for (const refresh of objectRefreshers) refresh();
      if (latexSourceChanged) scheduleLatexContext();
      notify();
    }
    if (cellOutputOptions && outputResults) refreshOutputs(view ? 150 : 0);
    return state;
  }
  const commit = (plan, isolateUndo = false, transaction = null, selection = plan?.caret) => {
    if (typeof plan?.source !== "string" || compileSourceEdits(source, plan.changes)?.source !== plan.source) return false;
    const baseSource = source;
    let acknowledgment;
    try {
      const accepted = onChange({ ...plan, baseSource, isolateUndo });
      if (accepted === true) acknowledgment = null;
      else if (accepted && typeof accepted === "object") acknowledgment = accepted;
      else return false;
    }
    catch { return false; }
    if (acknowledgment && (acknowledgment.source !== plan.source || !Number.isInteger(acknowledgment.revision))) return false;
    const acknowledgedSource = acknowledgment?.source ?? plan.source;
    setSource(acknowledgedSource, format, selection, transaction, false,
      baseSource === source && snapshot.source === baseSource ? plan.changes : null);
    clearEditStatus();
    return true;
  };
  const edit = op => commit(planEdit(snapshot, op), op.kind !== "replace");
  const proseParagraph = node => node.type === schema.nodes.paragraph && node.attrs.kind === "prose" && !node.attrs.role;
  const deleteParagraphs = (from, to) => {
    const $from = view.state.doc.resolve(from), $to = view.state.doc.resolve(to), depth = $from.depth;
    if (!depth || depth !== $to.depth || $from.start(depth - 1) !== $to.start(depth - 1) || $from.parentOffset !== 0) return null;
    const parent = $from.node(depth - 1), first = $from.index(depth - 1), last = $to.index(depth - 1);
    const trailingBreak = last > first && $to.parentOffset === 0;
    if (trailingBreak ? !proseParagraph($to.parent) && $to.parent.type !== schema.nodes.heading
      : $to.parentOffset !== $to.parent.content.size) return null;
    for (let index = first; index <= last - Number(trailingBreak); index++) {
      if (!proseParagraph(parent.child(index))) return null;
    }
    const end = trailingBreak ? $to.before() - 1 : to;
    const startOffset = edgeAt(from, 1), endOffset = edgeAt(end, -1), next = trailingBreak ? edgeAt(to, 1) : undefined;
    if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || trailingBreak && !Number.isInteger(next)) return null;
    return planDeleteParagraphs(snapshot, { from: startOffset, to: endOffset, next });
  };
  const crossesHiddenComment = (from, to, text) => {
    const spans = snapshot.commentSpans;
    if (from >= to || !spans?.length) return false;
    const start = edgeAt(from, 1), end = edgeAt(to, -1);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) return false;
    const span = spans[commentIndex(spans, start, end)];
    if (!span) return false;
    if (!retainedDraft && onRejectedDraft) retainDraft({ engine: "v2", kind: "hidden-comment", source: text,
      from: span.from, to: span.to, baseSource: source,
      reason: "transaction-crosses-hidden-comment" }, "transaction-crosses-hidden-comment");
    return true;
  };
  const planReplacement = (from, to, text) => {
    if (from < to && !text) {
      const paragraphs = deleteParagraphs(from, to);
      if (paragraphs) return paragraphs;
    }
    if (crossesHiddenComment(from, to, text)) return null;
    const { field, range } = visualOwner(from, to) || {};
    const target = from < to ? replacementTarget(from, to) : null;
    const localFrom = field && nativeLocal(field, from - range.from);
    const localTo = field && nativeLocal(field, to - range.from);
    let styledEdge = false;
    if (target && field?.marks.length && typingStyleField(field) && (from === range.from || to === range.to)) {
      const remaining = field.text.slice(0, localFrom) + text + field.text.slice(localTo);
      const whitespaceSeam = (format === "markdown" || format === "quarto") &&
        (from === range.from && /^\s/.test(remaining) || to === range.to && /\s$/.test(remaining));
      styledEdge = !text || whitespaceSeam;
      if (styledEdge) {
        const replacement = planReplaceRange(snapshot, { ...target, text });
        if (replacement) return replacement;
        if (whitespaceSeam) return null;
      }
    }
    const sameParent = view.state.doc.resolve(from).sameParent(view.state.doc.resolve(to));
    const plan = field
      ? planEdit(snapshot, { kind: "replace", id: field.id, from: localFrom, to: localTo, text })
      : sameParent
        ? target && planSpan(snapshot, { pieces: target.pieces, text })
        : planParagraphSpan(snapshot, { from: nativeAt(from, 1), to: nativeAt(to, -1), text });
    return plan ?? (!styledEdge && target && planReplaceRange(snapshot, { ...target, text }));
  };
  const replace = (from, to, text, transaction = null, isolateUndo = text === "" && !view.state.selection.empty) =>
    commit(planReplacement(from, to, text), isolateUndo, transaction);
  const sameMarks = (left, right) => left.length === right.length && left.every(mark => right.includes(mark));
  const captureTypingStyle = () => {
    const { selection, storedMarks } = view.state, field = fieldFor(selection.from, selection.to);
    if (!selection.empty || !storedMarks || !typingStyleField(field)) return null;
    const base = snapshot, at = nativeAt(selection.from), names = storedMarks.map(mark => mark.type.name);
    if (at == null || sameMarks(names, field.marks)) return null;
    return (change, latestSource, mappings) => {
      if (change.from !== at || change.to !== at || !change.insert) return null;
      const plain = planEdit(base, { kind: "replace", id: field.id, from: at - field.from, to: at - field.from, text: change.insert });
      if (plain?.changes.length !== 1 || plain.changes[0].from !== at || plain.changes[0].to !== at || plain.changes[0].insert !== change.insert) return null;
      const current = latestSource === base.source ? base : parseDocument(latestSource, base.format);
      const mapped = (offset, assoc) => mapCompositionPosition(offset, [], mappings, [], assoc);
      const from = mapped(field.from, 1), to = mapped(field.to, -1), target = current.fields.find(item => item.from === from && item.to === to);
      return typingStyleField(target) && target.text === field.text && sameMarks(target.marks, field.marks)
        ? planTypingStyle(current, target, mapped(at, 1), change.insert, names) : null;
    };
  };
  const typeText = (from, to, text) => {
    const { storedMarks } = view.state, whitespace = /^\s+$/.test(text);
    if (from !== to || view.composing || !storedMarks && !whitespace) return replace(from, to, text);
    const { field, range } = visualOwner(from, to) || {};
    if (!typingStyleField(field)) return replace(from, to, text);
    const names = storedMarks ? storedMarks.map(mark => mark.type.name) : field.marks;
    const at = field.from + nativeLocal(field, from - range.from);
    let desired = names;
    if (whitespace && from === range.to && format !== "latex") {
      let closing = at;
      for (const extent of [...field.extents].reverse()) {
        if (extent.bodyTo !== closing) break;
        closing = extent.to;
        desired = desired.filter(mark => mark !== extent.mark);
      }
    }
    const previous = storedMarks && !whitespace && !field.marks.length
      ? visualOwner(range.from - 1, range.from)?.field : null;
    const continued = previous && continueTypingStyle(snapshot, previous, at, text, desired);
    const accepted = sameMarks(desired, field.marks) ? replace(from, to, text)
      : commit(continued ?? planTypingStyle(snapshot, field, at, text, desired));
    if (accepted && (storedMarks || whitespace && names.length) &&
        !sameMarks(names, fieldFor(view.state.selection.from)?.marks ?? [])) {
      view.dispatch(view.state.tr.setStoredMarks(names.map(name => schema.marks[name].create())));
    }
    return accepted;
  };
  const selectedPieces = (from, to) => {
    const pieces = [];
    for (let index = lowerBound(visualFields, from, entry => entry.range.to, true); index < visualFields.length && visualFields[index].range.from < to; index++) {
      const { field, range } = visualFields[index];
      if (range.from === range.to) continue;
      pieces.push({ at: range.from, piece: { id: field.id,
        from: nativeLocal(field, Math.max(from, range.from) - range.from),
        to: nativeLocal(field, Math.min(to, range.to) - range.from) } });
    }
    view.state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.isAtom && !node.isText) pieces.push({ at: pos, piece: { ...objects.get(node.attrs.owner) } });
    });
    return pieces.sort((a, b) => a.at - b.at).map(({ piece }) => piece);
  };
  const replacementTarget = (from, to) => ({ pieces: selectedPieces(from, to),
    from: edgeAt(from, 1), to: edgeAt(to, -1) });
  const selectedSource = pieces => {
    const range = pieces && sourceRange(snapshot, pieces);
    return range && { range, text: source.slice(range.from, range.to) };
  };
  const getSelectedSource = () => {
    const { from, to } = view.state.selection;
    return from === to ? null : selectedSource(selectedPieces(from, to))?.text || null;
  };
  let richClipboard = createRichClipboard();
  const clipboardSelection = () => {
    const { from, to } = view.state.selection;
    if (from === to) return null;
    const pieces = selectedPieces(from, to), selected = selectedSource(pieces);
    const text = selectedClipboardText(snapshot, pieces, selected?.range) ?? selected?.text;
    if (!text) return null;
    const candidate = createRichClipboard();
    const token = candidate.copy(snapshot, pieces, text, selected?.range, Boolean(import.meta.env?.LP_COMPILER_VISUAL));
    const rendered = candidate.portableText(token);
    const html = rendered ? view.serializeForClipboard(view.state.selection.content()).dom.innerHTML : "";
    return { text: rendered ?? text, html, token, remember: () => { richClipboard = candidate; } };
  };
  const prepareCut = () => {
    const { from, to } = view.state.selection;
    const plan = from < to && !crossesHiddenComment(from, to, "") && planReplacement(from, to, "");
    if (plan) return () => {
      const accepted = commit(plan, true);
      if (!accepted && statusTimer == null) refusedEdit();
      return accepted;
    };
    if (statusTimer == null) refusedEdit();
    return null;
  };
  const equations = equationClipboard();
  const writeClipboard = (event, cut) => {
    const drawing = selectedEquation(view, ".pmv2-rendered-display");
    if (drawing) {
      const pos = view.posAtDOM(drawing.parentNode, Array.prototype.indexOf.call(drawing.parentNode.childNodes, drawing));
      const node = view.state.doc.nodeAt(pos);
      const owner = node?.type === schema.nodes.opaque && view.nodeDOM(pos) === drawing && objects.get(node.attrs.owner);
      if (owner) {
        const { from, to } = owner;
        const expected = source.slice(from, to).trimEnd();
        if (equations.write(event, expected, format)) {
          if (cut) {
            const changes = [{ from, to: from + expected.length, expected, insert: "" }];
            if (!commit({ ...compileSourceEdits(source, changes), caret: from }, true)) refusedEdit();
          }
          return true;
        }
      }
    }
    if (view.state.selection.empty) return false;
    event.preventDefault();
    const data = event.clipboardData, content = data && clipboardSelection();
    const apply = content && cut && prepareCut();
    if (content && (!cut || (apply && apply()))) {
      content.remember();
      data.setData("text/plain", content.text);
      if (content.html) data.setData("text/html", content.html);
      if (content.token) data.setData(richClipboardType, content.token);
    } else if (cut && statusTimer == null) refusedEdit();
    return true;
  };
  let pasteAsPlain = false;
  const planImportedPaste = (blocks, field, localFrom, localTo, target, from, to) => {
    const structural = blocks.some(block => block.kind !== "p");
    const decorated = blocks.some(block => block.runs.some(run => run.href || run.marks.length));
    if (!structural && !decorated) return null;
    const styledOnly = !structural && blocks.every(block => block.runs.every(run => !run.href &&
      run.marks.every(mark => mark === "strong" || mark === "em")));
    if (styledOnly && !field?.gap) {
      const runs = blocks.flatMap((block, index) => index ? [{ text: "\n\n", marks: [] }, ...block.runs] : block.runs);
      return (field && planStyledPaste(snapshot, field, localFrom, localTo, runs)) ||
        (target && planReplaceRange(snapshot, { ...target, text: runs.map(run => run.text).join(""), runs }));
    }
    if (format === "markdown" || format === "quarto") {
      const $from = view.state.doc.resolve(from), $to = view.state.doc.resolve(to);
      const whole = structural && $from.sameParent($to) && $from.depth === 1 && proseParagraph($from.parent) &&
        $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;
      if (field?.gap && $from.depth === 1 && proseParagraph($from.parent) && source.trim() === "" &&
          (!source || source.endsWith("\n"))) {
        const insert = clipboardSource(format, blocks, { whole: true });
        if (!insert) return null;
        const edited = compileSourceEdits(source, [{ from: field.from, to: field.to, expected: "", insert }]);
        return edited && { ...edited, caret: field.from + insert.length };
      }
      if (!field || !nativeField(field) || field.kind !== "prose" || field.extents.length || field.marks.length || field.value != null ||
          !proseParagraph($from.parent) || structural && !whole) return null;
      const proof = planEdit(snapshot, { kind: "replace", id: field.id, from: localFrom, to: localTo, text: "" });
      const change = proof?.changes[0];
      if (proof?.changes.length !== 1 || change.from !== field.from + localFrom ||
          change.to !== field.from + localTo || change.insert) return null;
      if (whole && !snapshot.blocks.some(block => block.kind === "prose" && !block.caption &&
          block.from === change.from && source.slice(change.to, block.to).trim() === "")) return null;
      const insert = clipboardSource(format, blocks, { whole });
      if (!insert) return null;
      const edited = compileSourceEdits(source, [{ ...change, insert }]);
      return edited && { ...edited, caret: change.from + insert.length };
    }
    return null;
  };
  const pasteData = (data, plain) => {
    if (!data) return true;
    const { from, to } = view.state.selection, { field, range } = visualOwner(from, to) || {};
    const equation = !plain && equations.read(data, format);
    if (equation) {
      const at = getSourceSelection()?.head;
      const change = from === to && field?.kind === "prose" && !field.text && equationPaste(source, at, equation, false);
      if (!change || !commit({ ...compileSourceEdits(source, [change]), caret: at + equation.length }, true)) refusedEdit();
      return true;
    }
    const text = data.getData("text/plain"), token = plain ? "" : data.getData(richClipboardType);
    const localFrom = field && nativeLocal(field, from - range.from), localTo = field && nativeLocal(field, to - range.from);
    const at = field && field.from + localFrom;
    const target = from < to ? replacementTarget(from, to) : at == null ? undefined : { pieces: [], from: at, to: at };
    let plan = token && richClipboard.paste(snapshot, field, localFrom, localTo, text, token, target);
    const imported = !plain && !plan ? importClipboard(data) : null;
    const plainText = richClipboard.plain(text || imported?.plain || "", token);
    if (!plainText) return true;
    if (crossesHiddenComment(from, to, plainText)) { if (statusTimer == null) refusedEdit(); return true; }
    const normalized = pasteText(snapshot, field, plainText);
    if (normalized == null) { refusedEdit(); return true; }
    if (normalized !== plainText) { if (!replace(from, to, normalized, null, true)) refusedEdit(); return true; }
    if (!plan && imported?.blocks) plan = planImportedPaste(imported.blocks, field, localFrom, localTo, target, from, to);
    if (!(plan ? commit(plan, true) : replace(from, to, plainText, null, true))) refusedEdit();
    return true;
  };
  const pasteClipboard = ({ html, text, token, rtf, plain = false }) => {
    if (!text && !html && !rtf) return false;
    const data = new DataTransfer();
    if (text) data.setData("text/plain", text);
    if (html) data.setData("text/html", html);
    if (rtf) data.setData("text/rtf", rtf);
    if (token) data.setData(richClipboardType, token);
    return pasteData(data, plain);
  };
  const selectAll = () => {
    const { state } = view, { doc } = state;
    const first = Selection.atStart(doc), last = Selection.atEnd(doc);
    const selection = first instanceof TextSelection && last instanceof TextSelection
      ? TextSelection.create(doc, first.from, last.to) : new AllSelection(doc);
    view.dispatch(state.tr.setSelection(selection));
    return true;
  };
  const command = (kind, side) => {
    const { from, to } = view.state.selection, { field, range } = visualOwner(from, to) || {};
    if (!field) return false;
    return edit({ kind, side, id: field.id, from: nativeLocal(field, from - range.from) });
  };
  const formatAction = (accepted, message = undefined) => {
    if (accepted) clearEditStatus();
    else if (statusTimer == null) refusedEdit(message);
    view.focus();
    return Boolean(accepted);
  };
  const changeMark = mark => {
    const { from, to } = view.state.selection;
    if (from !== to) return commit(planMarkRange(snapshot, selectedPieces(from, to), mark), true, view.state.tr);
    const field = fieldFor(from), type = schema.marks[mark];
    if (!type || !styleDelimiter(format, mark) || !typingStyleField(field)) return false;
    const marks = view.state.storedMarks ?? field.marks.map(name => schema.marks[name].create());
    const next = type.isInSet(marks) ? type.removeFromSet(marks)
      : type.create().addToSet(scriptMark(mark) ? marks.filter(item => !scriptMark(item.type.name)) : marks);
    view.dispatch(view.state.tr.setStoredMarks(next));
    return true;
  };
  const toggleMark = mark => formatAction(changeMark(mark), m.pm_format_unavailable());
  overlay = createSourceOverlay({ host, onDraft: retainDraft, readSource: () => source, onClose: () => view.focus(),
    replace(owner, change) {
      if (source !== owner.baseSource || source.slice(owner.from, owner.to) !== owner.expected) return false;
      const next = source.slice(0, change.from) + change.insert + source.slice(change.to);
      return commit({ source: next, changes: [change],
        caret: owner.to + change.insert.length - (change.to - change.from) }, true);
    },
  });
  // An equal node keeps its view without update(), so look the range up when used.
  const openObject = (id, position) => {
    if (pendingSourceDraft()) return false;
    const range = objects.get(id);
    if (!range) return false;
    if (position != null) {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, position)));
    }
    return overlay.open(range.from, range.to);
  };
  // Only a block selected in the editor; a focused object button keeps its own keys.
  const addParagraph = side => {
    const { selection } = view.state;
    const owner = selection instanceof NodeSelection && selection.node.isBlock && objects.get(selection.node.attrs.owner);
    if (!owner) return false;
    const plan = planParagraph(snapshot, { ...owner, side });
    if (plan?.changes.length) commit(plan, true);
    else if (plan) view.dispatch(view.state.tr.setSelection(selectionFor(view.state.doc, plan.caret)));
    return true;
  };
  const opaqueView = (node, _view, getPos) => {
    const dom = document.createElement(node.type === schema.nodes.opaque ? node.attrs.include ? "div" : "pre" : node.attrs.presentation === "code" ? "code" : "span");
    dom.className = "pmv2-opaque";
    dom.textContent = node.attrs.text;
    const stopEvent = bindSourceControl(dom, () => {
      if (dom.dataset.reviewComment) reviewData?.onComment?.(dom.dataset.reviewComment);
      // Return to this block when closing the source dialog.
      openObject(node.attrs.owner, node.isBlock ? getPos() : undefined);
    });
    // Presentation uses the parser's comment-filtered spelling. The overlay
    // still owns the complete, untouched native from/to range.
    const blockFrom = () => node.isInline ? undefined : objects.get(node.attrs.owner)?.from;
    let renderedFrom = blockFrom();
    // Only an inline object's text depends on the reference table; a block the compiler draws ignores it.
    const resolvedAt = () => node.isInline ? resolvedText(node.attrs.text, format, resolvedTable) : null;
    const projectAt = () => !node.isInline && format === "latex" ? projectVersion : 0;
    let renderedProject = projectAt();
    // A drawn LaTeX block is compiled with its document context: the preamble and the definitions and captions before it.
    // The node text has comments stripped, so the block is read from the document's own text.
    const drawnBlockText = text => {
      const object = objects.get(node.attrs.owner);
      return typeof object?.from === "number" && typeof object?.to === "number" && object.to > object.from
        ? source.slice(object.from, object.to) : text;
    };
    // The context key of a drawn LaTeX block; undefined when the engine does not draw this object.
    const latexContextKey = () => {
      if (node.isInline || node.attrs.include || format !== "latex") return undefined;
      if (!latexRenderable({ source: node.attrs.text, format, inline: false, presentation: node.attrs.presentation })) return undefined;
      const object = objects.get(node.attrs.owner);
      if (typeof object?.from !== "number") return null;
      return latexFragment(source, drawnBlockText(node.attrs.text), { blockFrom: object.from })?.key ?? null;
    };
    let renderedLatexVersion = latexContextVersion;
    let renderedFragment = latexContextKey() ?? null;
    let renderedAttrs = node.attrs, renderedFormat = format, renderedContext = renderContext, renderedMacros = macroSet.key, renderedResolved = resolvedAt();
    const readInclude = project => node.attrs.include
      ? includedSource(project === undefined ? includeProject?.() : project, node.attrs.include, format) : null;
    let included = readInclude(undefined);
    const render = () => {
      if (!node.attrs.include) return renderObject(dom, { source: node.attrs.text, format,
        inline: node.type === schema.nodes.inline_opaque, presentation: node.attrs.presentation, displayText: node.attrs.displayText, count: node.attrs.count }, {
          renderTypst: renderNative, macros: macroSet.macros, resolved: resolvedTable,
          renderTypstBlock: renderBlockNative && ((text, options) =>
            renderBlockNative(text, { ...options, prefix: typstSetupPrefix(source, snapshot, blockFrom()) })),
          renderLatexBlock: renderLatexBlock && ((text, options) =>
            renderLatexBlock(source, drawnBlockText(text), { ...options, blockFrom: blockFrom() })),
        });
      dom.title = node.attrs.text;
      dom.classList.toggle("pmv2-include-preview", included !== null);
      const serializer = DOMSerializer.fromSchema(schema);
      const preview = new DOMSerializer({ ...serializer.nodes, opaque: item => item.attrs.presentation === "preamble"
        ? ["pre", { class: "pmv2-source-pill" }, m.folds_preamble()] : serializer.nodes.opaque(item) }, serializer.marks);
      dom.replaceChildren(included === null ? node.attrs.text : preview
        .serializeFragment(projection(parseDocument(included, format)).doc.content, { document: dom.ownerDocument }));
      return () => {};
    };
    let cleanup = render();
    const refresh = (project = undefined) => {
      const nextIncluded = readInclude(project);
      const { text, displayText, presentation, count } = node.attrs;
      // Ordinary refreshes never read the document context; only the debounced pass does.
      let contextKey;
      if (latexContextVersion !== renderedLatexVersion) {
        renderedLatexVersion = latexContextVersion;
        contextKey = latexContextKey();
      }
      const contextChanged = contextKey !== undefined && contextKey !== renderedFragment;
      if (!contextChanged && text === renderedAttrs.text && displayText === renderedAttrs.displayText && presentation === renderedAttrs.presentation &&
          count === renderedAttrs.count && format === renderedFormat && renderContext === renderedContext && macroSet.key === renderedMacros && renderedResolved === resolvedAt() && renderedProject === projectAt() && nextIncluded === included && blockFrom() === renderedFrom) return;
      included = nextIncluded;
      cleanup();
      renderedAttrs = node.attrs;
      renderedFormat = format;
      renderedContext = renderContext;
      renderedMacros = macroSet.key;
      renderedResolved = resolvedAt();
      renderedProject = projectAt();
      renderedFrom = blockFrom();
      cleanup = render();
      // A redraw compiles with today's context, so record it: one scan, only for a block that redrew.
      renderedFragment = (contextKey === undefined ? latexContextKey() : contextKey) ?? null;
    };
    objectRefreshers.add(refresh);
    if (node.attrs.include) includeRefreshers.add(refresh);
    return {
      dom,
      update(next) {
        if (next.type !== node.type || (node.isInline && (next.attrs.presentation === "code") !== (node.attrs.presentation === "code")) ||
          Boolean(node.attrs.include) !== Boolean(next.attrs.include)) return false;
        node = next; // The owner id may have shifted.
        refresh();
        return true;
      },
      destroy() { objectRefreshers.delete(refresh); includeRefreshers.delete(refresh); cleanup(); },
      stopEvent,
    };
  };
  let vimEnabled = Boolean(vim);
  const makeVim = () => visualVim({ onUndo, onRedo, onMode, onUnsupported, onSearch });
  let vimPlugin;
  const deleteSelection = () => {
    const { from, to } = view.state.selection;
    if (from === to) return false;
    if (!replace(from, to, "") && statusTimer == null) refusedEdit();
    return true;
  };
  const joinBoundary = next => () => {
    if (deleteSelection()) return true;
    const { from, empty, $from } = view.state.selection;
    const cluster = empty && !next && !view.composing && compoundBefore($from);
    if (cluster) {
      if (!replace(from - cluster, from, "") && statusTimer == null) refusedEdit();
      return true;
    }
    if (!empty || !$from.parent.isTextblock || $from.parentOffset !== (next ? $from.parent.content.size : 0)) return false;
    const edge = TextSelection.findFrom(view.state.doc.resolve(next ? view.state.doc.content.size : 0), next ? -1 : 1, true)?.from;
    if (!command("join", next ? "next" : undefined) && from !== edge && statusTimer == null) refusedEdit();
    return true;
  };
  const documentEdge = direction => () => {
    const { state } = view;
    const selection = TextSelection.findFrom(state.doc.resolve(direction > 0 ? 0 : state.doc.content.size), direction, true);
    if (!selection) return false;
    view.dispatch(state.tr.setSelection(selection).scrollIntoView());
    return true;
  };
  const moveTableCell = direction => (state, dispatch) => {
    const { doc, selection: { $head } } = state;
    let depth = $head.depth;
    while (depth > 0 && $head.node(depth).type !== schema.nodes.table) depth--;
    if (!depth && $head.parent.attrs.kind === "item")
      return commit(listDepth(source, format, getSourceSelection(), direction < 0), true);
    if (!depth || $head.depth < depth + 2) return false;

    const current = $head.before(depth + 2);
    const start = direction > 0 ? $head.end(depth + 2) : $head.start(depth);
    const end = direction > 0 ? $head.end(depth) : current;
    let target = null, targetCell = null;
    for (let index = lowerBound(visualFields, start, entry => entry.range.from); index < visualFields.length; index++) {
      const { from } = visualFields[index].range;
      if (from >= end) break;
      const $from = doc.resolve(from);
      if (!$from.parent.isTextblock || $from.depth < depth + 2) continue;
      const cell = $from.before(depth + 2);
      if (cell === targetCell) continue;
      target = $from;
      targetCell = cell;
      if (direction > 0) break;
    }
    if (!target) return false;
    dispatch?.(state.tr.setSelection(new TextSelection(target)).scrollIntoView());
    return true;
  };
  let outputResults = cellOutputOptions?.results, outputDoc = null, outputSet = DecorationSet.empty, outputTimer, outputVersion = 0, outputSaved = null, outputPlace;
  const clearOutputs = () => {
    outputSaved = outputDoc = null;
    outputSet = DecorationSet.empty;
    view.updateState(view.state);
  };
  const refreshOutputs = (delay = 150) => {
    clearTimeout(outputTimer);
    const version = ++outputVersion;
    if (format !== "quarto" || !outputResults) return;
    outputTimer = setTimeout(() => {
      const doc = view.state.doc, text = source, owners = objects;
      const isCurrent = () => version === outputVersion && view.state.doc === doc && source === text;
      import("./outputs.js").then(({ cellOutputs, placeOutputs }) => {
        if (!isCurrent()) return;
        const result = cellOutputs({ source: text, results: outputResults, project: typeof cellOutputOptions.project === "function" ? cellOutputOptions.project() : cellOutputOptions.project,
          labels: cellOutputOptions.labels, doc, objects: owners });
        outputSet = result.decorations;
        outputSaved = result.saved.length ? result.saved : null;
        outputPlace = placeOutputs;
        outputDoc = doc;
        view.updateState(view.state);
      }).catch(() => {
        if (isCurrent()) clearOutputs();
      });
    }, delay);
  };
  const outputPlugin = cellOutputOptions && new Plugin({
    props: { decorations: state => format === "quarto" && outputDoc === state.doc ? outputSet : null },
  });
  const taskBoxes = new Plugin({ props: { decorations: state =>
    taskDecorations(state.doc, tasks, task => commit(planTaskCycle(source, task), true)) } });
  const plugins = () => [taskBoxes, createReviewPlugin(reviewState(), lookupReview), blockMarks, ...(outputPlugin ? [outputPlugin] : []), ...(vimEnabled ? [vimPlugin ??= makeVim()] : []), keymap({
    "Mod-z": () => onUndo() === true, "Mod-Shift-z": () => onRedo() === true, "Mod-y": () => onRedo() === true,
    "Mod-b": () => { toggleMark("strong"); return true; }, "Mod-i": () => { toggleMark("em"); return true; },
    "Mod-f": () => { onSearch(); return true; },
    "Mod-Home": documentEdge(1), "Mod-End": documentEdge(-1),
    Tab: moveTableCell(1), "Shift-Tab": moveTableCell(-1),
    Enter: () => { if (!addParagraph("after") && !command("split") && statusTimer == null) refusedEdit(); return true; },
    "Shift-Enter": () => addParagraph("before"),
    Delete: joinBoundary(true), Backspace: joinBoundary(false),
  })];
  const sourceView = node => sourceNodeView(node, openObject);
  const linkView = mark => {
    const dom = document.createElement("span");
    dom.className = "pmv2-link";
    const contentDOM = document.createElement("span");
    const pencil = document.createElement("button");
    pencil.className = "pmv2-link-source";
    pencil.title = mark.attrs.target;
    bindSourceControl(pencil, () => openObject(mark.attrs.owner));
    // Keep native button activation out of the editor's editing keymap.
    pencil.addEventListener("keydown", event => event.stopPropagation());
    dom.append(contentDOM, pencil);
    return { dom, contentDOM,
      ignoreMutation: mutation => mutation.type !== "selection" && pencil.contains(mutation.target) };
  };
  const initial = setSource(source, format);
  view = new EditorView(host, {
    createSelectionBetween: equationSelection,
    state: initial,
    markViews: { source_link: linkView },
    nodeViews: { opaque: opaqueView, inline_opaque: opaqueView, container: sourceView, table: sourceView,
      figure(node) {
        const figure = figureNodeView(node, { resolveImage, openSource: openObject, isMarkdown: () => format === "markdown" });
        figureRefreshers.add(figure);
        return { ...figure, destroy() {
          figureRefreshers.delete(figure);
          figure.destroy();
        } };
      } },
    attributes: { class: "pm-content pmv2-content", role: "textbox", "aria-multiline": "true", "aria-label": m.pm_document() },
    handleTextInput(_view, from, to, text, defaultTr) {
      // IME updates may replace the entire DOM text node; its native default
      // transaction carries the caret inside that replacement.
      if ((view.composing || view.state.selection.empty) && from !== to && typeof defaultTr === "function") view.dispatch(defaultTr());
      else if (!typeText(from, to, text)) refusedEdit();
      return true;
    },
    handleDOMEvents: {
      keydown(current, event) {
        if (!(event instanceof KeyboardEvent)) return false;
        pasteAsPlain = event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v";
        if (!["Home", "ArrowLeft", "ArrowUp"].includes(event.key) ||
            event.isComposing || current.composing || vimEnabled) return false;
        // PM's recent-focus heuristic mistakes intentional navigation for a browser reset.
        // This optional private shape fails open if ProseMirror removes the heuristic.
        const input = /** @type {{input?: {lastFocus?: number}}} */ (current).input;
        if (typeof input?.lastFocus === "number") input.lastFocus = 0;
        return false;
      },
      beforeinput(current, event) {
        const selection = current.state.selection, handler = current.props.handleTextInput;
        if (!(event instanceof InputEvent) || !event.cancelable || event.defaultPrevented || event.isComposing || current.composing) return false;
        if (["deleteContentBackward", "deleteContentForward"].includes(event.inputType) && !selection.empty) {
          event.preventDefault();
          return deleteSelection();
        }
        if (event.inputType !== "insertText" || typeof event.data !== "string" || !event.data || /[\r\n]/.test(event.data) ||
            !(selection instanceof TextSelection) || typeof event.getTargetRanges !== "function" || !handler) return false;
        const targets = event.getTargetRanges(), target = targets.length === 1 ? targets[0] : null;
        if (!target || !current.dom.contains(target.startContainer) || !current.dom.contains(target.endContainer)) return false;
        for (const node of [target.startContainer, target.endContainer]) {
          const element = node.nodeType === Node.ELEMENT_NODE ? /** @type {Element} */ (node) : node.parentElement;
          if (element?.closest('[contenteditable="false"]')) return false;
        }
        let from, to;
        try {
          from = current.posAtDOM(target.startContainer, target.startOffset, 1);
          to = current.posAtDOM(target.endContainer, target.endOffset, -1);
        } catch { return false; }
        if (from !== selection.from || to !== selection.to) return false;
        const before = source, text = event.data;
        if (handler(current, from, to, text, () => current.state.tr.insertText(text, from, to)) !== true) return false;
        event.preventDefault();
        // Coalesce caret visibility with the next frame rather than measuring it for each key.
        if (source !== before && !inputScrollFrame) inputScrollFrame = requestAnimationFrame(() => {
          inputScrollFrame = 0;
          if (current.hasFocus()) current.dispatch(current.state.tr.scrollIntoView());
        });
        return true;
      },
      keyup() {
        pasteAsPlain = false;
        return false;
      },
      paste(current, event) {
        event.preventDefault();
        if (current.composing) return true;
        const plain = pasteAsPlain;
        pasteAsPlain = false;
        return pasteData(event.clipboardData, plain);
      },
      copy: (_view, event) => writeClipboard(event, false),
      cut: (_view, event) => writeClipboard(event, true),
    },
    handleDrop(current, event, slice, moved) {
      if (!moved) return false;
      const selection = current.state.selection, point = current.posAtCoords({ left: event.clientX, top: event.clientY });
      const { field, range } = visualOwner(selection.from, selection.to) || {}, { field: target, range: targetRange } = point && visualOwner(point.pos) || {};
      const plan = selection instanceof TextSelection && !selection.empty && selection.content().eq(slice) && field && target &&
        planMove(snapshot, { id: field.id, from: nativeLocal(field, selection.from - range.from), to: nativeLocal(field, selection.to - range.from),
          targetId: target.id, at: nativeLocal(target, point.pos - targetRange.from) });
      if (!commit(plan, true)) refusedEdit();
      return true;
    },
    dispatchTransaction(transaction) {
      const action = transaction.getMeta("visualVim");
      if (action != null) {
        if (action === "dd") nativeVimRegister = null;
        const selection = view.state.selection;
        const field = vimEnabled && transaction.docChanged && selection instanceof TextSelection && selection.empty
          ? fieldFor(selection.head) : null;
        const plan = field && (action === "dd" || action === "p")
          ? planVimBlock(snapshot, field.id, action, nativeVimRegister) : null;
        if (plan && commit(plan, true)) {
          if (action === "dd") nativeVimRegister = plan.register;
        } else view.updateState(view.state);
        return;
      }
      if (!transaction.docChanged) {
        view.updateState(view.state.apply(transaction));
        // Clicking the same caret after using the toolbar can leave Chromium without a DOM selection.
        if (transaction.getMeta("pointer") && view.hasFocus() && !view.dom.ownerDocument.getSelection()?.anchorNode) view.focus();
        // Review refreshes only change decorations. Notifying the selection
        // republishes Visual presence, which refreshes review props and would
        // dispatch another review transaction indefinitely.
        if (!isReviewUpdate(transaction)) notify();
        return;
      }
      // Native browser deletion and composition produce ReplaceSteps. Refuse
      // anything that does not prove one literal-field replacement.
      if (transaction.steps.length === 1) {
        const step = transaction.steps[0];
        if (step instanceof ReplaceStep && step.slice.openStart === 0 && step.slice.openEnd === 0) {
          let plain = true;
          step.slice.content.forEach(node => { if (!node.isText) plain = false; });
          if (plain && !view.state.doc.resolve(step.from).sameParent(view.state.doc.resolve(step.to)) &&
              replace(step.from, step.to, step.slice.content.textBetween(0, step.slice.content.size), transaction)) return;
          if (plain && view.state.doc.resolve(step.from).sameParent(view.state.doc.resolve(step.to))) {
            const before = view.state.doc.textBetween(step.from, step.to, "", "\ufffc");
            const after = step.slice.content.textBetween(0, step.slice.content.size);
            const change = changedMiddle(before, after);
            if (replace(step.from + change.from, step.from + change.to, change.insert, transaction)) return;
          }
        }
      }
      // Reapply authoritative state after rejected DOM mutations as well.
      view.updateState(view.state);
      refusedEdit();
    },
  });
  host.pmV2 = { view, getSnapshot: () => snapshot };
  return { view, retainDraft, resumeDraft(record) { const resumed = overlay.resume(record); if (resumed) { retainedDraft = null; clearEditStatus(); } return resumed; }, discardDraft() { retainedDraft = null; clearEditStatus(); }, getSnapshot: () => snapshot, applyPlan: plan => commit(plan, true), formatPlan: plan => formatAction(commit(plan, true)), getSource: () => source, getSourceSelection, getActiveMarks: () => selectionMarks().activeMarks, getMixedMarks: () => selectionMarks().mixedMarks, captureTypingStyle, setSource, toggleMark, focus: () => view.focus(),
    getSelectedSource, clipboardSelection, prepareCut, pasteClipboard, selectAll,
    insertDisplayMath() {
      if (pendingSourceDraft()) return formatAction(false);
      const plan = planDisplayMath(snapshot, getSourceSelection());
      if (!plan || !commit(plan, true)) return formatAction(false);
      if (overlay.open(plan.object.from, plan.object.to)) {
        const input = host.querySelector(".pmv2-object-source");
        const at = plan.source.slice(plan.object.from, plan.object.from + plan.placeholder).replace(/\r\n/g, "\n").length;
        if (input instanceof HTMLTextAreaElement) input.setSelectionRange(at, at + 1);
      }
      return true;
    },
    find: createSearch(view),
    refreshProject() {
      const project = includeProject?.() ?? null;
      const previousMacroKey = macroSet.key;
      macroSet = katexMacroSet.resolve(source, format, () => project);
      const textsChanged = format === "latex" && (project?.texts ?? null) !== projectTexts;
      if (textsChanged) { projectTexts = project?.texts ?? null; projectVersion++; }
      if ((macroSet.key !== previousMacroKey || textsChanged) && view) for (const refresh of objectRefreshers) refresh();
      if (!includeRefreshers.size) return;
      for (const refresh of includeRefreshers) refresh(project);
    },
    refreshGeneratedFigures(paths) {
      if (!figureRefreshers.size) return;
      const project = includeProject?.();
      for (const figure of figureRefreshers) figure.refreshGenerated(paths, project);
    },
    setResolved(table) {
      if ((table ?? null) === resolvedTable) return;
      resolvedTable = table ?? null;
      for (const refresh of objectRefreshers) refresh();
    },
    setQuartoResults(next) {
      if (!cellOutputOptions) return;
      outputResults = next;
      // Until the pending run is rendered, the old widgets belong only to the current document.
      outputSaved = null;
      refreshOutputs(0);
      if (!next) clearOutputs();
    },
    setReview(next = {}) {
      // The same authors object still holds offsets from before the latest edits.
      reviewData = next.authors && next.authors === hostAuthors ? { ...next, authors: reviewData.authors } : next;
      hostAuthors = next.authors;
      reviewSource = source;
      updateReview(view, reviewState());
    },
    setPresence(peers = []) {
      presencePeers = peers;
      view.updateState(view.state);
    },
    setVim(enabled) {
      const next = Boolean(enabled);
      if (next === vimEnabled) return;
      vimEnabled = next;
      view.updateState(view.state.reconfigure({ plugins: plugins() }));
      if (!next) { nativeVimRegister = null; vimPlugin = undefined; onMode("insert"); }
    },
    selectSource(anchor, head = anchor, focus = true, flashMs = 0) {
      if (!Number.isInteger(anchor) || !Number.isInteger(head)) return false;
      clearLanding();
      const selection = selectionFor(view.state.doc, { anchor, head }), { $head } = selection;
      if (Number.isFinite(flashMs) && flashMs > 0 && $head.depth && $head.parent.isTextblock) {
        landing = Decoration.node($head.before(), $head.after(), { class: "pm-landing-flash" });
        landingTimer = setTimeout(() => { clearLanding(); view.dispatch(view.state.tr); }, flashMs);
      }
      view.dispatch(view.state.tr.setSelection(selection));
      const scroller = view.dom.closest(".pm-app-scroll");
      if (scroller) {
        const { top, bottom } = scroller.getBoundingClientRect(), caret = view.coordsAtPos(view.state.selection.head);
        if (caret.top < top + 24 || caret.bottom > bottom - 24) scroller.scrollTop += (caret.top + caret.bottom - top - bottom) / 2;
      }
      if (focus) view.focus();
      return true;
    },
    destroy() { clearTimeout(outputTimer); clearTimeout(latexContextTimer); outputVersion++; outputSaved = outputDoc = null; clearLanding(); if (inputScrollFrame) cancelAnimationFrame(inputScrollFrame); clearEditStatus(); editStatus.remove(); overlay.destroy(); delete host.pmV2; view.destroy(); nativeMath?.destroy(); } };
}
