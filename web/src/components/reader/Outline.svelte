<script>
  import { tick } from "svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { locale } from "../../lib/locale.js";
  import PanelTabs from "../PanelTabs.svelte";
  import {
    OUTLINE_FILTER_ALL,
    OUTLINE_FILTER_OPEN,
    filterOutline,
    hasOutlineFilter,
    outlineTags,
    tagFilter,
  } from "../../lib/outline-filter.js";
  import { siblingTarget } from "../../lib/outline-move.js";
  // A private drag type, so an outline drag cannot drop text into the editor
  // (the editor accepts text/plain drops).
  const OUTLINE_DRAG_TYPE = "application/x-librepaper-outline";
  // This panel deliberately stays small: heading extraction belongs to
  // `lib/outline.js` and section word counts to `lib/word-count.js`, while this
  // component only presents a navigable outline with those counts and reports
  // the selected source location to Reader. When the outline may move sections,
  // it also reports each section move (by drag or Alt+Arrow) to Reader, which
  // makes the edit and answers with where the moved heading now starts.
  let { headings = [], activeFrom = null, counts = [], onselect, canMove = false, onmove } = $props();

  // The filter lives only as long as the panel: it is not remembered.
  let filter = $state(OUTLINE_FILTER_ALL);
  let expansionOverrides = $state(new Map());

  // The heading being dragged, and the index a drop would move it before
  // (headings.length for the end of the document).
  let dragging = $state(null);
  let dropTarget = $state(null);
  let list = $state(null);
  // The dragged heading's identity, so a drop after a refresh that moved the
  // row under the pointer does nothing.
  let draggedFrom = null;
  let draggedTitle = null;
  // After a move, the offset of the moved heading to focus once the outline
  // shows the new text. `pendingHeadings` is the outline as it was before the
  // move; a different array means it has refreshed.
  let pendingFocus = $state(null);
  let pendingHeadings = null;
  let pendingTimer = null;

  // The current section is the last heading before the caret.
  const firstLevel = $derived(headings.reduce((level, heading) => Math.min(level, heading.level), headings[0]?.level ?? 1));
  const activeHeading = $derived.by(() => {
    if (activeFrom == null) return null;
    let from = null;
    let section = null;
    for (const heading of headings) {
      if (heading.from > activeFrom) break;
      from = heading.from;
      if (heading.level === firstLevel) section = heading.from;
    }
    return { from, section };
  });

  // The filter control is offered only when the headings have TODO states or
  // tags. A tag the document no longer has falls back to showing everything.
  const filterable = $derived(hasOutlineFilter(headings));
  const tags = $derived(outlineTags(headings));
  const activeFilter = $derived(
    filter === OUTLINE_FILTER_ALL || filter === OUTLINE_FILTER_OPEN || tags.some((tag) => tagFilter(tag) === filter)
      ? filter
      : OUTLINE_FILTER_ALL,
  );
  const filtering = $derived(filterable && activeFilter !== OUTLINE_FILTER_ALL);
  const rows = $derived(filterOutline(headings, filtering ? activeFilter : OUTLINE_FILTER_ALL));
  const visibleRows = $derived.by(() => {
    let expanded = true;
    return rows.flatMap((row) => {
      const section = !filtering && row.heading.level === firstLevel;
      const next = headings[row.index + 1];
      const hasChildren = section && next != null && next.level > firstLevel;
      if (section) {
        expanded = expansionOverrides.get(sectionKey(row.heading))
          ?? (row.heading.from === activeHeading?.section);
      }
      return section || expanded ? [{ ...row, expanded: hasChildren ? expanded : null }] : [];
    });
  });

  function sectionKey(heading) {
    return `${heading.from}:${heading.title}`;
  }

  function toggleSection(heading, expanded) {
    const overrides = new Map(expansionOverrides);
    overrides.set(sectionKey(heading), !expanded);
    expansionOverrides = overrides;
  }

  // Moves always refer to the full source outline. Filtering hides arbitrary
  // headings, so moves are only offered in the unfiltered view.
  const movable = $derived(canMove && !!onmove && !filtering);

  // A row inside the dragged section (the heading itself, or the headings
  // after it up to the next heading of the same or higher level) is no target.
  function isInDraggedSection(index) {
    if (dragging == null || index < dragging) return false;
    const level = headings[dragging]?.level;
    if (level == null) return false;
    let end = dragging + 1;
    while (end < headings.length && headings[end].level > level) end++;
    return index < end;
  }

  function choose(heading) {
    onselect?.(heading);
  }

  function clearDrag() {
    dragging = null;
    dropTarget = null;
    draggedFrom = null;
    draggedTitle = null;
  }

  function dragStart(event, row) {
    dragging = row.index;
    draggedFrom = row.heading.from;
    draggedTitle = row.heading.title;
    event.dataTransfer.effectAllowed = "move";
    // Firefox starts no drag unless some data is set.
    event.dataTransfer.setData(OUTLINE_DRAG_TYPE, String(row.index));
  }

  function dragOver(event, target) {
    if (!movable || dragging == null) return;
    if (target < headings.length && isInDraggedSection(target)) {
      dropTarget = null;
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    dropTarget = target;
  }

  function dragLeave(event) {
    if (!(event.relatedTarget instanceof Node) || !list?.contains(event.relatedTarget)) dropTarget = null;
  }

  function drop(event, target) {
    event.preventDefault();
    if (!movable || dragging == null) return;
    const index = dragging;
    // A collaborator's edit may have refreshed the outline mid-drag, so the
    // index may now name another heading. Then the drop does nothing.
    if (headings[index]?.from !== draggedFrom || headings[index]?.title !== draggedTitle) {
      clearDrag();
      return;
    }
    if (isInDraggedSection(target)) {
      clearDrag();
      return;
    }
    move(index, target);
  }

  function dragEnd() {
    clearDrag();
  }

  function keyDown(event, index) {
    if (!movable || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const direction = event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down" : null;
    if (!direction) return;
    event.preventDefault();
    const target = siblingTarget(headings, index, direction);
    if (target != null) move(index, target);
  }

  // The heading keeps its focus after the move: focus goes to the row of the
  // same heading at its new place, found by its offset in the file once the
  // outline has refreshed (the prop lags the edit).
  $effect(() => {
    if (pendingFocus == null || headings === pendingHeadings) return;
    const target = pendingFocus;
    pendingFocus = null;
    clearTimeout(pendingTimer);
    tick().then(() => list?.querySelector(`[data-from="${target}"]`)?.focus());
  });

  async function move(index, target) {
    clearDrag();
    // Taken before the await: the refresh may land while onmove is still running.
    const before = headings;
    const from = await onmove(index, target);
    if (from == null) return;
    clearTimeout(pendingTimer);
    pendingHeadings = before;
    pendingFocus = from;
    pendingTimer = setTimeout(() => {
      pendingFocus = null;
    }, 2000);
  }
</script>

<nav class="panel outline panel-tabbed" aria-label={m.outline_document()}>
  <PanelTabs id="outline" title={m.common_outline()}>
  {#if headings.length}
    {#if movable}
      <p id="outline-move-hint" class="sr-only">{m.outline_move_hint()}</p>
    {/if}
    {#if filterable}
      <div class="outline-filter">
        <select class="select" aria-label={m.outline_filter_label()} bind:value={filter}>
          <option value={OUTLINE_FILTER_ALL}>{m.outline_filter_all()}</option>
          <option value={OUTLINE_FILTER_OPEN}>{m.outline_filter_open_todos()}</option>
          {#each tags as tag (tag)}
            <option value={tagFilter(tag)}>{m.outline_filter_tag({ tag })}</option>
          {/each}
        </select>
      </div>
    {/if}
    {#if visibleRows.length}
      <div class="outline-list" role="presentation" bind:this={list} ondragleave={dragLeave}>
        {#each visibleRows as row (row.heading.from)}
          {const heading = $derived(row.heading)}
          <div class="outline-row" class:outline-row-gutter={!filtering}>
            {#if row.expanded != null}
              <button
                type="button"
                class="outline-collapse"
                aria-label={heading.title}
                aria-expanded={row.expanded}
                onclick={() => toggleSection(heading, row.expanded)}
              ><span aria-hidden="true">{row.expanded ? "▾" : "▸"}</span></button>
            {/if}
            <button
              type="button"
              class="outline-heading"
              class:outline-heading-context={row.context}
              class:outline-drop-before={movable && dropTarget === row.index}
              style="--outline-indent: {Math.max(0, heading.level - firstLevel)}"
              aria-current={activeHeading?.from === heading.from ? "location" : undefined}
              aria-keyshortcuts={movable ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
              aria-describedby={movable ? "outline-move-hint" : undefined}
              data-from={heading.from}
              draggable={movable ? "true" : undefined}
              data-tip-wait="long" data-tip={heading.title}
              onclick={() => choose(heading)}
              ondragstart={movable ? (event) => dragStart(event, row) : undefined}
              ondragover={movable ? (event) => dragOver(event, row.index) : undefined}
              ondrop={movable ? (event) => drop(event, row.index) : undefined}
              ondragend={movable ? dragEnd : undefined}
              onkeydown={movable ? (event) => keyDown(event, row.index) : undefined}
            >
              {#if heading.todo}<span class="outline-todo" class:outline-todo-done={heading.done}>{heading.todo}</span>{/if}
              {#if heading.priority}<span class="outline-priority">{`[#${heading.priority}]`}</span>{/if}
              <span class="outline-title">{heading.title}</span>
              {#if heading.tags?.length}
                <span class="outline-tags">
                  {#each heading.tags as tag (tag)}<span class="outline-tag">{tag}</span>{/each}
                </span>
              {/if}
              {#if counts[row.index] != null}{const words = $derived(counts[row.index].toLocaleString(locale()))}<span class="outline-count" aria-hidden="true" data-tip={m.outline_section_words({ count: counts[row.index], words })}>{words}</span><span class="sr-only">{m.outline_section_words({ count: counts[row.index], words })}</span>{/if}
            </button>
          </div>
        {/each}
        {#if dragging != null}
          <div
            class="outline-drop-end"
            class:outline-drop-active={dropTarget === headings.length}
            role="presentation"
            ondragover={(event) => dragOver(event, headings.length)}
            ondrop={(event) => drop(event, headings.length)}
          ></div>
        {/if}
      </div>
    {:else}
      <p class="outline-empty">{m.outline_filter_no_match()}</p>
    {/if}
  {:else}
    <p class="outline-empty">{m.outline_no_headings()}</p>
  {/if}
  </PanelTabs>
</nav>

<style>
  .outline { display: flex; flex: 1 1 auto; min-height: 0; flex-direction: column; overflow: hidden; }
  .outline-filter { padding-bottom: calc(var(--spacing) * 2); }
  .outline-filter .select { width: 100%; font-size: var(--text-sm); }
  /* The pane supplies the padding; the list only scrolls. */
  .outline-list { flex: 1 1 0; min-height: 0; overflow: auto; padding: 0; }
  .outline-row { display: grid; grid-template-columns: minmax(0, 1fr); }
  .outline-row-gutter { grid-template-columns: 1.5rem minmax(0, 1fr); }
  .outline-row-gutter .outline-heading { grid-column: 2; }
  .outline-collapse {
    color: var(--color-text-secondary);
    border-radius: var(--radius-base);
  }
  .outline-collapse:hover, .outline-collapse:focus-visible { background: var(--color-divider); }
  .outline-collapse:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
  .outline-heading {
    display: flex;
    width: 100%;
    min-width: 0;
    align-items: baseline;
    gap: calc(var(--spacing) * 2);
    padding: calc(var(--spacing) * .75) var(--spacing) calc(var(--spacing) * .75) calc(var(--spacing) * (2 + 3 * var(--outline-indent)));
    border-radius: var(--radius-base);
    color: var(--color-text-secondary);
    font-size: var(--text-sm);
    line-height: 1.35;
    text-align: left;
    overflow: hidden;
  }
  .outline-heading[draggable="true"] { cursor: grab; }
  /* A heading shown only for the headings below it that match a filter. */
  .outline-heading-context { opacity: .55; }
  .outline-drop-before { box-shadow: inset 0 2px 0 var(--color-focus); }
  .outline-drop-end { min-height: calc(var(--spacing) * 8); border-radius: var(--radius-base); }
  .outline-drop-end.outline-drop-active { box-shadow: inset 0 2px 0 var(--color-focus); }
  .outline-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .outline-count { flex: none; font-variant-numeric: tabular-nums; }
  /* Org TODO states use the colours of the source editor's TODO markup. */
  .outline-todo {
    flex: none;
    padding: 0 calc(var(--spacing) * 2);
    border-radius: var(--radius-base);
    background: color-mix(in srgb, var(--color-link) 15%, transparent);
    color: var(--color-link);
    font-size: var(--text-xs);
    font-weight: 600;
  }
  .outline-todo-done {
    background: var(--color-subtle);
    color: var(--color-text-secondary);
    text-decoration: line-through;
  }
  .outline-priority { flex: none; color: var(--color-text-secondary); font-size: var(--text-xs); font-variant-numeric: tabular-nums; }
  .outline-tags { display: flex; min-width: 0; flex: 0 1 auto; flex-wrap: wrap; gap: calc(var(--spacing) * .5); justify-content: flex-end; }
  .outline-tag {
    padding: 0 calc(var(--spacing) * 1.5);
    border: 1px solid var(--color-divider);
    border-radius: var(--radius-base);
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
    white-space: nowrap;
  }
  .outline-heading:hover, .outline-heading:focus-visible { background: var(--color-divider); }
  .outline-heading:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
  .outline-empty { margin: auto; padding: calc(var(--spacing) * 4); color: var(--color-text-secondary); font-size: var(--text-sm); text-align: center; }
  /* Phones: a heading is a finger's height. Indentation keeps three levels of
     hierarchy and stops there, so a deep heading keeps its words at 320px. */
  @media (max-width: 767px) {
    .outline-heading {
      min-height: 2.75rem;
      align-items: center;
      padding-inline-start: calc(var(--spacing) * (2 + 3 * min(var(--outline-indent), 3)));
    }
  }
</style>
