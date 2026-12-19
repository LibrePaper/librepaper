<script>
  import { onMount, tick, untrack } from "svelte";
  import { LANDING_FLASH_MS } from "../lib/landing-flash.js";
  import { EditorSelection } from "@codemirror/state";
  import { m } from "../lib/paraglide/messages.js";
  import Icon from "./Icon.svelte";
  import { draftComparison } from "../lib/prosemirror-shared/draft-comparison.js";
  import { undo, redo, undoManagerField } from "../lib/loro-undo.js";
  import { acknowledgeEditPlan, validateEditPlan } from "../lib/edit-transactions.js";
  import { createEditTransactionGroups } from "../lib/edit-history.js";
  import { VERBS } from "../lib/annotating.js";
  import { rankEntries, entryLabel, entryDetail } from "../lib/bibliography.js";

  let { target, format, spellcheck = false, project, subscribeProject = null, sourcePath = null, fileId, activeFile, isActive = () => true, bibliography = [], keys = "default", review = null, recoveryDraft = null, quartoResults = null, resultsRevision = "", onRecovery = () => {}, onCaret = () => {}, getSelectionRevision, editFile, getEditSnapshot, submitVisualInsertion, onEditInSource = null, canEditInSource = false, peers = [], onPresence = () => {} } = $props();
  let host = $state(null);
  let editor;
  let activeMarks = $state(/** @type {string[]} */ ([]));
  let mixedMarks = $state(/** @type {string[]} */ ([]));
  const commandMarks = /** @type {Record<string, string>} */ ({ bold: "strong", italic: "em", superscript: "superscript", subscript: "subscript" });
  let pendingSourceSelection = null;
  let applying = false;
  let projectedRevision = null;
  // CodeMirror Text is immutable. Keep only the currently observed document,
  // so synchronous host echo and post-dispatch validation share one flatten.
  let sourceDocument = null;
  let sourceText = "";
  function sourceString(document) {
    if (sourceDocument !== document) {
      sourceText = document.toString();
      sourceDocument = document;
    }
    return sourceText;
  }

  let searchOpen = $state(false);
  let searchQuery = $state("");
  let searchResult = $state(null);
  let vimMode = $state("insert");
  let unsupportedKeys = $state("");
  let searchInput = $state(null);
  let maxHeading = $state(6);
  let blockStyle = $state("paragraph");
  let selectedText = $state(false);
  /** @type {{anchor: number, head: number} | null} */
  let annotationDismissedFor = $state(null);
  let canCopyNativeSource = $state(false);
  let nativeCopyFailed = $state(false);
  let citationDialog;
  let citationTarget = null;
  let citationInput = $state(null);
  let citationOpen = $state(false);
  let citationQuery = $state("");
  let citationFailed = $state(false);
  const citationMatches = $derived(rankEntries(bibliography, citationQuery).slice(0, 100));
  let comparisonSource = $state("");
  let comparisonCurrent = $state();
  function revealComparison(event) {
    if (!event.currentTarget.open || !comparisonCurrent) return;
    const { from, to, current } = comparison;
    comparisonCurrent.setSelectionRange(from, to);
    // Native textareas do not reveal a selection unless focused. Estimate its
    // visual line from their actual width and font, leaving keyboard focus alone.
    const style = getComputedStyle(comparisonCurrent);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    context.font = style.font;
    const width = Math.max(1, comparisonCurrent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const lines = current.slice(0, from).split("\n");
    const rows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(context.measureText(line).width / width)), 0) - 1;
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4;
    comparisonCurrent.scrollTop = Math.max(0, rows * lineHeight - comparisonCurrent.clientHeight / 3);
  }
  const comparison = $derived(draftComparison(recoveryDraft, comparisonSource));
  const recoveryMessage = $derived(recoveryDraft?.reason === "source-changed" ? m.pm_source_outdated() : recoveryDraft?.reason === "transaction-crosses-hidden-comment" && canEditInSource ? m.pm_hidden_comment_conflict() : m.pm_source_invalid());
  const compositionCanOpenSource = $derived(recoveryDraft?.kind === "composition" && !recoveryDraft.stale && canEditInSource && Number.isInteger(recoveryDraft.from) && (target ? sourceString(target.state.doc) : undefined) === recoveryDraft.baseSource);
  let labels = {
    document: m.pm_document(), editMath: m.pm_edit_math(),
    apply: m.pm_apply(), cancel: m.pm_cancel(), discard: m.pm_discard(), delete: m.common_delete(), editCitation: m.pm_edit_citation(),
    editSource: m.pm_edit_source(), figure: m.pm_figure(), card: m.pm_card(),
    cellFenceOptions: m.pm_cell_fence_options(), cellOptions: m.pm_cell_options(),
    cellSource: m.pm_cell_source(), cellOutput: m.pm_cell_output(), staleOutput: m.quarto_output_stale(),
  };
  const toolbar = [
    ["undo", m.pm_undo(), "↶"], ["redo", m.pm_redo(), "↷"],
    ["bold", m.pm_bold(), "B"], ["italic", m.pm_italic(), "I"],
    ["superscript", m.pm_superscript(), "x²"], ["subscript", m.pm_subscript(), "x₂"],
    ["bullet", m.pm_bullet(), "•≡"],
    ["ordered", m.pm_ordered(), "1≡"], ["displayMath", m.pm_math(), "∑"],
  ];

  export function focus() { editor?.focus(); }
  export function isReady() { return Boolean(editor); }
  export function isFocused() { return Boolean(editor?.view?.hasFocus()); }
  export function getSource() { return editor?.getSource() ?? null; }
  export function canRunCommands() { return editor?.canRunCommands() ?? false; }
  export function maxMenuHeading() { return maxHeading; }

  export function runCommand(name) { return editor?.command(name) ?? false; }

  export function captureClipboardTarget() {
    const current = editor;
    if (!current?.canRunCommands()) return null;
    const { doc, selection, storedMarks } = current.view.state;
    return {
      type: current.clipboardType,
      content: current.clipboardSelection,
      prepareCut: current.prepareCut,
      paste: current.pasteClipboard,
      isCurrent: () => editor === current && current.canRunCommands() && current.view.state.doc === doc &&
        current.view.state.selection === selection && current.view.state.storedMarks === storedMarks,
    };
  }

  export function getSourceSelection() {
    const range = editor?.getSourceSelection();
    if (!range) return null;
    return { file: fileId, revision: projectedRevision, from: Math.min(range.anchor, range.head), to: Math.max(range.anchor, range.head), ...range };
  }

  function publishPresence() {
    if (ownsPane()) onPresence(isFocused() ? getSourceSelection() : null, token);
  }

  $effect(() => {
    const currentPeers = peers;
    editor?.setPresence(currentPeers);
  });

  function annotateSelection(which) {
    const selection = getSourceSelection();
    if (selection) annotationDismissedFor = selection;
    review.onAnnotate?.(which, selection);
  }

  // The keyed pane can still be bound while its reactive props point at the next file.
  const token = Symbol();
  export function mountToken() { return token; }
  const mountedId = untrack(() => fileId);
  const mountedFileRef = untrack(() => editFile);
  export function mountedFile() { return mountedId; }
  function ownsPane() {
    if (!isActive(token) || mountedId !== fileId || activeFile() !== mountedId) return false;
    const source = target ? sourceString(target.state.doc) : null;
    return !editor || editor.getSource() === source;
  }

  export function selectSource(anchor, head = anchor, focus = true, flash = false) {
    if (!editor) { pendingSourceSelection = { anchor, head, focus, flash }; return true; }
    return editor.selectSource(anchor, head, focus, flash ? LANDING_FLASH_MS : 0);
  }

  export async function openSearch() {
    searchOpen = true;
    await tick();
    searchInput?.focus();
    searchInput?.select();
  }

  function closeSearch() {
    searchOpen = false;
    searchResult = null;
    editor?.find?.("");
    editor?.focus();
  }

  function discardRecovery() {
    editor?.discardDraft?.(recoveryDraft);
    onRecovery(fileId, null);
  }

  async function copyNativeSource() {
    const value = editor?.getSelectedSource();
    if (!value) { nativeCopyFailed = true; return; }
    nativeCopyFailed = false;
    try {
      if (typeof navigator?.clipboard?.writeText === "function") {
        await navigator.clipboard.writeText(value);
        return;
      }
    } catch { /* Try the browser's selection-based clipboard fallback. */ }
    const input = document.createElement("textarea");
    input.value = value;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.append(input);
    input.select();
    try { nativeCopyFailed = !document.execCommand("copy"); }
    catch { nativeCopyFailed = true; }
    input.remove();
  }

  function updateNativeCopyAvailability() {
    canCopyNativeSource = Boolean(editor?.view && !editor.view.state.selection.empty);
  }

  async function openCitationPicker() {
    citationTarget = {
      source: editor?.getSource(),
      selection: editor?.getSourceSelection(),
      revision: projectedRevision,
    };
    citationQuery = "";
    citationFailed = false;
    citationOpen = true;
    await tick();
    if (citationDialog && !citationDialog.open) citationDialog.showModal();
    citationInput?.focus();
  }

  function closeCitationPicker() {
    citationOpen = false;
    citationTarget = null;
    if (citationDialog?.open) citationDialog.close();
    editor?.focus();
  }

  function chooseCitation(key) {
    if (citationTarget && citationTarget.revision === projectedRevision && editor?.insertCitation?.(key, citationTarget)) {
      citationFailed = false;
      closeCitationPicker();
    } else citationFailed = true;
  }

  function search(direction = 1, restart = false) {
    const found = editor?.find?.(searchQuery, direction, restart);
    searchResult = searchQuery ? found ?? { current: 0, total: 0 } : null;
  }

  $effect(() => { const enabled = keys === "vim"; editor?.setVim?.(enabled); });
  $effect(() => {
    const data = review ? { ...review, comments: review.comments, authors: review.authors, changes: review.changes, gaps: review.gaps } : {};
    editor?.setReview?.(data);
  });
  function currentQuartoResults() {
    const main = (sourcePath ?? project?.()?.main) || "main.qmd";
    return typeof quartoResults === "function" ? quartoResults(main) : quartoResults;
  }
  $effect(() => {
    void quartoResults;
    void resultsRevision;
    editor?.setQuartoResults?.(currentQuartoResults(), resultsRevision);
  });

  export function formatSelection(id) {
    const command = ({ bullets: "bullet", numbers: "ordered", inlineMath: "math" })[id] ?? id;
    return runCommand(command);
  }

  export function syncDocument(document, changes = null, revision = getSelectionRevision()) {
    const next = sourceString(document);
    comparisonSource = next;
    if (applying || !editor || !target) return;
    projectedRevision = revision;
    if (next === editor.getSource()) return;
    applying = true;
    try { editor.setSource(next, changes); } finally { applying = false; }
  }

  const transactionGroups = createEditTransactionGroups();

  function fromVisual(plan) {
    if (applying || !ownsPane() || !target || target.state.readOnly || !plan) return false;
    const view = target;
    const live = getEditSnapshot();
    // The pane stays attached to the same text through a directory rename.
    // Resolve its path for the proposal while retaining the mounted binding.
    const intent = { ...plan, file: { ...mountedFileRef, path: live?.file.path }, baseRevision: projectedRevision };
    const changes = validateEditPlan(intent, live);
    if (!changes || sourceString(view.state.doc) !== live.source) return false;
    if (!changes.length) return { source: live.source, revision: live.revision };
    const [{ from, to, insert }] = changes;
    const useWriter = !plan.isolateUndo && changes.length === 1 && from === to && insert.length > 0 && !insert.includes("\n");
    let written;
    transactionGroups.run(view.state.field(undoManagerField, false), plan.isolateUndo, () => {
      applying = true;
      try {
        if (useWriter) written = submitVisualInsertion(intent);
        else view.dispatch({ changes: changes.map(({from, to, insert}) => ({from, to, insert})) });
      } finally { applying = false; }
    });
    const result = useWriter ? written : acknowledgeEditPlan(intent, getEditSnapshot());
    if (!result || sourceString(view.state.doc) !== result.source) return false;
    projectedRevision = result.revision;
    return { source: result.source, revision: result.revision };
  }

  onMount(() => {
    let disposed = false;
    async function start() {
      const { createAppEditor, prepareAppEditor } = await import("../lib/prosemirror-v2/host.js");
      if (disposed || !host || !target) return;
      // Org projects unparsed source as an opaque block if its parser is unavailable.
      if (format === "org") {
        await prepareAppEditor(format, sourceString(target.state.doc));
        if (disposed || !host || !target) return;
      }
      const currentSource = sourceString(target.state.doc);
      projectedRevision = getSelectionRevision();
      comparisonSource = currentSource;
      if (recoveryDraft?.kind && !recoveryDraft.stale && recoveryDraft.baseSource !== currentSource) {
        onRecovery(fileId, { ...recoveryDraft, stale: true, reason: "source-changed" });
      }
      const selection = target.state.selection.main;
      annotationDismissedFor = null;
      searchOpen = false;
      editor = createAppEditor(host, {
        source: currentSource, format, project, subscribeProject, vim: keys === "vim",
        quartoResults: currentQuartoResults(),
        review, recoveryDraft,
        initialSourceSelection: { anchor: selection.anchor, head: selection.head },
        labels, onChange: plan => {
          if (disposed) return false;
          const accepted = fromVisual(plan);
          if (!accepted) queueMicrotask(() => { if (!disposed && target) syncDocument(target.state.doc); });
          return accepted;
        },
        onSearch: () => { void openSearch(); },
        onMode: mode => { vimMode = mode; unsupportedKeys = ""; },
        onUnsupported: keys => { unsupportedKeys = keys; },
        onSelect: selection => {
          if (disposed || !ownsPane()) return;
          activeMarks = selection.activeMarks ?? [];
          mixedMarks = selection.mixedMarks ?? [];
          maxHeading = selection.maxHeading;
          blockStyle = selection.level ? "h" + selection.level : "paragraph";
          selectedText = selection.from < selection.to;
          if (annotationDismissedFor &&
              (selection.anchor !== annotationDismissedFor.anchor || selection.head !== annotationDismissedFor.head)) {
            annotationDismissedFor = null;
          }
          updateNativeCopyAvailability();
          onCaret();
          if (isFocused()) onPresence(getSourceSelection(), token);
        },
        onRejectedDraft: (source, reason) => {
          if (source == null && recoveryDraft?.kind) return;
          onRecovery(fileId, source == null ? null : typeof source === "object" ? source : {source, reason});
        },
        onUndo: () => undo(target), onRedo: () => {
          const accepted = redo(target);
          if (accepted) transactionGroups.isolateNext(target.state.field(undoManagerField, false));
          return accepted;
        },
      });
      editor.setPresence(peers);
      if (pendingSourceSelection) {
        const pending = pendingSourceSelection;
        pendingSourceSelection = null;
        selectSource(pending.anchor, pending.head, pending.focus, pending.flash);
      }
      updateNativeCopyAvailability();
    }
    void start();
    return () => {
      disposed = true;
      const selection = editor?.getSourceSelection();
      if (selection && target && mountedId === fileId && activeFile() === mountedId && sourceString(target.state.doc) === editor.getSource()) target.dispatch({ selection: EditorSelection.range(selection.anchor, selection.head) });
      if (isActive(token)) onPresence(null, token);
      editor?.destroy();
      editor = null;
      sourceDocument = null;
      sourceText = "";
    };
  });
</script>

<div class="pm-app-pane" spellcheck={spellcheck ? "true" : "false"}>
  <div class="pm-app-toolbar" role="toolbar" aria-label={m.pm_formatting()}>
    <label class="pm-heading-control">
      <select aria-label={m.pm_heading_level()} value={blockStyle} onchange={event => { if (editor?.command(event.currentTarget.value) === false) event.currentTarget.value = blockStyle; }}>
        <option value="paragraph">{m.pm_paragraph()}</option>
        <option value="h1">{m.pm_heading1()}</option><option value="h2">{m.pm_heading2()}</option>
        <option value="h3">{m.pm_heading3()}</option>{#if maxHeading >= 4}<option value="h4">{m.pm_heading4()}</option>{/if}
        {#if maxHeading >= 5}<option value="h5">{m.pm_heading5()}</option>{/if}{#if maxHeading >= 6}<option value="h6">{m.pm_heading6()}</option>{/if}
      </select>
    </label>
    {#each toolbar as [command, label, icon]}
      <button type="button" data-tip={label} aria-label={label} data-pmv2-style={commandMarks[command] ? "" : undefined} aria-pressed={commandMarks[command] ? mixedMarks.includes(commandMarks[command]) ? "mixed" : activeMarks.includes(commandMarks[command]) : undefined} onclick={() => editor?.command(command)}>
        {#if command === "bold"}<strong>{icon}</strong>
        {:else if command === "italic"}<em>{icon}</em>
        {:else}{icon}{/if}
      </button>
    {/each}
    <button type="button" data-pm-copy-native-source disabled={!canCopyNativeSource} data-tip={m.pm_copy_native_source()} aria-label={m.pm_copy_native_source()} onclick={copyNativeSource}>
      ⧉
    </button>
    <button type="button" data-pm-insert-citation data-tip={m.pm_insert_citation()} aria-label={m.pm_insert_citation()} onclick={() => void openCitationPicker()}>
      <Icon name="quote" size="18" />
    </button>
    {#if nativeCopyFailed}<span role="status">{m.pm_copy_native_failed()}</span>{/if}
  </div>
  <dialog bind:this={citationDialog} class="pm-citation-picker" aria-label={m.pm_insert_citation()} onclose={() => { citationOpen = false; }} oncancel={event => { event.preventDefault(); closeCitationPicker(); }}>
    <header>
      <strong>{m.pm_insert_citation()}</strong>
      <button type="button" aria-label={m.common_close()} data-tip={m.common_close()} onclick={closeCitationPicker}>×</button>
    </header>
    <input bind:this={citationInput} data-pm-citation-search type="search" aria-label={m.pm_search_citations()} placeholder={m.pm_search_citations()} bind:value={citationQuery} />
    {#if citationFailed}<p role="alert">{m.pm_citation_insert_failed()}</p>{/if}
    {#if citationMatches.length}
      <ul>
        {#each citationMatches as entry (entry.key)}
          <li><button type="button" data-pm-citation-entry={entry.key} onclick={() => chooseCitation(entry.key)}>
            <span>{entryLabel(entry)}</span><small>{entryDetail(entry)}</small>
          </button></li>
        {/each}
      </ul>
    {:else}
      <p>{m.pm_no_citations()}</p>
    {/if}
  </dialog>
  {#if review?.annotating && selectedText && !review.clean && !annotationDismissedFor}
    <div class="pm-app-annotation-tools" role="toolbar" aria-label={m.pm_annotation_tools()}>
      {#each VERBS as verb}
        <button type="button" data-tip={verb.title} aria-label={verb.label} onclick={() => annotateSelection(verb.id)}>{verb.label}</button>
      {/each}
    </div>
  {/if}
  {#if review?.tracked || review?.onToggleClean}
    <div class="pm-app-review-tools">
      {#if review?.tracked}<span data-pm-tracking-status>{m.reader_tracking_on()}</span>{/if}
      {#if review?.onToggleClean}
        <button type="button" data-pm-clean-view aria-pressed={Boolean(review.clean)} onclick={() => review.onToggleClean?.(!review.clean)}>{review.clean ? m.pm_show_review() : m.pm_clean_view()}</button>
      {/if}
    </div>
  {/if}
  {#if searchOpen}
    <div class="pm-app-search" role="search">
      <input bind:this={searchInput} data-pm-search type="search" value={searchQuery} aria-label={m.pm_search()} placeholder={m.pm_search_placeholder()}
        oninput={event => { const value = event.currentTarget.value; const restart = value !== searchQuery; searchQuery = value; search(1, restart); }}
        onkeydown={event => { if (event.key === "Enter") { event.preventDefault(); search(event.shiftKey ? -1 : 1); } else if (event.key === "Escape") { event.preventDefault(); closeSearch(); } }} />
      <span data-pm-search-status data-search-matches={searchResult?.total ? "true" : "false"} aria-live="polite">
        {#if searchResult?.total}{m.previewcontrols_find_count({current: searchResult.current, total: searchResult.total})}{:else if searchQuery}{m.pm_search_no_matches()}{/if}
      </span>
      <button type="button" data-pm-search-previous aria-label={m.previewcontrols_previous_match()} data-tip={m.previewcontrols_previous_match()} onclick={() => search(-1)}>↑</button>
      <button type="button" data-pm-search-next aria-label={m.previewcontrols_next_match()} data-tip={m.previewcontrols_next_match()} onclick={() => search(1)}>↓</button>
      <button type="button" aria-label={m.common_close_search()} data-tip={m.common_close_search()} onclick={closeSearch}>×</button>
    </div>
  {/if}
  {#if keys === "vim"}
    <div class="pm-app-vim-status" aria-live="polite">{m.pm_vim_mode({mode: vimMode === "normal" ? m.pm_vim_normal() : m.pm_vim_insert()})}{#if unsupportedKeys} · {m.pm_vim_unsupported({keys: unsupportedKeys})}{/if}</div>
  {/if}
  {#if recoveryDraft?.draft != null}
    <details class="pm-app-recovery" open role="alert">
      <summary>{recoveryDraft.stale ? m.pm_dialog_draft_stale() : m.pm_dialog_draft_recovered()}</summary>
      <label>{recoveryDraft.stale && ["object", "frame"].includes(recoveryDraft.kind) ? m.pm_saved_draft() : m.pm_source()}
        <textarea readonly aria-label={recoveryDraft.stale && ["object", "frame"].includes(recoveryDraft.kind) ? m.pm_saved_draft() : m.pm_source()} value={recoveryDraft.draft}></textarea>
      </label>
      {#if recoveryDraft.stale && ["object", "frame"].includes(recoveryDraft.kind) && typeof recoveryDraft.originalValue === "string"}
        <details class="pm-draft-comparison" ontoggle={revealComparison}>
          <summary>{m.pm_compare_versions()}</summary>
          <label>{m.pm_original_object()}<textarea readonly value={comparison.original}></textarea></label>
          <label>{m.pm_current_source()}<textarea bind:this={comparisonCurrent} readonly value={comparison.current}></textarea></label>
        </details>
      {/if}
      <div class="pm-app-recovery-actions">
        {#if recoveryDraft.engine === "v2" && recoveryDraft.kind === "object" && !recoveryDraft.stale}
          <button type="button" onclick={() => { if (editor?.resumeDraft(recoveryDraft)) onRecovery(fileId, null); }}>{m.pm_resume_draft()}</button>
        {/if}
        <button type="button" onclick={discardRecovery}>{m.pm_discard()}</button>
      </div>
    </details>
  {:else if recoveryDraft?.source != null}
    <details class="pm-app-recovery" open>
      <summary>{recoveryDraft.kind === "composition" ? m.pm_composition_conflict() : recoveryMessage}</summary>
      <textarea readonly aria-label={m.pm_source()} value={recoveryDraft.source}></textarea>
      <div class="pm-app-recovery-actions">
        {#if compositionCanOpenSource || (recoveryDraft.reason === "transaction-crosses-hidden-comment" && canEditInSource)}<button type="button" onclick={() => onEditInSource(recoveryDraft)}>{m.pm_edit_in_source()}</button>{/if}
        <button type="button" onclick={discardRecovery}>{m.pm_discard()}</button>
      </div>
    </details>
  {/if}
  <div class="pm-app-scroll"><article class="pm-app-page"><div bind:this={host} class="pm-paper" onfocusin={() => queueMicrotask(publishPresence)} onfocusout={() => queueMicrotask(publishPresence)}></div></article></div>
</div>

<style>
  .pm-app-pane { position:relative; display:flex; flex-direction:column; width:100%; height:100%; min-height:0; background:var(--color-subtle); }
  .pm-app-toolbar { position:sticky; top:0; z-index:2; display:flex; flex-wrap:wrap; align-items:center; gap:.1rem; min-height:2.75rem; padding:.35rem .4rem; border-bottom:1px solid var(--color-border); background:var(--color-raised); }
  .pm-app-toolbar button { width:1.9rem; height:2rem; padding:0; border:1px solid transparent; border-radius:.35rem; background:transparent; color:inherit; cursor:pointer; }
  .pm-app-toolbar select { width:7rem; height:2rem; padding:0 .25rem; border:1px solid var(--color-border); border-radius:.35rem; background:var(--color-raised); color:inherit; }
  .pm-app-toolbar button[data-pmv2-style][aria-pressed="true"] { border-color:var(--color-brand); background:color-mix(in srgb, var(--color-brand) 10%, transparent); }
  .pm-app-toolbar button[data-pmv2-style][aria-pressed="mixed"] { border-color:var(--color-brand); border-style:dashed; }
  .pm-app-toolbar button:disabled { cursor:default; opacity:.5; }
  .pm-app-toolbar button:hover { border-color:var(--color-border); background:var(--color-row-hover); }
  .pm-citation-picker { width:min(34rem,calc(100vw - 2rem)); max-height:min(75vh,42rem); padding:0; border:1px solid var(--color-border); border-radius:.65rem; background:var(--color-raised); color:var(--color-text); box-shadow:0 12px 40px color-mix(in srgb,var(--color-text) 20%,transparent); }
  .pm-citation-picker::backdrop { background:color-mix(in srgb,var(--color-text) 30%,transparent); }
  .pm-citation-picker header { display:flex; align-items:center; justify-content:space-between; padding:.7rem .9rem; border-bottom:1px solid var(--color-border); }
  .pm-citation-picker header button { min-width:2rem; min-height:2rem; border:0; border-radius:.3rem; background:transparent; color:inherit; cursor:pointer; }
  .pm-citation-picker input { box-sizing:border-box; width:calc(100% - 1.2rem); margin:.6rem; padding:.5rem; border:1px solid var(--color-border); border-radius:.35rem; background:var(--color-subtle); color:inherit; }
  .pm-citation-picker ul { max-height:55vh; margin:0; padding:0 .6rem .6rem; overflow:auto; list-style:none; }
  .pm-citation-picker li button { display:flex; flex-direction:column; width:100%; padding:.55rem .6rem; border:0; border-radius:.35rem; background:transparent; color:inherit; text-align:left; cursor:pointer; }
  .pm-citation-picker li button:hover,.pm-citation-picker li button:focus-visible { background:var(--color-row-hover); }
  .pm-citation-picker small { margin-top:.15rem; color:var(--color-muted); }
  .pm-citation-picker p { margin:.75rem; color:var(--color-muted); }
  .pm-app-search { position:absolute; z-index:4; top:3.25rem; right:.75rem; display:flex; align-items:center; gap:.35rem; max-width:calc(100% - 1.5rem); padding:.4rem; border:1px solid var(--color-border); border-radius:.5rem; background:var(--color-raised); box-shadow:0 3px 14px color-mix(in srgb,var(--color-text) 15%,transparent); }
  .pm-app-search input { width:min(18rem,40vw); min-width:7rem; padding:.4rem; border:1px solid var(--color-border); border-radius:.3rem; background:var(--color-raised); color:var(--color-text); }
  .pm-app-search span { min-width:4rem; font-size:.8rem; white-space:nowrap; }
  .pm-app-search button { min-width:1.8rem; height:1.8rem; border:0; border-radius:.3rem; background:transparent; color:inherit; cursor:pointer; }
  .pm-app-search button:hover { background:var(--color-row-hover); }
  .pm-app-annotation-tools { position:absolute; z-index:3; top:3.25rem; left:50%; display:flex; gap:.25rem; transform:translateX(-50%); padding:.25rem; border:1px solid var(--color-border); border-radius:.45rem; background:var(--color-raised); box-shadow:0 2px 10px color-mix(in srgb,var(--color-text) 14%,transparent); }
  .pm-app-annotation-tools button,.pm-app-review-tools button { min-height:1.8rem; padding:.25rem .55rem; border:1px solid transparent; border-radius:.3rem; background:transparent; color:inherit; cursor:pointer; }
  .pm-app-annotation-tools button:hover,.pm-app-review-tools button:hover { border-color:var(--color-border); background:var(--color-row-hover); }
  .pm-app-review-tools { position:absolute; right:.75rem; bottom:.5rem; z-index:2; display:flex; align-items:center; gap:.5rem; padding:.2rem .4rem; border-radius:.35rem; background:var(--color-raised); color:var(--color-muted); font-size:.75rem; }
  .pm-app-review-tools button { min-height:1.5rem; font-size:.75rem; }
  .pm-app-vim-status { position:absolute; left:.8rem; bottom:.5rem; z-index:2; padding:.25rem .45rem; border-radius:.3rem; background:var(--color-raised); color:var(--color-muted); font-size:.75rem; }
  .pm-app-recovery { padding:.35rem .8rem; border-bottom:1px solid var(--color-border); background:var(--color-raised); color:var(--color-text); }
  .pm-app-recovery summary { cursor:pointer; font-size:.9rem; }
  .pm-app-recovery textarea { display:block; width:100%; max-height:9rem; margin-top:.4rem; padding:.4rem; resize:vertical; overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere; font:.8rem/1.4 ui-monospace,monospace; }
  .pm-app-recovery-actions { display:flex; gap:.4rem; margin-top:.4rem; }
  .pm-app-recovery-actions button { min-height:1.8rem; padding:.25rem .55rem; border:1px solid var(--color-border); border-radius:.3rem; background:var(--color-raised); color:var(--color-text); cursor:pointer; }
  .pm-app-pane { min-width:0; }
  .pm-app-pane .pm-app-toolbar { flex:0 0 auto; }
  .pm-app-pane .pm-app-recovery { flex:0 1 auto; min-height:0; max-height:40%; min-width:0; box-sizing:border-box; overflow:auto; overflow-wrap:anywhere; }
  .pm-app-pane .pm-app-recovery textarea { box-sizing:border-box; min-width:0; max-width:100%; }
  .pm-app-pane .pm-app-recovery-actions { flex-wrap:wrap; }
  .pm-app-pane .pm-app-scroll { min-height:min(8rem, 30%); min-width:0; }
  .pm-app-scroll { min-height:0; flex:1; overflow:auto; container-type:inline-size; }
  .pm-app-page { box-sizing:border-box; width:min(100%, 54rem); min-height:100%; margin:0 auto; padding:2rem 40px; background:var(--color-raised); box-shadow:0 2px 16px color-mix(in srgb,var(--color-text) 7%,transparent); }
  :global(.pm-typst-list-item) { position:relative; }
  :global(.pm-typst-list-item)::before { position:absolute; inset-inline-start:-1.5em; width:1.2em; content:attr(data-list-marker); font-weight:400; }
  :global(.pm-typst-term) { font-weight:650; }
  @container (max-width:640px) { .pm-app-page { padding:1.5rem 20px 1.5rem 40px; } }
  @container (min-width:901px) {
    .pm-app-page { margin-block:1.25rem; }
    :global(main.reader.no-preview.no-comments:not(.adapted)) .pm-app-page {
      width:min(100%, 66rem);
      padding:1.5rem 40px;
      --lp-prose-font:1rem/1.45 var(--lp-serif);
      --lp-paragraph-gap:.75em;
      --lp-title-size:2rem;
      --lp-h1-size:1.5rem;
      --lp-h2-size:1.25rem;
      --lp-h1-before:.9em;
      --lp-h2-before:.75em;
    }
  }
</style>
