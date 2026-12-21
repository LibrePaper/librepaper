import { compileSourceEdits } from "../source-edits.js";
import { usesCalepin } from "../calepin-results.js";
import { formatOf } from "../formats.js";
import { mapHostSelection } from "../prosemirror-v2/host.js";
import { compilerPage } from "./engine.js";
import { oxideEdit } from "./oxide-policy.js";
import { validate } from "./contract.js";
import { surface } from "./surface.js";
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

// Intersect literal runs with the loopback bridge's approved prose slots.
// A single compiler run may include both a slot and its locked surroundings.
// The original phrase mask still gates each individual change in oxideEdit.
function restrictProse(runs, ranges) {
  for (const [node, entries] of runs) {
    runs.set(node, entries.flatMap(run => {
      if (!run.editable) return [run];
      const parts = [];
      for (const slot of ranges) {
        if (slot.file !== run.file || !slot.allowed?.some(Boolean)) continue;
        const from = Math.max(run.from, slot.from), to = Math.min(run.to, slot.to);
        if (from < to) parts.push({ ...run, from, to,
          start: run.start + from - run.from, end: run.start + to - run.from });
      }
      return parts;
    }));
  }
}

// Keep the mounted file's transactional binding in ProseMirrorPane. This
// adapter owns only the projection and the source snapshot it describes.
export function createCompilerEditor(host, {
  source, format, project, subscribeProject, labels, initialSourceSelection,
  onChange, onUndo, onRedo, onSelect, onSource, active,
}) {
  let disposed = false, running = false, generation = 0, timer;
  let locked = true, typing = null;
  let oxideRanges = [];
  let restore = initialSourceSelection && { ...initialSourceSelection, focus: false };
  const file = project().main;
  host.setAttribute("aria-label", labels.document);
  const pane = surface(host, {
    onEdit(change, direct) {
      if (locked || disposed || change.file !== file || !active()) return false;
      const nextRanges = format === "latex" ? oxideEdit(oxideRanges, source, change) : oxideRanges;
      if (!nextRanges) return false;
      const { from, to, insert } = change;
      const plan = compileSourceEdits(source, [{ from, to, insert, expected: source.slice(from, to) }]);
      if (!plan) return false;
      const accepted = onChange({ ...plan, baseSource: source });
      if (!accepted) return false;
      if (accepted.source !== plan.source) {
        setSource(accepted.source);
        return false;
      }
      oxideRanges = nextRanges;
      typing = format === "typst" && direct && from === to ? typedCall(typing, from, insert) : null;
      source = accepted.source;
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
        to: Math.max(range.anchor, range.head), maxHeading: 6 });
    },
    onJump(jump) {
      if (active() && !locked && jump.file === file) onSource({ ...jump, baseSource: source });
    },
  });
  pane.view.dom.classList.add("pm-content", "pmv2-content", "compiler-visual");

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
    source = next;
    refresh();
  }

  function refresh(delay = 0) {
    generation++;
    clearTimeout(timer);
    timer = setTimeout(draw, delay);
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
      if (format === "typst" && Object.keys(digests).length) {
        const held = await compilerAssets?.(digests);
        if (!current()) return;
        if (!held || held.missing?.length) return onSource();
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
            source = accepted.source;
            pane.reconcile(doc, runs, trial);
            const caret = call.next - 1;
            if (!pane.selectSource(caret, caret, pane.view.hasFocus())) {
              onSource({ from: caret, to: caret, baseSource: source });
            }
            return;
          }
          typing = null;
        }
      }
      const page = await compilerPage({ ...input, assets, digests });
      if (!current()) return;
      if (!page) return onSource();
      const doc = new DOMParser().parseFromString(page.html, "text/html");
      const { runs, stats } = validate(doc, page.map, input);
      if (format === "latex") {
        oxideRanges = page.oxideRanges ?? [];
        restrictProse(runs, oxideRanges);
      }
      if (!stats.editableBytes) {
        // During typing the current local projection can retain the caret
        // even when the compiler temporarily emits no writable literals.
        if (locked) onSource();
        return;
      }
      pane.reconcile(doc, runs, input);
      locked = false;
      if (restore) pane.selectSource(restore.anchor, restore.head, restore.focus);
      restore = null;
    } catch {
      if (current()) onSource();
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
  return {
    view: pane.view, getSource: () => source, getSourceSelection, setSource,
    focus: () => pane.view.focus(),
    selectSource(anchor, head = anchor, focus = true) {
      if (!locked) return pane.selectSource(anchor, head, focus);
      restore = { anchor, head, focus };
      return true;
    },
    canRunCommands: () => false,
    command: () => false,
    destroy() {
      disposed = true;
      clearTimeout(timer);
      host.removeEventListener("focusout", interrupt);
      host.removeEventListener("paste", interrupt, true);
      stop?.();
      pane.destroy();
    },
  };
}
