import { compileSourceEdits } from "../source-edits.js";
import { installEditorDocumentCss } from "../editor-document-css.js";
import { usesCalepin } from "../calepin-results.js";
import { formatOf } from "../formats.js";
import { createSourceOverlay } from "../prosemirror-v2/overlay.js";
import { mapHostSelection } from "../prosemirror-v2/host.js";
import { compilerPage } from "./engine.js";
import { validate } from "./contract.js";
import { typstEdges } from "./typst-edges.js";
import { surface } from "./surface.js";
import { formatPlan, toolbarState } from "./format.js";
import { createSearch } from "../prosemirror-v2/search.js";
import { visualShortcuts } from "./shortcuts.js";
import "./host.css";

// Only a fresh, directly typed escape can start a call. Keep offsets in
// source coordinates so a quoted hash elsewhere cannot become executable.
function typedCall(previous, from, insert) {
  if (insert === "\\#") return { start: from, next: from + 2, body: "", complete: false };
  if (!previous || previous.next !== from) return null;
  if (previous.complete) return { ...previous, next: from + insert.length };
  if (insert.length !== 1) return null;
  const body = previous.body + insert;
  if (!/^[\p{ID_Start}_][\p{ID_Continue}-]*(?:\(\d*\)?)?$/u.test(body)) return null;
  return { ...previous, next: from + 1, body, complete: /\(\d+\)$/.test(body) };
}

// Keep the mounted file's transactional binding in ProseMirrorPane. This
// adapter owns only the projection and the source snapshot it describes.
export function createCompilerEditor(host, {
  source, format, project, subscribeProject, labels, initialSourceSelection,
  onChange, onUndo, onRedo, onSelect, onSource, onSearch, active, onRejectedDraft, recoveryDraft,
}) {
  let disposed = false, running = false, generation = 0, timer;
  let locked = true, typing = null;
  let restore = initialSourceSelection && { ...initialSourceSelection, focus: false };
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
  const pane = surface(host, {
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
      updateSource(accepted.source);
      refresh(120);
      return true;
    },
    onHistory(direction) {
      typing = null;
      if (active()) direction < 0 ? onUndo() : onRedo();
    },
    onSelect() {
      const range = getSourceSelection();
      if (typing && (range?.anchor !== typing.next || range?.head !== typing.next)) typing = null;
      if (range) onSelect({ ...range, from: Math.min(range.anchor, range.head),
        to: Math.max(range.anchor, range.head), ...toolbarState(pane.view.state, format) });
    },
    onJump(jump) {
      if (active() && !locked && !retained && jump.file === file) overlay.open(jump.from, jump.to);
    },
  });
  pane.view.dom.classList.add("pm-content", "pmv2-content", "compiler-visual");

  const overlay = createSourceOverlay({
    host, readSource: () => source, onDraft: retainDraft,
    onClose() {
      if (locked && restore) restore.focus = true;
      else pane.view.focus();
    },
    replace(owner, change) {
      if (!active() || disposed || locked || source !== owner.baseSource) return false;
      const plan = compileSourceEdits(source, [change]);
      if (!plan) return false;
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
      if (!accepted) return false;
      setSource(accepted.source);
      return accepted.source === plan.source;
    },
  });

  function getSourceSelection() {
    const range = locked ? restore : pane.getSelection();
    return range ? { anchor: range.anchor, head: range.head } : null;
  }
  function setSource(next, changes = null) {
    typing = null;
    const mapped = mapHostSelection(source, next, getSourceSelection(), changes);
    restore = mapped && { ...mapped, focus: false };
    locked = true;
    pane.lock();
    updateSource(next);
    refresh();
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
      pane.reconcile(doc, runs, input, edges);
      locked = false;
      if (restore) pane.selectSource(restore.anchor, restore.head, restore.focus);
      restore = null;
    } catch {
      if (current()) fallback();
    } finally {
      running = false;
      if (!disposed && ticket !== generation) refresh();
    }
  }
  function interrupt() { typing = null; }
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
      restore = { anchor, head, focus };
      return true;
    },
    resumeDraft(record) {
      if (!active() || !overlay.resume(record)) return false;
      retained = null;
      return true;
    },
    discardDraft() { retained = null; },
    canRunCommands: () => false,
    command(name) {
      if (disposed || locked || pane.composing || !active() || retained) return false;
      const range = pane.getSelection();
      if (!range || range.file !== file) return false;
      const plan = formatPlan(source, format, range, pane.view.state.selection, name);
      if (!plan) return false;
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
      if (!accepted) return false;
      setSource(accepted.source, plan.changes);
      if (accepted.source !== plan.source) return false;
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
