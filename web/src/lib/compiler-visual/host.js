import { remoteRanges } from "./remote.js";
import { ChangeSet } from "@codemirror/state";
import { AllSelection } from "prosemirror-state";
import { presentationMathML } from "./mathml.js";
import { compileSourceEdits } from "../source-edits.js";
import { installEditorDocumentCss } from "../editor-document-css.js";
import { usesCalepin } from "../calepin-results.js";
import { includesOf } from "../opening.js";
import { formatOf } from "../formats.js";
import { createSourceOverlay } from "../prosemirror-shared/overlay.js";
import { createImeHost } from "../prosemirror-shared/ime.js";
import { mapHostSelection } from "../prosemirror-shared/host-selection.js";
import { segments } from "../prosemirror-shared/graphemes.js";
import { q2VisualFormat } from "./q2.js";
import { compilerPage } from "./engine.js";
import { resolveImageAssets } from "./image-assets.js";
import { validate } from "./contract.js";
import { typstEdges, typedCall } from "./typst-edges.js";
import { toggleTyping } from "./pending-style.js";
import { createObjectClipboard } from "./object-clipboard.js";
import { surface } from "./surface.js";
import { codeBlockTargets } from "./code-block.js";
import { insertPlan } from "./insert.js";
import { formatPlan, toolbarState, pendingHeading, isMarkCommand } from "./format.js";
import { createSearch } from "../prosemirror-shared/search.js";
import { visualVim } from "../prosemirror-shared/vim.js";
import { visualEmacs, visualShortcuts } from "./shortcuts.js";
import { bindSourceControl } from "../prosemirror-shared/source-control.js";
import { setupRange } from "./setup-range.js";
import { metadataRange } from "./metadata-range.js";
import { loadTypstSyntax } from "../typst-language/module.js";
import { iconElement } from "../icons.js";
import { m } from "../paraglide/messages.js";
import "katex/dist/katex.min.css";
import "./source/view.css";
import "./host.css";

function includesFile(entry, file, texts) {
  const pending = new Set([entry]);
  for (const path of pending) {
    if (path === file) return true;
    for (const child of includesOf(path, texts)) pending.add(child);
  }
  return false;
}

// Keep the mounted file's transactional binding in ProseMirrorPane. This
// adapter owns only the projection and the source snapshot it describes.
export function createCompilerEditor(host, {
  source, format, project, subscribeProject, labels, initialSourceSelection, review, proofing = "off", dialect = "american",
  onChange, onUndo, onRedo, onSelect, onSource, onSearch, onStatus, active, onRejectedDraft, recoveryDraft, quartoResults = null, getQuartoResults = null,
  vim = false, emacs = false, onMode, onUnsupported,
}) {
  let disposed = false, running = false, generation = 0, timer;
  const typstSyntaxReady = format === "typst" ? loadTypstSyntax() : null;
  let locked = true, typing = null, lockedTyping = null;
  // Once anything typed during a lock is dropped, so is the rest of it.
  let rejected = false, stalled = false, retries = 0, noticeUntil = 0;
  // The PM selection that `restore` accounts for.
  let lockSelection;
  let hasProjection = false;
  let restore = initialSourceSelection && { ...initialSourceSelection, focus: false };
  let readPendingSelection = null;
  const file = project().main;
  const q2 = q2VisualFormat(format);
  installEditorDocumentCss(host.ownerDocument);
  host.setAttribute("aria-label", labels.document);
  let retained = recoveryDraft;
  function retainDraft(record, reason) {
    retained = record;
    onRejectedDraft?.(record, reason);
  }
  function updateSource(next) {
    pane.sourceChanged(next);
    source = next;
    overlay.sourceChanged(next);
    if (retained && !retained.stale && retained.baseSource !== next) {
      retainDraft({ ...retained, stale: true, reason: "source-changed" }, "source-changed");
    }
  }
  function reject() {
    rejected = true;
    noticeUntil = Date.now() + 4000;
    onStatus?.("edit-rejected");
  }
  function discardLockedTyping() {
    if (!lockedTyping) return;
    lockedTyping = null;
    reject();
  }
  function caretMoved() {
    return !lockedTyping.selection.eq(pane.view.state.selection);
  }
  function queueLockedInput(text) {
    if (!locked || stalled || rejected || !text) return reject();
    if (lockedTyping) {
      if (caretMoved()) return reject();
      lockedTyping.text += text;
      return;
    }
    // The old projection's caret is in old source coordinates. Use `restore`,
    // or the mapped position if the user has moved since a local edit.
    const { selection } = pane.view.state;
    const at = readPendingSelection?.() ?? (selection.eq(lockSelection) ? restore : null);
    if (!at || at.anchor !== at.head) return reject();
    lockedTyping = { source, at: at.anchor, text, selection };
  }
  function lockedBackspace() {
    // With nothing queued it would delete source we cannot verify yet.
    if (!locked || stalled || rejected || !lockedTyping || caretMoved()) return reject();
    const { text } = lockedTyping;
    const size = segments(text)?.containing(text.length - 1).segment.length ?? 1;
    lockedTyping.text = text.slice(0, -size);
    if (!lockedTyping.text) lockedTyping = null;
  }
  function moveLockedTyping(next, changes) {
    const { at } = lockedTyping;
    const known = remoteRanges(source, next, changes) ? changes : null;
    let lost = false;
    if (known) known.iterChanges((from, to) => { if (from < at && to > at) lost = true; });
    // Without explicit changes, one side of the caret must be untouched.
    else lost = source.slice(0, at) !== next.slice(0, at) && !(at < source.length && next.endsWith(source.slice(at)));
    if (lost) return discardLockedTyping();
    lockedTyping.at = mapHostSelection(source, next, { anchor: at, head: at }, known).anchor;
    lockedTyping.source = next;
  }
  function flushLockedInput(queued) {
    const selection = pane.view.hasFocus() && queued.source === source && pane.getSelection();
    const { from, to, empty } = pane.view.state.selection;
    if (!selection || selection.file !== file || selection.anchor !== queued.at || selection.head !== queued.at ||
        !empty || !pane.edit(from, to, queued.text)) onStatus?.("edit-rejected");
  }
  function history(direction) {
    typing = null;
    if (!active()) return false;
    // Queued text is the newest step and was never written.
    if (lockedTyping) {
      if (direction < 0) lockedTyping = null;
      return true;
    }
    return (direction < 0 ? onUndo() : onRedo()) === true;
  }
  // PM owns provisional text until compositionend. Expose only acknowledged
  // source to the binding and defer remote projections until the final rebase.
  const ime = createImeHost({
    source, format, accept: onChange, reject: retainDraft, mapSelection: mapHostSelection,
    editor: () => ({
      getSource: () => source, getSourceSelection, setReview: pane.setReview,
      captureTypingStyle() { interrupt(); generation++; return null; },
      setSource(next, _format, selection) {
        if (next !== source || pane.locked) {
          setSource(next);
          restore = selection && { ...selection, focus: pane.view.hasFocus() };
        } else {
          updateSource(next);
          refresh(120);
        }
      },
    }),
  });
  const objectClipboard = createObjectClipboard();
  const pane = surface(host, {
    objectClipboard, review, source, format, proofing, dialect,
    onLockedInput: queueLockedInput,
    onLockedBackspace: lockedBackspace,
    onSelfLock(offset) {
      if (ime.active) return;
      locked = true;
      readPendingSelection = null;
      restore = { anchor: offset, head: offset, focus: pane.view.hasFocus() };
      lockSelection = pane.view.state.selection;
    },
    onEditRejected: () => locked || pane.locked ? reject() : onStatus?.("edit-rejected"),
    onHiddenComment({ from, to }, text) {
      if (retained || !active()) return;
      const reason = "transaction-crosses-hidden-comment";
      retainDraft({ engine: "v2", kind: "hidden-comment", source: text, from, to, baseSource: source, reason }, reason);
    },
    onEdit(change, direct) {
      if (disposed || change.file !== file || !active()) return false;
      if (locked) {
        onStatus?.("edit-rejected");
        return false;
      }
      const { from, to, insert } = change;
      const plan = compileSourceEdits(source, change.changes ?? [{ from, to, insert, expected: source.slice(from, to) }]);
      if (!plan) {
        onStatus?.("edit-rejected");
        return false;
      }
      if (ime.active) {
        if (!ime.change({ ...plan, baseSource: source })) {
          onStatus?.("edit-rejected");
          return false;
        }
        source = plan.source;
        return true;
      }
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: change.isolateUndo });
      if (!accepted) {
        onStatus?.("edit-rejected");
        return false;
      }
      if (accepted.source !== plan.source) {
        setSource(accepted.source);
        onStatus?.("edit-rejected");
        return false;
      }
      typing = format === "typst" && direct && from === to ? typedCall(typing, from, insert) : null;
      if (change.clipboardCaret) {
        if (!applyLocalSource(accepted.source, plan)) {
          onStatus?.("edit-rejected");
          return false;
        }
        const { to } = change.clipboardCaret;
        restore = { anchor: to, head: to, focus: true, clipboard: change.clipboardCaret };
        return true;
      }
      updateSource(accepted.source);
      refresh(120);
      return true;
    },
    onHistory: history,
    onSelect: publishSelection,
    onJump(jump) {
      if (active() && !locked && !retained && jump.file === file) overlay.open(jump.from, jump.to, jump.block);
    },
  });
  pane.view.dom.classList.add("pm-content", "pmv2-content", "compiler-visual");
  pane.view.dom.dataset.compilerFormat = format;
  lockSelection = pane.view.state.selection;

  const overlay = createSourceOverlay({
    host, readSource: () => source, onDraft: retainDraft, writeCut: objectClipboard.write,
    onClose() {
      // The page stays on the edited object, wherever the caret was left.
      if (locked && restore) Object.assign(restore, { focus: true, keepScroll: true });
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

  // Keep metadata outside the editable projection and out of copied prose.
  const preamble = document.createElement("div");
  preamble.className = "compiler-preamble-source";
  preamble.dataset.sourceObject = "preamble";
  const preambleButton = document.createElement("button");
  preambleButton.setAttribute("aria-haspopup", "dialog");
  preambleButton.title = m.pm_edit_source();
  preambleButton.append(iconElement("pencil"), m.folds_preamble(), iconElement("chevron-right"));
  preamble.append(preambleButton);
  function preambleRange() {
    if (format === "markdown" || format === "quarto") {
      const open = /^\uFEFF?---[ \t]*\r?\n/.exec(source);
      if (!open) return null;
      const close = /^(?:---|\.\.\.)[ \t]*\r?$/gm;
      close.lastIndex = open[0].length;
      const end = close.exec(source);
      return end && {
        from: Number(source.startsWith("\uFEFF")),
        to: end.index + end[0].replace(/\r$/, "").length,
      };
    }
    if (format === "latex" || format === "typst") return setupRange(format, source) || null;
    if (format === "html" || format === "org") return metadataRange(format, source) || null;
    return null;
  }
  function updatePreamble() {
    const range = preambleRange();
    if (!range) {
      preamble.remove();
      return;
    }
    if (!preamble.parentNode) host.insertBefore(preamble, pane.view.dom);
  }
  bindSourceControl(preambleButton, () => {
    const range = preambleRange();
    if (range && canRunCommands()) overlay.open(range.from, range.to, null);
  });
  preambleButton.setAttribute("aria-label", m.folds_preamble());
  function publishSelection() {
    if (ime.active) return;
    const range = getSourceSelection();
    if (typing && (range?.anchor !== typing.next || range?.head !== typing.next)) typing = null;
    if (range) onSelect({ ...range, from: Math.min(range.anchor, range.head),
      to: Math.max(range.anchor, range.head), ...toolbarState(pane.view.state, format, source, range.head) });
  }
  function getSourceSelection() {
    const range = locked ? restore : pane.getSelection();
    return range ? { anchor: range.anchor, head: range.head } : null;
  }
  function setSource(next, changes = null, local = false) {
    if (next !== source) {
      stalled = false;
      if (lockedTyping) local ? discardLockedTyping() : moveLockedTyping(next, changes);
    }
    const map = !local && !locked && remoteRanges(source, next, changes);
    if (map && pane.rebaseRemote(source, next, map)) {
      const call = typing && map(typing.start, typing.next);
      typing = call ? { ...typing, start: call.from, next: call.to } : null;
      updateSource(next);
      publishSelection();
      refresh();
      return;
    }
    typing = null;
    readPendingSelection = null;
    const mapped = mapHostSelection(source, next, getSourceSelection(), changes);
    restore = mapped && { ...mapped, focus: false };
    if (!locked) lockSelection = pane.view.state.selection;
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
    setSource(next, changes, true);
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
    retries = 0;
    clearTimeout(timer);
    timer = setTimeout(draw, delay);
  }
  function fallback(retry = false) {
    if (hasProjection) {
      // An unlocked projection still matches the source and stays editable.
      // A locked one describes older source and waits for a new compile;
      // `restore` survives, but nothing more is queued against it.
      if (locked || pane.locked) {
        discardLockedTyping();
        locked = stalled = true;
        pane.lock();
      }
      onStatus?.("compile-failed");
      if (retry && retries < 3) timer = setTimeout(draw, 1000 * 2 ** retries++);
      return;
    }
    discardLockedTyping();
    restore = null;
    if (format === "latex" || q2) {
      locked = true;
      pane.lock();
    }
    onSource();
  }

  async function draw() {
    if (disposed || running || ime.active || !active()) return;
    running = true;
    const ticket = generation;
    const current = () => !disposed && ticket === generation && active();
    try {
      const { entry, texts, assets: digests = {}, compilerAssets, compilerProject } = project();
      const main = (format === "latex" || format === "typst" || q2) &&
        entry && formatOf(entry) === format && Object.hasOwn(texts, entry) &&
        (!q2 || includesFile(entry, file, texts)) ? entry : file;
      const input = { main, active: file, texts: { ...texts, [file]: source } };
      if (format === "typst" && usesCalepin(input.texts)) return onSource();
      let assets;
      if ((format === "typst" || format === "latex" || q2) && Object.keys(digests).length) {
        const held = await compilerAssets?.(digests);
        if (!current()) return;
        if (!held || held.missing?.length) return fallback(true);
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
      const tree = {
        ...input, assets, digests,
        ...(q2 && { quartoResults: getQuartoResults ? getQuartoResults(main) : quartoResults }),
      };
      let page = await compilerPage(tree, "", q2 ? { project: compilerProject || undefined, current } : {});
      if (typstSyntaxReady) await typstSyntaxReady;
      if (!current()) return;
      // Some engines legitimately return no page for an empty source. Keep
      // the empty Visual landing available; there is no source text whose
      // provenance could be guessed. Non-empty documents still require the
      // normal compiler page and map.
      if (!page && source.length === 0) page = { ok: true, html: "" };
      if (!page || page.ok === false || (q2 && !page.map && source.length !== 0)) return fallback();
      const doc = new DOMParser().parseFromString(page.html, "text/html");
      const { runs, stats } = validate(doc, page.map, input);
      let edges = page.map && typstEdges(doc, runs, input);
      const noText = !stats.editableBytes && !stats.includedBytes && !edges?.size;
      const q2Code = noText && q2 && codeBlockTargets(doc, input, runs, () => null).size > 0;
      const q2Saved = noText && q2 && Array.isArray(page.map?.cells) &&
        page.map.cells.length === doc.querySelectorAll(".lp-cell-output").length &&
        page.map.cells.some(cell => cell?.file === input.active);
      // An actually empty source has a trustworthy insertion point at offset
      // zero, even when the compiler emits no text node. Materialize that
      // landing in the parsed document; never do this for non-empty source or
      // infer a location from an arbitrary rendered element.
      const emptyLanding = noText && !q2Code && !q2Saved && source.length === 0;
      if (emptyLanding) {
        const paragraph = doc.createElement("p");
        doc.body.append(paragraph);
        edges ??= new Map();
        edges.set(paragraph, { after: 0 });
      }
      if (noText && !q2Code && !q2Saved && !emptyLanding && !stats.bodyBytes) {
        // During typing the current local projection can retain the caret
        // even when the compiler temporarily emits no writable literals.
        // A rendered object-only page is still a trustworthy projection and
        // must be reconciled, otherwise a locked pane can never recover.
        if (!hasProjection) {
          onStatus?.("no-text");
          fallback();
          return;
        } else {
          if (pane.locked) onStatus?.("compile-failed");
          return;
        }
      }
      if ((format === "markdown" || format === "html" || format === "org" || q2) && compilerAssets && Object.keys(digests).length) {
        await resolveImageAssets(doc, main, digests, compilerAssets);
        if (!current()) return;
      }
      const newerSelection = readPendingSelection?.();
      readPendingSelection = null;
      if (newerSelection) restore = newerSelection;
      // Queued text keeps its own place. Taken before reconcile so that the
      // selection updates it causes cannot touch the queue.
      const queued = lockedTyping;
      lockedTyping = null;
      if (queued) restore = { anchor: queued.at, head: queued.at, focus: pane.view.hasFocus() };
      pane.reconcile(doc, runs, q2 ? { ...input, savedCells: page.map?.cells } : input, edges);
      hasProjection = true;
      retries = 0;
      onStatus?.("ready");
      locked = false;
      updatePreamble();
      // A new block or mark can leave the numeric selection unchanged.
      // The PM selection listener won't fire in that case.
      if (restore) {
        const selected = restore.clipboard
          ? pane.selectClipboard(restore.clipboard.from, restore.clipboard.to)
          : pane.selectSource(restore.anchor, restore.head, restore.focus && !restore.keepScroll, restore.flashMs);
        // `view.focus` alone does not scroll to the selection.
        if ((!selected || restore.keepScroll) && restore.focus) pane.view.focus();
      }
      restore = null;
      rejected = stalled = false;
      if (queued) flushLockedInput(queued);
      // "ready" clears the status, also from the compile that follows a flush.
      if (Date.now() < noticeUntil) onStatus?.("edit-rejected");
      publishSelection();
    } catch {
      // A worker or asset failure may be transient.
      if (current()) fallback(true);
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
    return !disposed && !locked && !pane.locked && !pane.partial && !ime.active && !pane.composing && active() && !retained;
  }
  const focusout = () => { interrupt(); discardLockedTyping(); };
  host.addEventListener("focusout", focusout);
  host.addEventListener("paste", interrupt, true);
  const detachIme = ime.attach(pane.view.dom);
  const stop = subscribeProject?.(() => { interrupt(); refresh(); });
  refresh();
  function makeVim() {
    return visualVim({
      onUndo: () => { history(-1); },
      onRedo: () => { history(1); },
      onEdit: (from, to, text) => pane.edit(from, to, text),
      onSearch, onMode, onUnsupported, blockEdits: false, onDeleteBlock: () => pane.deleteBlock(),
    });
  }
  function makeEmacs() {
    return visualEmacs({
      edit: (from, to, text) => pane.edit(from, to, text),
      onUndo: () => { history(-1); },
    });
  }
  let vimPlugin = vim ? makeVim() : null;
  let emacsPlugin = emacs ? makeEmacs() : null;
  const editor = {
    setVim(enabled) {
      if (Boolean(enabled) === Boolean(vimPlugin)) return;
      vimPlugin = enabled ? makeVim() : null;
      if (!enabled) onMode?.("insert");
    },
    setDiagnostics(text, list) {
      if (!disposed && text === source && !pane.locked && !pane.partial) pane.setDiagnostics(list);
    },
    setProofing: pane.setProofing,
    setEmacs(enabled) {
      if (Boolean(enabled) === Boolean(emacsPlugin)) return;
      emacsPlugin = enabled ? makeEmacs() : null;
    },
    find: createSearch(pane.view),
    replaceSearch(query, insert) {
      if (disposed || locked || typeof query !== "string" || typeof insert !== "string") return false;
      const { selection, doc } = pane.view.state;
      if (selection.empty) return false;
      const visible = doc.textBetween(selection.from, selection.to, " ", "￼");
      if (visible.toLocaleLowerCase() !== query.toLocaleLowerCase()) return false;
      // surface.edit validates the PM interval against its current provenance
      // and routes the resulting source edit through the normal guarded host.
      return pane.edit(selection.from, selection.to, insert);
    },
    setReview: ime.setReview, setPresence: pane.setPresence,
    refreshQuartoResults() { if (q2) refresh(); },
    view: pane.view, getSource: () => ime.active ? ime.getSource() : source,
    getSourceSelection: ime.getSourceSelection,
    setSource(next, changes) {
      if (ime.active) ime.sync(next, changes);
      else setSource(next, changes);
    },
    focus: () => pane.view.focus(),
    selectSource(anchor, head = anchor, focus = true, flashMs = 0) {
      if (!locked) return pane.selectSource(anchor, head, focus, flashMs);
      // Later typing belongs at the new place, which cannot be queued.
      if (lockedTyping) reject();
      lockSelection = pane.view.state.selection;
      readPendingSelection = null;
      restore = { anchor, head, focus, flashMs };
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
      if (!canRunCommands() || target.source !== source || !key) return false;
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
      if (disposed || ime.active || pane.composing || !active() || retained) return false;
      // History belongs to the source, so it works while the pane is locked.
      if (name === "undo") return history(-1);
      if (name === "redo") return history(1);
      if (locked) {
        reject();
        return false;
      }
      if (pane.partial) return false;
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
      const projected = pane.projectHeading(name, file, plan);
      if (projected !== null) {
        if (projected) publishSelection();
        return projected;
      }
      const accepted = onChange({ ...plan, baseSource: source, isolateUndo: true });
      if (!accepted) return false;
      if (!applyLocalSource(accepted.source, plan)) return false;
      restore = { ...plan.caret, focus: true };
      return true;
    },
    destroy() {
      disposed = true;
      clearTimeout(timer);
      host.removeEventListener("focusout", focusout);
      host.removeEventListener("paste", interrupt, true);
      stop?.();
      detachIme();
      overlay.destroy();
      preamble.remove();
      pane.destroy();
    },
  };
  const shortcuts = visualShortcuts(editor.command, onSearch);
  pane.view.setProps({
    handleKeyDown(view, event) {
      return vimPlugin?.props.handleKeyDown?.call(vimPlugin, view, event) ||
        emacsPlugin?.props.handleKeyDown?.call(emacsPlugin, view, event) || shortcuts(view, event);
    },
  });
  return editor;
}
