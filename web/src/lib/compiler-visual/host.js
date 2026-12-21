import { ChangeSet } from "@codemirror/state";
import { AllSelection } from "prosemirror-state";
import { presentationMathML } from "./mathml.js";
import { compileSourceEdits } from "../source-edits.js";
import { installEditorDocumentCss } from "../editor-document-css.js";
import { usesCalepin } from "../calepin-results.js";
import { formatOf } from "../formats.js";
import { createSourceOverlay } from "../prosemirror-v2/overlay.js";
import { mapHostSelection } from "../prosemirror-shared/host-selection.js";
import { compilerPage } from "./engine.js";
import { resolveImageAssets } from "./image-assets.js";
import { validate } from "./contract.js";
import { typstEdges, typedCall } from "./typst-edges.js";
import { toggleTyping } from "./pending-style.js";
import { createObjectClipboard } from "./object-clipboard.js";
import { surface } from "./surface.js";
import { insertPlan } from "./insert.js";
import { formatPlan, toolbarState, pendingHeading, isMarkCommand } from "./format.js";
import { createSearch } from "../prosemirror-v2/search.js";
import { visualShortcuts } from "./shortcuts.js";
import "katex/dist/katex.min.css";
import "../prosemirror-v2/render.css";
import "../prosemirror-v2/view.css";
import "./host.css";

// Keep the mounted file's transactional binding in ProseMirrorPane. This
// adapter owns only the projection and the source snapshot it describes.
export function createCompilerEditor(host, {
  source, format, project, subscribeProject, labels, initialSourceSelection,
  onChange, onUndo, onRedo, onSelect, onSource, onSearch, active, onRejectedDraft, recoveryDraft,
}) {
  let disposed = false, running = false, generation = 0, timer;
  let locked = true, typing = null;
  let restore = initialSourceSelection && { ...initialSourceSelection, focus: false };
  let readPendingSelection = null;
  const file = project().main;
  installEditorDocumentCss(host.ownerDocument);
  host.setAttribute("aria-label", labels.document);
  let retained = recoveryDraft;
  function retainDraft(record, reason) {
    retained = record;
    onRejectedDraft?.(record, reason);
  }
  function updateSource(next) {
    source = next;
    overlay.sourceChanged(next);
    if (retained && !retained.stale && retained.baseSource !== next) {
      retainDraft({ ...retained, stale: true, reason: "source-changed" }, "source-changed");
    }
  }
  const objectClipboard = createObjectClipboard();
  const pane = surface(host, {
    objectClipboard,
    onEdit(change, direct) {
      if (locked || disposed || change.file !== file || !active()) return false;
      const { from, to, insert } = change;
      const plan = compileSourceEdits(source, change.changes ?? [{ from, to, insert, expected: source.slice(from, to) }]);
      if (!plan) return false;
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: change.isolateUndo });
      if (!accepted) return false;
      if (accepted.source !== plan.source) {
        setSource(accepted.source);
        return false;
      }
      typing = format === "typst" && direct && from === to ? typedCall(typing, from, insert) : null;
      if (change.clipboardCaret) {
        if (!applyLocalSource(accepted.source, plan)) return false;
        const { to } = change.clipboardCaret;
        restore = { anchor: to, head: to, focus: true, clipboard: change.clipboardCaret };
        return true;
      }
      updateSource(accepted.source);
      refresh(120);
      return true;
    },
    onHistory(direction) {
      typing = null;
      if (active()) direction < 0 ? onUndo() : onRedo();
    },
    onSelect: publishSelection,
    onJump(jump) {
      if (active() && !locked && !retained && jump.file === file) overlay.open(jump.from, jump.to, jump.block);
    },
  });
  pane.view.dom.classList.add("pm-content", "pmv2-content", "compiler-visual");
  pane.view.dom.dataset.compilerFormat = format;

  const overlay = createSourceOverlay({
    host, readSource: () => source, onDraft: retainDraft, writeCut: objectClipboard.write,
    onClose() {
      if (locked && restore) restore.focus = true;
      else pane.view.focus();
    },
    replace(owner, change) {
      // A newly inserted equation can be edited while its preview is
      // compiling. The overlay owns an exact range in the current source.
      if (!active() || disposed || source !== owner.baseSource) return false;
      if (format === "html" && /^<math[\s>]/i.test(owner.expected)) {
        const text = source.slice(owner.from, change.from) + change.insert + source.slice(change.to, owner.to);
        if (text && !presentationMathML(text)) return false;
      }
      const plan = compileSourceEdits(source, [change]);
      if (!plan) return false;
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
      if (!accepted) return false;
      return applyLocalSource(accepted.source, plan);
    },
  });

  function publishSelection() {
    const range = getSourceSelection();
    if (typing && (range?.anchor !== typing.next || range?.head !== typing.next)) typing = null;
    if (range) onSelect({ ...range, from: Math.min(range.anchor, range.head),
      to: Math.max(range.anchor, range.head), ...toolbarState(pane.view.state, format, source, range.head) });
  }
  function getSourceSelection() {
    const range = locked ? restore : pane.getSelection();
    return range ? { anchor: range.anchor, head: range.head } : null;
  }
  function setSource(next, changes = null) {
    typing = null;
    readPendingSelection = null;
    const mapped = mapHostSelection(source, next, getSourceSelection(), changes);
    restore = mapped && { ...mapped, focus: false };
    locked = true;
    pane.lock();
    updateSource(next);
    refresh();
  }

  function applyLocalSource(next, plan) {
    if (next !== plan.source) {
      setSource(next);
      return false;
    }
    const previousSource = source;
    const previousSelection = pane.view.state.selection;
    const readSelection = locked ? readPendingSelection : () => {
      if (pane.view.state.selection.eq(previousSelection)) return null;
      const selection = pane.getSelection();
      return selection?.file === file ? selection : null;
    };
    const changes = ChangeSet.of(plan.changes, previousSource.length, "\n");
    setSource(next, changes);
    // The old projection can still receive selection changes while it is
    // locked. Carry those positions through each accepted local edit.
    if (readSelection) readPendingSelection = () => {
      const mapped = mapHostSelection(previousSource, next, readSelection(), changes);
      return mapped && { ...mapped, focus: pane.view.hasFocus() };
    };
    return true;
  }

  function refresh(delay = 0) {
    generation++;
    clearTimeout(timer);
    timer = setTimeout(draw, delay);
  }
  function fallback() {
    if (format === "latex") {
      locked = true;
      pane.lock();
    }
    onSource();
  }

  async function draw() {
    if (disposed || running || !active()) return;
    running = true;
    const ticket = generation;
    const current = () => !disposed && ticket === generation && active();
    try {
      const { entry, texts, assets: digests = {}, compilerAssets } = project();
      const main = (format === "latex" || format === "typst") &&
        entry && formatOf(entry) === format && Object.hasOwn(texts, entry) ? entry : file;
      const input = { main, active: file, texts: { ...texts, [file]: source } };
      if (format === "typst" && usesCalepin(input.texts)) return onSource();
      let assets;
      if ((format === "typst" || format === "latex") && Object.keys(digests).length) {
        const held = await compilerAssets?.(digests);
        if (!current()) return;
        if (!held || held.missing?.length) return fallback();
        assets = held.assets;
      }
      const call = typing?.complete && typing;
      if (call && !pane.composing && source.startsWith("\\#" + call.body, call.start)) {
        const plan = compileSourceEdits(source, [{
          from: call.start, to: call.start + 1, insert: "", expected: "\\",
        }]);
        if (plan) {
          const trial = { ...input, texts: { ...input.texts, [file]: plan.source } };
          const compiled = await compilerPage({ ...trial, assets, digests }).catch(() => null);
          if (!current()) return;
          if (compiled && typing === call && !pane.composing) {
            const doc = new DOMParser().parseFromString(compiled.html, "text/html");
            const { runs } = validate(doc, compiled.map, trial);
            typing = null;
            const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
            if (!accepted) return;
            if (accepted.source !== plan.source) return setSource(accepted.source);
            updateSource(accepted.source);
            // The typed escape was removed. Discard the old local caret even
            // if the generated result has no source-addressable trailing edge.
            const focus = pane.view.hasFocus();
            pane.lock();
            pane.reconcile(doc, runs, trial, typstEdges(doc, runs, trial));
            const caret = call.next - 1;
            if (!pane.selectSource(caret, caret, focus) && focus) pane.view.focus();
            return;
          }
          typing = null;
        }
      }
      const page = await compilerPage({ ...input, assets, digests });
      if (!current()) return;
      if (!page) return fallback();
      const doc = new DOMParser().parseFromString(page.html, "text/html");
      const { runs, stats } = validate(doc, page.map, input);
      const edges = page.map && typstEdges(doc, runs, input);
      if (!stats.editableBytes && !edges?.size) {
        // During typing the current local projection can retain the caret
        // even when the compiler temporarily emits no writable literals.
        if (locked || format === "latex") fallback();
        return;
      }
      if ((format === "markdown" || format === "html") && compilerAssets && Object.keys(digests).length) {
        await resolveImageAssets(doc, main, digests, compilerAssets);
        if (!current()) return;
      }
      const newerSelection = readPendingSelection?.();
      readPendingSelection = null;
      if (newerSelection) restore = newerSelection;
      pane.reconcile(doc, runs, input, edges);
      locked = false;
      // A new block or mark can leave the numeric selection unchanged.
      // The PM selection listener won't fire in that case.
      if (restore) {
        const selected = restore.clipboard
          ? pane.selectClipboard(restore.clipboard.from, restore.clipboard.to)
          : pane.selectSource(restore.anchor, restore.head, restore.focus);
        if (!selected && restore.focus) pane.view.focus();
      }
      restore = null;
      publishSelection();
    } catch {
      if (current()) fallback();
    } finally {
      running = false;
      if (!disposed && ticket !== generation) refresh();
    }
  }
  function insert(range, key = null) {
    const plan = insertPlan(source, format, range, key);
    if (!plan) return false;
    const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
    if (!accepted) return false;
    if (!applyLocalSource(accepted.source, plan)) return false;
    restore = { anchor: plan.caret, head: plan.caret, focus: !plan.object };
    if (plan.object && overlay.open(plan.object.from, plan.object.to)) {
      const at = source.slice(plan.object.from, plan.object.from + plan.placeholder).replace(/\r\n/g, "\n").length;
      host.querySelector(".pmv2-object-source")?.setSelectionRange(at, at + 1);
    }
    return true;
  }

  function interrupt() { typing = null; }
  function canRunCommands() {
    return !disposed && !locked && !pane.locked && !pane.composing && active() && !retained;
  }
  host.addEventListener("focusout", interrupt);
  host.addEventListener("paste", interrupt, true);
  const stop = subscribeProject?.(() => { interrupt(); refresh(); });
  refresh();
  const editor = {
    find: createSearch(pane.view),
    view: pane.view, getSource: () => source, getSourceSelection, setSource,
    focus: () => pane.view.focus(),
    selectSource(anchor, head = anchor, focus = true) {
      if (!locked) return pane.selectSource(anchor, head, focus);
      readPendingSelection = null;
      restore = { anchor, head, focus };
      return true;
    },
    resumeDraft(record) {
      if (!active() || !overlay.resume(record)) return false;
      retained = null;
      return true;
    },
    discardDraft() { retained = null; },
    getSelectedSource() {
      const range = !locked && pane.getSelection();
      if (!range || range.file !== file) return "";
      return source.slice(Math.min(range.anchor, range.head), Math.max(range.anchor, range.head));
    },
    insertCitation(key, target) {
      if (disposed || locked || pane.composing || !active() || retained || target.source !== source || !key) return false;
      const range = pane.getSelection();
      if (!range || range.file !== file || target.selection?.anchor !== range.anchor || target.selection.head !== range.head) return false;
      return insert(range, key);
    },
    canRunCommands,
    clipboardType: null,
    clipboardSelection: () => canRunCommands() ? pane.clipboardSelection() : null,
    prepareCut: () => canRunCommands() ? pane.prepareCut() : null,
    pasteClipboard(clip) {
      if (canRunCommands()) pane.pasteClipboard(clip);
    },
    command(name) {
      if (disposed || locked || pane.composing || !active() || retained) return false;
      if (name === "undo") return onUndo() === true;
      if (name === "redo") return onRedo() === true;
      if (name === "select-all") {
        const { state } = pane.view;
        pane.view.dispatch(state.tr.setSelection(new AllSelection(state.doc)));
        return true;
      }
      const range = pane.getSelection(format === "typst" && isMarkCommand(name));
      if (!range || range.file !== file) return false;
      if (name === "displayMath") return insert(range);
      if ((name === "bullet" || name === "ordered") && !pane.view.state.selection.$head.parent.content.size)
        return pane.startList(format, name);
      if (toggleTyping(pane.view, name)) return true;
      if (pendingHeading(pane.view, format, source, range.head, name)) {
        publishSelection();
        return true;
      }
      const plan = formatPlan(source, format, range, pane.view.state.selection, name);
      if (!plan) return false;
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
      if (!accepted) return false;
      if (!applyLocalSource(accepted.source, plan)) return false;
      restore = { ...plan.caret, focus: true };
      return true;
    },
    destroy() {
      disposed = true;
      clearTimeout(timer);
      host.removeEventListener("focusout", interrupt);
      host.removeEventListener("paste", interrupt, true);
      stop?.();
      overlay.destroy();
      pane.destroy();
    },
  };
  pane.view.setProps({ handleKeyDown: visualShortcuts(editor.command, onSearch) });
  return editor;
}
