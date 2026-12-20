<script>
  import { Menu, Switch } from "@skeletonlabs/skeleton-svelte";
  import { onDestroy, untrack } from "svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import ExplorerMenu from "../ExplorerMenu.svelte";
  import Icon from "../Icon.svelte";
  import PanelTabs from "../PanelTabs.svelte";

  // The pending changes of the document, one row each:
  // `{id, file_id, path, author, who, run, at, position, line, before, after}`.
  // Accepting or rejecting a change is an edit to the shared document, so the
  // callbacks answer when the edit is made.
  let {
    changes = [], files = [], tracking = false, canTrack = true, canReview = true,
    selected = null,
    // The ids to show first, when the reader sent the reviewer here from an
    // agent task. A task can make changes under several runs, so the whole
    // set of ids is the filter, not one run.
    ids = [],
    ontracking, onaccept, onreject, onrejectmany, onreveal,
    identity = "",
    // A suggester may not accept any change, and may reject only the changes
    // whose `who` is their own key. Tracking is on and cannot be turned off.
    suggestOnly = false, ownKey = "",
  } = $props();

  let expanded = $state("");
  let checked = $state(new Set());
  let deciding = $state(new Set());
  let expandedText = $state(new Set());
  // The one filter the queue shows: "all", "task", or "author:", "file:" or
  // "run:" followed by the value it picks.
  let scope = $state("all");
  $effect(() => { scope = ids.length ? "task" : "all"; });
  const idSet = $derived(new Set(ids));
  let feedback = $state("");
  // A note that something worked fades after a few seconds; an error stays
  // until the next answer replaces it.
  let feedbackTimer;
  function note(text, fade = false) {
    clearTimeout(feedbackTimer);
    feedback = text;
    if (fade && text) feedbackTimer = setTimeout(() => { feedback = ""; }, 4000);
  }
  onDestroy(() => clearTimeout(feedbackTimer));
  // Every answerable row carries a checkbox, so several changes can be answered
  // at once without a mode to enter. On a desktop the boxes stay hidden until a
  // selection starts, so the queue reads as text. The bar of verbs takes the
  // place of the header's toolbar while any box is ticked.
  // A bulk verb held for one confirmation: the action, the rows it answers for,
  // and whether those are every pending change or only the ticked ones.
  let confirming = $state(null);

  const authorOf = (item) => item.author || m.changes_unknown_author();
  // Whether a row is the viewer's own change, by its stable key.
  const mine = (item) => Boolean(ownKey) && item.who === ownKey;
  // Whether this viewer may answer a row with this verb.
  const canAnswer = (item, action) => canReview && !(suggestOnly && (action === "accept" || !mine(item)));
  const answerable = (item) => canAnswer(item, "reject");
  const pathsById = $derived(new Map(files.map((file) => [file.id, file.path])));
  const pathOf = (item) => pathsById.get(item.file_id) || item.path || m.common_untitled();
  const authorLabel = (item) => (identity && item.author === identity ? m.changes_author_you({ author: item.author }) : authorOf(item));
  // A row names its own author as "You" so the reviewer sees at once whose
  // changes they are answering for.
  const whoLabel = (item) => (identity && item.author === identity ? m.common_you() : authorOf(item));
  const runLabel = (id) => m.changes_run({ id: String(id).slice(0, 8) });
  const kindOf = (item) => (item.before && item.after ? "Replacement" : item.after ? "Addition" : "Deletion");
  const kindName = (item) => ({ Replacement: m.changes_kind_replacement(), Addition: m.changes_kind_addition(), Deletion: m.changes_kind_deletion() })[kindOf(item)];
  const rejectKind = (item) => ({ Replacement: m.changes_reject_replacement(), Addition: m.changes_reject_addition(), Deletion: m.changes_reject_deletion() })[kindOf(item)];
  const acceptKind = (item) => ({ Replacement: m.changes_accept_replacement(), Addition: m.changes_accept_addition(), Deletion: m.changes_accept_deletion() })[kindOf(item)];
  const selectKind = (item) => ({ Replacement: m.changes_select_replacement({ who: whoLabel(item) }), Addition: m.changes_select_addition({ who: whoLabel(item) }), Deletion: m.changes_select_deletion({ who: whoLabel(item) }) })[kindOf(item)];
  // A row with no offset sorts last within its file.
  const positionOf = (item) => (Number.isFinite(item.position) ? item.position : Number.MAX_SAFE_INTEGER);
  // A change this long shows its first six lines until the reviewer asks for
  // the rest, so one large paste cannot push the queue out of view.
  const isLong = (item) => [item.before, item.after].some((text) => (text || "").length > 280 || (text || "").split("\n").length > 6);
  // A short replacement reads on one line, with an arrow between its two sides:
  // neither side has a line break and each is at most forty characters.
  const isInline = (item) => Boolean(item.before && item.after) && [item.before, item.after].every((text) => !text.includes("\n") && text.length <= 40);
  // A scope string split into its kind and the value after the first colon.
  const scopeOf = (value) => { const [key, ...rest] = String(value).split(":"); return { key, answer: rest.join(":") }; };

  // session.list() is the stable file order. File identity wins over path so
  // renames do not reshuffle an existing review queue.
  const fileOrder = $derived.by(() => {
    const order = new Map();
    files.forEach((file, index) => {
      for (const key of [file?.id, file?.path]) if (key !== "" && key !== undefined && !order.has(String(key))) order.set(String(key), index);
    });
    return order;
  });
  const orderOf = (item) => fileOrder.get(String(item.file_id || pathOf(item))) ?? Number.MAX_SAFE_INTEGER;
  const orderedRows = $derived([...changes].sort((a, b) => orderOf(a) - orderOf(b) || pathOf(a).localeCompare(pathOf(b)) || positionOf(a) - positionOf(b) || (a.at || 0) - (b.at || 0) || a.id.localeCompare(b.id)));
  // Whether a row falls inside the scope the reviewer chose.
  function inScope(item) {
    if (scope === "all") return true;
    if (scope === "task") return idSet.has(item.id);
    const { key, answer } = scopeOf(scope);
    if (key === "author") return authorOf(item) === answer;
    if (key === "file") return pathOf(item) === answer;
    return key === "run" && item.run === answer;
  }
  const filteredRows = $derived(orderedRows.filter(inScope));
  const selectedRows = $derived(filteredRows.filter((item) => checked.has(item.id)));
  const active = $derived(filteredRows.some((item) => item.id === expanded) ? expanded : filteredRows.some((item) => item.id === selected) ? selected : filteredRows[0]?.id || "");
  const derivedAuthors = $derived([...new Set(changes.map(authorOf))]);
  const derivedFiles = $derived(files.length ? files.map((file) => file.path || file.id).filter(Boolean) : [...new Set(changes.map(pathOf))]);
  const derivedRuns = $derived([...new Set(changes.map((item) => item.run).filter(Boolean))]);
  const rowFor = (id) => filteredRows.find((item) => item.id === id);
  /// Whether a decision is in flight; the bulk verbs are disabled while one
  /// is, so a second click cannot answer for rows already being answered for.
  const busy = $derived(deciding.size > 0);
  // Whether any change is ticked; the desktop shows the boxes only then.
  const selecting = $derived(checked.size > 0);
  // Every pending change ticked in the all scope: the verbs then read "Accept
  // all" and "Reject all", and answering them asks first.
  const allChosen = $derived(scope === "all" && changes.length > 0 && selectedRows.length === changes.length);
  // The scopes the menu offers: all changes, this task when there are ids,
  // then one entry per author, file and run, each under its group's heading.
  const scopes = $derived.by(() => {
    const list = [{ value: "all", label: m.changes_all_changes(), group: "" }];
    if (ids.length) list.push({ value: "task", label: m.changes_this_task(), group: "" });
    if (derivedAuthors.length > 1) for (const author of derivedAuthors) list.push({ value: `author:${author}`, label: authorLabel({ author }), group: "Author" });
    if (derivedFiles.length > 1) for (const file of derivedFiles) list.push({ value: `file:${file}`, label: file, group: "File" });
    for (const id of derivedRuns) list.push({ value: `run:${id}`, label: runLabel(id), group: "Run" });
    return list;
  });
  // The name of a scope whose option is gone, because its last change was
  // answered, is rebuilt from the scope string itself.
  const labelOf = (value) => {
    const { key, answer } = scopeOf(value);
    if (key === "author") return authorLabel({ author: answer });
    if (key === "file") return answer;
    if (key === "run") return runLabel(answer);
    return value === "task" ? m.changes_this_task() : m.changes_all_changes();
  };
  const scopeName = $derived(scopes.find((option) => option.value === scope)?.label ?? labelOf(scope));
  // How an empty queue names the scope it is empty for.
  const emptyTitle = $derived({
    task: m.changes_empty_task(),
    author: m.changes_empty_author({ name: scopeName }),
    file: m.changes_empty_file({ name: scopeName }),
    run: m.changes_empty_run(),
  }[scopeOf(scope).key] ?? m.changes_empty_none());
  const groupLabels = { Author: m.changes_group_author(), File: m.common_file(), Run: m.changes_group_run() };
  /// The place a change sits, when the reviewer cannot tell it from the diff:
  /// the filename once several files are under review, and the line once the
  /// change has one.
  const locationOf = (item) => {
    const line = Number.isFinite(item.line) ? item.line : null;
    if (derivedFiles.length > 1) return line === null ? pathOf(item) : `${pathOf(item)}:${line}`;
    return line === null ? "" : `Line ${line}`;
  };

  $effect(() => {
    const valid = new Set(filteredRows.map((item) => item.id));
    const next = new Set([...checked].filter((id) => valid.has(id)));
    if (next.size !== checked.size) checked = next;
  });
  $effect(() => { if (expanded && !filteredRows.some((item) => item.id === expanded)) expanded = ""; });
  // A change picked elsewhere, by a click on its mark in the source, becomes
  // the active row and is brought into view. A filter that hides it is widened
  // to every change first. This only sets the row: it does not reveal the
  // change in the source again, since the click already placed the caret.
  $effect(() => {
    const id = selected;
    if (!id) return;
    untrack(() => {
      if (!filteredRows.some((item) => item.id === id)) {
        if (!changes.some((item) => item.id === id)) return;
        scope = "all";
      }
      expanded = id;
      requestAnimationFrame(() => document.getElementById(`change-${id}`)?.scrollIntoView({ block: "nearest" }));
    });
  });
  $effect(() => { if (!canReview && checked.size) clearChecked(); });

  function clearChecked() { checked = new Set(); }
  function focusRow(id) { requestAnimationFrame(() => document.getElementById(`change-${id}`)?.focus({ preventScroll: true })); }
  function activate(item, { focus = false } = {}) {
    if (!item) return;
    expanded = item.id;
    onreveal?.(item);
    if (focus) focusRow(item.id);
  }
  function reveal(item) { activate(item, { focus: true }); }
  // A Shift-, Ctrl- or Cmd-click ticks a row instead of opening it, so a
  // selection can start from the queue itself.
  function openRow(event, item) {
    if ((event.shiftKey || event.ctrlKey || event.metaKey) && canReview && answerable(item)) { toggleChecked(item); return; }
    reveal(item);
  }
  function toggleChecked(item) { const next = new Set(checked); next.has(item.id) ? next.delete(item.id) : next.add(item.id); checked = next; }
  function toggleText(item) { const next = new Set(expandedText); next.has(item.id) ? next.delete(item.id) : next.add(item.id); expandedText = next; }
  function decisionPromise(item, action) {
    const callback = action === "accept" ? onaccept : onreject;
    if (!callback) return Promise.reject(new Error(m.changes_unavailable()));
    return callback(item);
  }
  function addBusy(id) { deciding = new Set([...deciding, id]); }
  function removeBusy(id) { deciding = new Set([...deciding].filter((current) => current !== id)); }
  function nextAfter(ids, oldIndex) { return [...ids.slice(oldIndex + 1), ...ids.slice(0, oldIndex).reverse()].map(rowFor).find(Boolean); }

  async function decide(item, action) {
    if (!canAnswer(item, action) || deciding.has(item.id)) return;
    addBusy(item.id); note("");
    const ids = filteredRows.map((row) => row.id); const oldIndex = ids.indexOf(item.id);
    try {
      await decisionPromise(item, action);
      // The row is gone once the document has changed; the next one is read
      // from the order the queue had before.
      const next = nextAfter(ids, oldIndex);
      if (next) activate(next, { focus: true }); else {
        expanded = "";
        requestAnimationFrame(() => {
          const panel = document.querySelector(".changes-panel");
          if (panel instanceof HTMLElement) panel.focus();
        });
      }
    } catch (error) { note(error?.message || (action === "accept" ? m.changes_could_not_accept() : m.changes_could_not_reject())); focusRow(item.id); }
    finally { removeBusy(item.id); }
  }

  /// Answering several changes at once: the rows it is handed, which are the
  /// ticked ones or the whole queue when every change is ticked.
  async function bulk(action, rows = selectedRows) {
    if (!canReview) return;
    // Take the rows before sending anything: the ticks are cleared and the
    // queue re-sorts as answers arrive, so this is a list and not a filter
    // that keeps being asked.
    const captured = [...rows].filter((item) => canAnswer(item, action)); if (!captured.length) return;
    captured.forEach((item) => addBusy(item.id)); clearChecked(); confirming = null;
    try {
      // A bulk reject goes through one call, because rejecting a change that
      // swallowed others can split its owner and the order matters.
      if (action === "reject" && onrejectmany) {
        const count = Number(await onrejectmany(captured)) || 0;
        note(m.changes_rejected_count({ count }), true);
        return;
      }
      const settled = await Promise.allSettled(captured.map((item) => decisionPromise(item, action)));
      const succeeded = settled.filter((entry) => entry.status === "fulfilled").length;
      const failed = settled.length - succeeded;
      note(failed
        ? (action === "accept" ? m.changes_accepted_some({ succeeded, failed }) : m.changes_rejected_some({ succeeded, failed }))
        : (action === "accept" ? m.changes_accepted_count({ count: succeeded }) : m.changes_rejected_count({ count: succeeded })), !failed);
    } catch (error) { note(error?.message || (action === "accept" ? m.changes_could_not_accept_selected() : m.changes_could_not_reject_selected())); }
    finally { captured.forEach((item) => removeBusy(item.id)); }
  }
  // A bulk verb waits for a confirmation, and the confirm button takes focus
  // once the bar is drawn, so Enter answers it and Escape walks away.
  function askBulk(action, rows, scope) {
    confirming = { action, rows: [...rows], scope };
    requestAnimationFrame(() => {
      const button = document.querySelector(".confirm-bar .confirm");
      if (button instanceof HTMLElement) button.focus();
    });
  }
  const confirmText = ({ action, rows, scope }) => {
    const count = rows.length;
    if (scope === "all") return action === "accept" ? m.changes_confirm_accept_all({ count }) : m.changes_confirm_reject_all({ count });
    return action === "accept" ? m.changes_confirm_accept_selected({ count }) : m.changes_confirm_reject_selected({ count });
  };
  const confirmLabel = ({ action, rows }) => (action === "accept" ? m.changes_accept_count({ count: rows.length }) : m.changes_reject_count({ count: rows.length }));
  // Every ticked change in the all scope is the whole project and asks first,
  // as does any other set of several; one ticked row answers directly.
  function answerSelected(action) {
    if (allChosen) askBulk(action, selectedRows, "all");
    else if (selectedRows.length > 1) askBulk(action, selectedRows, "selected");
    else bulk(action, selectedRows);
  }
  function chooseScope(value) { scope = value; }
  function move(offset) { const index = filteredRows.findIndex((item) => item.id === active); const item = filteredRows[index + offset] || filteredRows[index]; if (item) activate(item, { focus: true }); }
  function keydown(event) {
    if (event.defaultPrevented || event.isComposing || event.target.closest("input,select,textarea,[contenteditable=true],details,[data-scope='menu']")) return;
    const item = rowFor(active); const key = event.key.toLowerCase();
    // The bar closes first; a second Escape clears the ticks it came from.
    if (event.key === "Escape" && confirming) { event.preventDefault(); confirming = null; return; }
    if (event.key === "Escape" && checked.size) { event.preventDefault(); clearChecked(); return; }
    if (event.key === "ArrowDown" || key === "j") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowUp" || key === "k") { event.preventDefault(); move(-1); }
    else if (item && key === "a" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); void decide(item, "accept"); }
    else if (item && key === "r" && !event.metaKey && !event.ctrlKey) { event.preventDefault(); void decide(item, "reject"); }
    // X ticks the active row, as its box does, with no modifier held.
    else if (item && key === "x" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && canReview && answerable(item)) { event.preventDefault(); toggleChecked(item); }
  }
</script>

{#snippet rowMain(item, isActive)}
  <button id={`change-${item.id}`} type="button" class="row-main" aria-current={isActive ? "true" : undefined} onclick={(event) => openRow(event, item)}>
    <span class="row-meta"><span class="row-kind sr-only">{kindName(item)}</span>{#if locationOf(item)}<span class="row-location">{locationOf(item)}</span>{/if}<span class="row-author">{whoLabel(item)}</span>{#if item.run}<span class="row-run">{runLabel(item.run)}</span>{/if}</span>
    <span class="row-diff" class:inline={isInline(item)} class:clamped={isLong(item) && !expandedText.has(item.id)}>{#if isInline(item)}<span class="deletion"><del class="change-text">{item.before}</del></span><span class="diff-arrow" aria-hidden="true">→</span><span class="insertion"><ins class="change-text">{item.after}</ins></span>{:else}{#if item.before}<span class="deletion"><span class="sign" aria-hidden="true">−</span><del class="change-text">{item.before}</del></span>{/if}{#if item.after}<span class="insertion"><span class="sign" aria-hidden="true">+</span><ins class="change-text">{item.after}</ins></span>{/if}{/if}</span>
  </button>
{/snippet}

{#snippet trackingSwitch()}
  <!-- A real switch rather than a checkbox with a switch painted over it:
       the state is the control's own, so the name no longer has to carry
       "On" or "Off" for a screen reader to read it out. -->
  <Switch class="tracking-toggle" checked={tracking} disabled={!canTrack || suggestOnly}
    title={suggestOnly ? m.changes_suggest_locked() : canTrack ? m.changes_track_title() : m.changes_editing_unavailable()}
    onCheckedChange={({ checked }) => ontracking?.(checked)}>
    <Switch.Label>{m.changes_track()}</Switch.Label>
    <Switch.Control class="switch"><Switch.Thumb class="switch-thumb" /></Switch.Control>
    <Switch.HiddenInput />
  </Switch>
{/snippet}

<!-- A focusable review context keeps shortcuts out of source and discussion fields. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="panel panel-tabbed changes-panel" class:selecting role="application" tabindex="0" onkeydown={keydown} aria-label={m.changes_review_label()} aria-keyshortcuts="ArrowDown ArrowUp J K A R X">
  <PanelTabs id="changes" title={m.common_changes()}>
    {#snippet actions()}{#if canReview}{@render trackingSwitch()}{/if}{/snippet}
    <!-- The header is one bar: the scope menu with the count, or the selection
         or confirmation bar while either is open. The tracking switch sits in
         the tab row above it, so nothing else stands over the queue and the
         first reviewable change is near the top. -->
    <header class="changes-header">
      {#if confirming}<div class="confirm-bar" role="alertdialog" aria-labelledby="changes-confirm-text">
        <p class="confirm-text" id="changes-confirm-text">{confirmText(confirming)}</p>
        <div class="bar-buttons">
          <button type="button" class="bar-action cancel" onclick={() => confirming = null}>{m.common_cancel()}</button>
          <button type="button" class="bar-action confirm {confirming.action}" disabled={busy} onclick={() => bulk(confirming.action, confirming.rows)}>{confirmLabel(confirming)}</button>
        </div>
      </div>
      {:else if checked.size}<div class="select-bar" role="toolbar" aria-label={m.changes_selected_label()}>
        <div class="bar-row">
          <span class="select-count" aria-live="polite">{m.changes_selected_count({ count: checked.size })}</span>
          <div class="bar-end">
            <button type="button" class="text-action select-all" disabled={filteredRows.filter(answerable).every((item) => checked.has(item.id))} onclick={() => checked = new Set(filteredRows.filter(answerable).map((item) => item.id))}>{m.common_select_all()}</button>
            <button type="button" class="text-action cancel" onclick={clearChecked}>{m.changes_clear_selection()}</button>
          </div>
        </div>
        <div class="bar-buttons">
          <button type="button" class="bar-action reject" disabled={!selectedRows.length || busy} onclick={() => answerSelected("reject")}>{allChosen ? m.changes_reject_all() : m.common_reject()}</button>
          {#if !suggestOnly}<button type="button" class="bar-action accept" disabled={!selectedRows.length || busy} onclick={() => answerSelected("accept")}>{allChosen ? m.changes_accept_all() : m.changes_accept()}</button>{/if}
        </div>
      </div>
      {:else if changes.length}<div class="changes-toolbar">
        {#if scopes.length > 1}<Menu onSelect={(chosen) => chooseScope(chosen.value)}>
          <Menu.Trigger>
            {#snippet element(attributes)}
              <button {...attributes} type="button" class="scope-trigger" aria-label={m.changes_which_show({ name: scopeName })}><span class="scope-label">{scopeName}</span><Icon name="chevron-down" size="12px" /></button>
            {/snippet}
          </Menu.Trigger>
          <ExplorerMenu>
            {#each scopes.filter((option) => !option.group) as option (option.value)}
              <Menu.Item value={option.value} class="menuitem"><span class="menuitem-check">{scope === option.value ? "✓" : ""}</span>{option.label}</Menu.Item>
            {/each}
            {#each ["Author", "File", "Run"] as group}
              {#if scopes.some((option) => option.group === group)}
                <hr class="hr my-1" />
                <div class="changes-menu-label">{groupLabels[group]}</div>
                {#each scopes.filter((option) => option.group === group) as option (option.value)}
                  <Menu.Item value={option.value} class="menuitem"><span class="menuitem-check">{scope === option.value ? "✓" : ""}</span>{option.label}</Menu.Item>
                {/each}
              {/if}
            {/each}
          </ExplorerMenu>
        </Menu>{:else}<span class="scope-label scope-static">{m.changes_all_changes()}</span>{/if}
        <div class="toolbar-end">
          <span class="changes-count">{m.changes_pending_count({ count: filteredRows.length })}</span>
          {#if canReview && filteredRows.length}<button type="button" class="text-action select-start" onclick={() => checked = new Set(filteredRows.filter(answerable).map((item) => item.id))}>{m.common_select_all()}</button>{/if}
        </div>
      </div>{/if}
      <span class="changes-live sr-only" aria-live="polite">{m.changes_pending_count({ count: filteredRows.length })}</span>
    </header>
    {#if feedback}<p class="panel-status" role="status" aria-live="polite">{feedback}</p>{/if}
    {#if !filteredRows.length}<div class="changes-empty" role="status">
      {#if changes.length}
        <p class="changes-empty-title">{emptyTitle}</p>
        <p class="changes-empty-note">{m.changes_empty_note_count({ count: changes.length })}</p>
      {:else}
        <p class="changes-empty-title">{m.changes_empty_none()}</p>
        <p class="changes-empty-note">{m.changes_empty_hint()}</p>
      {/if}
    </div>{/if}
    <div class="changes-list" role="list" aria-label={m.changes_queue_label()}>
      {#each filteredRows as item (item.id)}
        {@const isActive = active === item.id}
        <article class="change-row" class:lp-selected={checked.has(item.id)} class:is-active={isActive} aria-current={isActive ? "true" : undefined} role="listitem">
          {#if canReview && answerable(item)}<div class="row-head"><label class="row-pick-hit"><input type="checkbox" class="row-pick" checked={checked.has(item.id)} aria-label={selectKind(item)} onclick={(event) => event.stopPropagation()} onchange={() => toggleChecked(item)} /></label>{@render rowMain(item, isActive)}</div>{:else}{@render rowMain(item, isActive)}{/if}
          {#if isLong(item)}<button type="button" class="row-more" aria-expanded={expandedText.has(item.id)} onclick={() => toggleText(item)}>{expandedText.has(item.id) ? m.changes_show_less() : m.changes_show_more()}</button>{/if}
          <!-- Every change offers its answer as an icon on the row's top line, so a
               reviewer can act on any row even while other rows are ticked. -->
          {#if canReview && answerable(item)}<div class="row-actions">
            <button type="button" class="row-action reject" aria-label={rejectKind(item)} aria-busy={deciding.has(item.id) ? "true" : undefined} data-tip={m.changes_reject_change()} disabled={deciding.has(item.id)} onclick={() => void decide(item, "reject")}><Icon name="x" size="14px" /></button>
            {#if !suggestOnly}<button type="button" class="row-action accept" aria-label={acceptKind(item)} aria-busy={deciding.has(item.id) ? "true" : undefined} data-tip={m.changes_accept_change()} disabled={deciding.has(item.id)} onclick={() => void decide(item, "accept")}><Icon name="check" size="14px" /></button>{/if}
          </div>{/if}
        </article>
      {/each}
    </div>
    <!-- The shortcuts, said once and quietly, rather than a panel of
         documentation standing where changes could be. -->
    {#if filteredRows.length}<footer class="changes-hint">{m.changes_hint()}</footer>{/if}
  </PanelTabs>
</div>

<style>
  .changes-panel { display: flex; flex-direction: column; height: 100%; min-height: 0; outline: none; container-type: inline-size; }
  /* The header is one bar. Like the queue, it bleeds to the panel's edges so
     its divider runs full width, and takes the gutter back as padding, so the
     bars share the left edge with the rows. */
  .changes-header { flex: 0 0 auto; display: flex; flex-direction: column; gap: .25rem; margin-inline: calc(var(--panel-padding) * -1); padding: 0 var(--panel-padding) .4rem; border-bottom: 1px solid var(--color-divider); }
  /* The tracking switch sits in the tab row, beside the tab. The track and
     thumb are `.switch` in librepaper.css, worn here and in the settings dialog
     alike; the word is small and muted so the row stays one line. */
  .changes-panel :global(.tracking-toggle) { display: inline-flex; align-items: center; gap: .4rem; min-height: 2rem; color: var(--panel-muted); font-size: var(--panel-meta-size); white-space: nowrap; cursor: pointer; }
  .changes-toolbar, .bar-row { display: flex; align-items: center; justify-content: space-between; gap: .5rem; min-width: 0; min-height: 2rem; }
  /* The scope menu's trigger reads as text with a chevron. It takes the same
     hover as a row, and has no border, so it is no taller than the text actions.
     Its words, not its hover box, share the left edge with the rows. */
  .scope-trigger { display: inline-flex; align-items: center; gap: .25rem; flex: 0 1 auto; min-width: 0; min-height: 2rem; padding: 0 .35rem; margin-inline-start: -.35rem; border: 0; border-radius: var(--radius-base); background: none; color: inherit; font-size: var(--panel-font-size); font-weight: 400; cursor: pointer; }
  .scope-trigger:hover, .scope-trigger[data-state="open"] { background: var(--color-row-hover); }
  .scope-trigger :global(svg) { flex: none; color: var(--panel-muted); }
  .scope-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .scope-static { font-size: var(--panel-font-size); }
  .toolbar-end, .bar-end { display: inline-flex; align-items: center; gap: .75rem; flex: none; white-space: nowrap; }
  .changes-count { color: var(--panel-muted); font-size: var(--panel-meta-size); }
  /* In a column this narrow the scope name and Select all keep the room and the
     count gives it up; the live region still reads it out. */
  @container (max-width: 16.5rem) { .changes-count { display: none; } }
  .select-count { font-size: var(--panel-font-size); font-weight: 500; }
  /* Text actions read as links; the bars' own buttons are the bordered ones. */
  .text-action { display: inline-flex; align-items: center; min-height: 2rem; padding: 0; border: 0; background: none; color: var(--color-link, var(--color-brand)); font-size: var(--panel-meta-size); font-weight: 500; cursor: pointer; }
  .text-action:hover:not(:disabled) { text-decoration: underline; }
  .text-action:disabled { color: var(--panel-muted); cursor: default; }
  .select-bar, .confirm-bar { display: flex; flex-direction: column; gap: .5rem; }
  .confirm-text { margin: 0; min-height: 2rem; display: flex; align-items: center; font-size: var(--panel-font-size); line-height: var(--panel-line-height); }
  .bar-buttons { display: grid; grid-template-columns: 1fr 1fr; gap: .5rem; }
  .bar-action, .row-action { display: inline-flex; align-items: center; justify-content: center; gap: .25rem; min-height: 2rem; padding: 0 .75rem; border: 1px solid var(--color-divider); border-radius: var(--radius-base); background: none; color: inherit; font-size: var(--panel-meta-size); font-weight: 500; cursor: pointer; white-space: nowrap; }
  /* A row's answers are icon-only squares. */
  .row-action { width: 1.75rem; min-height: 1.75rem; padding: 0; }
  .bar-action:hover:not(:disabled), .row-action:hover:not(:disabled) { background: var(--color-row-hover); }
  .bar-action:disabled, .row-action:disabled { opacity: .45; cursor: default; }
  .bar-action.accept, .row-action.accept { color: var(--color-success-text); }
  .row-action.reject { color: var(--color-error-text); }
  :is(.scope-trigger, .text-action, .bar-action, .row-action, .row-more):focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
  /* Touch needs room for a thumb; a mouse does not. */
  @media (pointer: coarse) { .scope-trigger, .text-action, .bar-action, .row-action { min-height: 2.25rem; } .row-action { width: 2.25rem; } }
  .changes-menu-label { padding: .35rem .65rem .2rem; color: var(--panel-muted); font-size: var(--panel-meta-size); font-weight: 600; text-transform: uppercase; letter-spacing: .06em; }
  .panel-status { margin: 0; padding: .5rem 0 0; color: var(--panel-muted); font-size: var(--panel-meta-size); }
  /* The queue is the pane's scroller. It bleeds to the panel's edges so the
     scrollbar and the row hairlines run full width; each row keeps its own
     gutter. */
  .changes-list { flex: 1 1 0; min-height: 0; margin-inline: calc(var(--panel-padding) * -1); overflow-y: auto; overscroll-behavior: contain; }
  /* A row is the change and one muted line saying where it is, whose it is and
     which run made it. No card, no border but the hairline between one change
     and the next. */
  .change-row { position: relative; content-visibility: auto; contain-intrinsic-size: 0 3.4rem; padding: .75rem var(--panel-padding); border-bottom: 1px solid var(--color-divider); }
  .change-row:hover { background: var(--color-row-hover); }
  /* The active row is marked by a bar at its left edge, so a ticked row can keep
     the grey fill of a selection without reading as the active one. */
  .change-row.is-active { box-shadow: inset 3px 0 0 var(--color-brand); }
  .row-head { display: flex; align-items: flex-start; gap: .5rem; }
  .row-pick { flex: none; margin-top: .2rem; width: 1rem; height: 1rem; }
  .row-pick-hit { display: contents; }
  /* On a desktop the boxes wait for a selection to start, so the queue reads as
     text; phones keep them. */
  @media (min-width: 768px) { .changes-panel:not(.selecting) .row-pick-hit { display: none; } }
  .row-main { display: block; flex: 1; min-width: 0; width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .row-main:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; border-radius: .2rem; }
  /* The meta line is one line as tall as the answers beside it, so they never
     reach down over the diff, and its right end is kept clear of them. */
  .row-meta { display: block; min-width: 0; min-height: 1.75rem; line-height: 1.75rem; padding-right: 4rem; overflow: hidden; color: var(--panel-muted); font-size: var(--panel-meta-size); text-overflow: ellipsis; white-space: nowrap; }
  /* Touch answers are bigger, so the line grows to match and keeps room for both. */
  @media (pointer: coarse) { .row-meta { min-height: 2.25rem; line-height: 2.25rem; padding-right: 5.25rem; } }
  .row-run::before, .row-location + .row-author::before { content: "\00b7"; margin-inline: .3rem; }
  /* The diff quotes the source, so it wears the source's monospace at the
     panel's own size rather than a hand-set one. */
  .row-diff { display: block; max-width: 72ch; margin-top: .35rem; font-family: var(--font-editor); font-size: var(--panel-font-size); line-height: var(--panel-line-height); white-space: pre-wrap; overflow-wrap: anywhere; }
  .insertion, .deletion { display: block; padding: .1rem .35rem; border-radius: .2rem; }
  .deletion + .insertion { margin-top: .15rem; }
  .insertion { color: var(--color-success-text); background: color-mix(in srgb, var(--color-success-solid) 8%, transparent); }
  .deletion { color: var(--color-error-text); background: color-mix(in srgb, var(--color-error-solid) 7%, transparent); }
  del.change-text { text-decoration: line-through; text-decoration-color: color-mix(in srgb, currentColor 55%, transparent); }
  ins.change-text { text-decoration: none; }
  .sign { margin-right: .35rem; font-weight: 600; user-select: none; }
  /* A short replacement sits on one line, the arrow standing between its sides. */
  .row-diff.inline .insertion, .row-diff.inline .deletion { display: inline; padding: 0 .2rem; }
  .diff-arrow { margin-inline: .35rem; color: var(--panel-muted); user-select: none; }
  .row-diff.clamped .insertion, .row-diff.clamped .deletion { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 6; line-clamp: 6; overflow: hidden; }
  .row-more { margin-top: .2rem; padding: .1rem 0; border: 0; background: none; color: var(--color-link, var(--color-brand)); font-size: var(--panel-meta-size); cursor: pointer; }
  /* The answers sit at the row's top right, on the meta line. They are hidden
     until the row is in use, and fade in on hover, focus, the active row or a
     decision in flight. Opacity, not display, keeps them in the tab order. */
  .row-actions { position: absolute; top: .75rem; right: var(--panel-padding); z-index: 1; display: flex; gap: .25rem; opacity: 0; }
  .change-row:hover .row-actions, .change-row:focus-within .row-actions, .change-row[aria-current="true"] .row-actions, .row-actions:has([aria-busy="true"]) { opacity: 1; }
  @media (hover: none) { .row-actions { opacity: 1; } }
  .changes-empty { padding: 2rem 0; text-align: center; text-wrap: balance; }
  .changes-empty-title { margin: 0; font-weight: 500; font-size: var(--panel-font-size); }
  .changes-empty-note { margin: .2rem 0 0; color: var(--panel-muted); font-size: var(--panel-meta-size); }
  .changes-hint { flex: 0 0 auto; margin: 0 calc(var(--panel-padding) * -1) calc(var(--panel-padding) * -1); padding: .5rem var(--panel-padding); border-top: 1px solid var(--color-divider); color: var(--panel-muted); font-size: var(--panel-meta-size); text-align: center; }
  /* Phones: every control in a change is a finger's height, and an insertion
     is underlined as well as signed and tinted, so it does not rely on colour. */
  @media (max-width: 767px) {
    .row-pick-hit { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 2.75rem; min-height: 2.75rem; margin-inline-start: -.75rem; }
    .row-pick { margin-top: 0; }
    .changes-panel :global(.tracking-toggle),
    .scope-trigger,
    .text-action,
    .bar-action,
    .row-action,
    .row-more { min-height: 2.75rem; }
    .row-more { display: flex; align-items: center; }
    /* Two finger-sized answers take the meta line's right end. */
    .row-meta { min-height: 2.75rem; line-height: 2.75rem; padding-right: 6rem; }
    .row-action { width: 2.75rem; }
    .row-actions { opacity: 1; }
    .row-main { min-height: 2.75rem; }
    ins.change-text { text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 55%, transparent); }
  }
</style>
