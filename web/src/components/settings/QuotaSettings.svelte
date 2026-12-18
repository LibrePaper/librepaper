<script>
  // What this account is storing on this deployment, and what a version is.
  // The account's, not the document's: it says the same thing whatever
  // happens to be open. One line per document, so an account with a thousand
  // of them is a list to filter rather than a page of cards.
  import { onMount } from "svelte";
  import Modal from "../Modal.svelte";
  import IconButton from "../IconButton.svelte";
  import SettingRow from "./SettingRow.svelte";
  import { deleteSharedResults, loadStorageStatus, storageBytes, trimHistory } from "../../lib/quota-preferences.js";
  import { SHELL_HEADERS } from "../../lib/api.js";
  import { m } from "../../lib/paraglide/messages.js";

  let snapshot = $state(null);
  let loading = $state(true);
  let error = $state("");
  let trimErrors = $state({});
  let trimSuccesses = $state({});
  let deleteTemplateErrors = $state({});
  let resultsErrors = $state({});
  let alive = true;
  let generation = 0;

  let filterText = $state("");
  let sortBy = $state("largest");
  let trimOpen = $state(false);
  let trimTarget = $state(null);
  let trimPending = $state(false);
  let deleteTemplateOpen = $state(false);
  let deleteTemplateTarget = $state(null);
  let deleteTemplatePending = $state(false);
  let deleteResultsOpen = $state(false);
  let deleteResultsTarget = $state(null);
  let deleteResultsPending = $state(false);

  const usage = $derived(snapshot?.usage);
  const documents = $derived(usage?.documents ?? []);
  const percent = $derived(
    usage?.hardQuotaBytes > 0 && Number.isFinite(usage.chargedBytes)
      ? Math.round((100 * usage.chargedBytes) / usage.hardQuotaBytes)
      : null,
  );
  // One line under the title, whatever the status of the request: the row
  // keeps its shape while the numbers are on their way or never arrive.
  const used = $derived(
    error ? error
    : loading ? m.quotasettings_measuring()
    : percent == null
      ? m.quotasettings_used({ used: storageBytes(usage?.chargedBytes), quota: storageBytes(usage?.hardQuotaBytes) })
      : m.quotasettings_used_percent({ used: storageBytes(usage?.chargedBytes), quota: storageBytes(usage?.hardQuotaBytes), percent }),
  );

  const nameOf = (doc) => doc.title || doc.slug;
  const totalOf = (doc) => doc.figureBytes + doc.archiveBytes + doc.historyBytes + (doc.resultsBytes ?? 0);
  const partsOf = (doc) => [
    { key: "figure", name: m.quotasettings_part_figures(), bytes: doc.figureBytes },
    { key: "versions", name: m.quotasettings_part_versions(), bytes: doc.archiveBytes },
    { key: "history", name: m.quotasettings_part_document_history(), bytes: doc.historyBytes },
    { key: "results", name: m.quotasettings_part_results(), bytes: doc.resultsBytes ?? 0 },
  ];
  const labelOf = (parts) =>
    parts.filter((p) => p.bytes > 0).map((p) => m.quotasettings_part_label({ name: p.name, size: storageBytes(p.bytes) })).join(", ") || m.quotasettings_empty();

  // The account bar is drawn against the quota, so what is left of it is the
  // free space; each document's bar is its own composition, always full.
  const totalParts = $derived(partsOf(documents.reduce(
    (sum, d) => ({
      figureBytes: sum.figureBytes + d.figureBytes,
      archiveBytes: sum.archiveBytes + d.archiveBytes,
      historyBytes: sum.historyBytes + d.historyBytes,
      resultsBytes: sum.resultsBytes + (d.resultsBytes ?? 0),
    }),
    { figureBytes: 0, archiveBytes: 0, historyBytes: 0, resultsBytes: 0 },
  )));
  const totalUsed = $derived(totalParts.reduce((sum, p) => sum + p.bytes, 0));
  const quotaBase = $derived(usage?.hardQuotaBytes > 0 ? Math.max(usage.hardQuotaBytes, totalUsed) : totalUsed || 1);
  const totalLabel = $derived(m.quotasettings_total_label({ parts: labelOf(totalParts), quota: storageBytes(usage?.hardQuotaBytes) }));

  const SORTS = {
    largest: (a, b) => totalOf(b) - totalOf(a),
    history: (a, b) => b.historyBytes - a.historyBytes,
    name: (a, b) => nameOf(a).localeCompare(nameOf(b)),
  };
  const visibleDocs = $derived.by(() => {
    const needle = filterText.trim().toLowerCase();
    const docs = needle ? documents.filter((d) => nameOf(d).toLowerCase().includes(needle)) : [...documents];
    return docs.sort(SORTS[sortBy]);
  });

  function openTrimDialog(doc) {
    trimTarget = { title: nameOf(doc), slug: doc.slug, archiveBytes: doc.archiveBytes };
    trimOpen = true;
  }

  async function confirmTrim() {
    const slug = trimTarget?.slug;
    if (!slug) return;
    trimPending = true;
    trimErrors = { ...trimErrors, [slug]: "" };
    trimSuccesses = { ...trimSuccesses, [slug]: "" };
    try {
      const result = await trimHistory(slug);
      // The row and the account bar move at once; the server's own numbers
      // follow.
      const doc = snapshot?.usage?.documents?.find((d) => d.slug === slug);
      if (doc) {
        const before = doc.historyBytes;
        doc.historyBytes = result?.historyBytes ?? before;
        doc.archiveBytes = 0;
        doc.figureBytes = Math.max(0, doc.figureBytes - (result?.figureBytes ?? 0));
        trimSuccesses = { ...trimSuccesses, [slug]: m.quotasettings_trim_success({ before: storageBytes(before), after: storageBytes(doc.historyBytes) }) };
      }
      void reload();
    } catch (cause) {
      if (alive) trimErrors = { ...trimErrors, [slug]: cause.message || m.quotasettings_trim_failed() };
    } finally {
      trimPending = false;
      trimOpen = false;
    }
  }

  function openDeleteTemplateDialog(doc) {
    deleteTemplateTarget = { title: nameOf(doc), slug: doc.slug };
    deleteTemplateOpen = true;
  }

  async function confirmDeleteTemplate() {
    const slug = deleteTemplateTarget?.slug;
    if (!slug) return;
    deleteTemplatePending = true;
    deleteTemplateErrors = { ...deleteTemplateErrors, [slug]: "" };
    try {
      const response = await fetch(`/api/documents/${slug}/delete`, {
        method: "POST",
        headers: SHELL_HEADERS,
      });
      if (!response.ok) {
        deleteTemplateErrors = { ...deleteTemplateErrors, [slug]: m.quotasettings_template_failed() };
        return;
      }
      void reload();
    } catch (cause) {
      if (alive) deleteTemplateErrors = { ...deleteTemplateErrors, [slug]: cause.message || m.quotasettings_template_failed() };
    } finally {
      deleteTemplatePending = false;
      deleteTemplateOpen = false;
    }
  }

  function openDeleteResultsDialog(doc) {
    deleteResultsTarget = { title: nameOf(doc), slug: doc.slug };
    deleteResultsOpen = true;
  }

  async function confirmDeleteResults() {
    const slug = deleteResultsTarget?.slug;
    if (!slug) return;
    deleteResultsPending = true;
    resultsErrors = { ...resultsErrors, [slug]: "" };
    try {
      await deleteSharedResults(slug);
      // Only the shared results go. The document's own history and versions
      // are untouched, so only this row's results figure moves.
      const doc = snapshot?.usage?.documents?.find((d) => d.slug === slug);
      if (doc) doc.resultsBytes = 0;
      void reload();
    } catch (cause) {
      if (alive) resultsErrors = { ...resultsErrors, [slug]: cause.message || m.quotasettings_delete_results_failed() };
    } finally {
      deleteResultsPending = false;
      deleteResultsOpen = false;
    }
  }

  async function reload() {
    const job = ++generation;
    loading = true;
    error = "";
    try {
      const result = await loadStorageStatus();
      if (alive && job === generation) snapshot = result;
    } catch (cause) {
      if (alive && job === generation) error = cause.message || m.quotasettings_load_failed();
    } finally {
      if (alive && job === generation) loading = false;
    }
  }

  onMount(() => {
    void reload();
    return () => {
      alive = false;
      generation += 1;
    };
  });
</script>

{#snippet bar(parts, base, label, cls)}
  <div class="storage-bar {cls}" role="img" aria-label={label}>
    {#each parts as part (part.key)}
      {#if part.bytes > 0}
        <div class="bar-segment {part.key}" data-tip={m.quotasettings_part_tooltip({ name: part.name, size: storageBytes(part.bytes) })}
             style:width={`${(100 * part.bytes) / base}%`}></div>
      {/if}
    {/each}
  </div>
{/snippet}

<SettingRow id="storage-account" stacked title={m.common_account_storage()} description={used}>
  <div class="account-line">
    {@render bar(totalParts, quotaBase, totalLabel, "account-bar")}
    <button class="btn btn-sm lp-control-tonal-brand" type="button" onclick={reload}>{m.common_refresh()}</button>
  </div>
</SettingRow>

{#if documents.length > 0}
  <SettingRow id="storage-documents" stacked title={m.quotasettings_by_document()}
              description={m.quotasettings_trim_description()}>
    <div class="storage-toolbar">
      <div class="legend" aria-hidden="true">
        <span><i class="swatch figure"></i>{m.quotasettings_part_figures()}</span>
        <span><i class="swatch versions"></i>{m.quotasettings_part_versions()}</span>
        <span><i class="swatch history"></i>{m.quotasettings_part_document_history()}</span>
        <span><i class="swatch results"></i>{m.quotasettings_part_results()}</span>
      </div>
      <div class="toolbar-controls">
        <input type="search" class="input input-sm" placeholder={m.quotasettings_filter_placeholder()}
               aria-label={m.quotasettings_filter_label()} bind:value={filterText} />
        <select class="select select-sm" bind:value={sortBy} aria-label={m.quotasettings_sort_label()}>
          <option value="largest">{m.quotasettings_sort_largest()}</option>
          <option value="history">{m.quotasettings_sort_history()}</option>
          <option value="name">{m.common_name()}</option>
        </select>
      </div>
    </div>

    {#if visibleDocs.length > 0}
      <div role="table" aria-label={m.quotasettings_by_document()}>
        {#each visibleDocs as doc (doc.id)}
          <div role="row" class="doc-row">
            <div role="cell" class="doc-title">
              <div class="title-with-badge">
                <a class="title-text" href="/docs/{doc.slug}" data-tip-wait="long" data-tip={nameOf(doc)}>{nameOf(doc)}</a>
                {#if doc.template}<span class="badge lp-tone-neutral">{m.common_template()}</span>{/if}
              </div>
              {#if trimErrors[doc.slug]}<div class="trim-error">{trimErrors[doc.slug]}</div>{/if}
              {#if trimSuccesses[doc.slug]}<div class="trim-success" role="status">{trimSuccesses[doc.slug]}</div>{/if}
              {#if resultsErrors[doc.slug]}<div class="trim-error">{resultsErrors[doc.slug]}</div>{/if}
              {#if deleteTemplateErrors[doc.slug]}<div class="trim-error">{deleteTemplateErrors[doc.slug]}</div>{/if}
            </div>
            <div role="cell" class="doc-storage">
              {@render bar(partsOf(doc), totalOf(doc) || 1, labelOf(partsOf(doc)), "doc-bar")}
              <span class="doc-total">{storageBytes(totalOf(doc))}</span>
            </div>
            <div role="cell" class="doc-actions">
              <IconButton icon="history" title={m.quotasettings_trim_history()} label={m.quotasettings_trim_history_for({ name: nameOf(doc) })}
                          size="btn-icon-sm" disabled={doc.historyBytes === 0}
                          onclick={() => openTrimDialog(doc)} />
              {#if doc.resultsBytes > 0}
                <IconButton icon="table" title={m.quotasettings_delete_results()} label={m.quotasettings_delete_results_for({ name: nameOf(doc) })}
                            size="btn-icon-sm"
                            onclick={() => openDeleteResultsDialog(doc)} />
              {/if}
              {#if doc.template}
                <IconButton icon="trash" title={m.quotasettings_delete_template()} label={m.quotasettings_delete_template_for({ name: nameOf(doc) })}
                            size="btn-icon-sm"
                            onclick={() => openDeleteTemplateDialog(doc)} />
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {:else}
      <p class="no-match">{m.quotasettings_no_match()}</p>
    {/if}
  </SettingRow>
{/if}

<Modal bind:open={trimOpen} title={m.quotasettings_trim_title()}
       confirm={{ label: trimPending ? m.quotasettings_trimming() : m.quotasettings_trim_history(), tone: "error", disabled: trimPending, onclick: confirmTrim }}>
  {#if trimTarget}
    <p>{m.quotasettings_trim_keeps_before()}<strong>{trimTarget.title}</strong>{m.quotasettings_trim_keeps_after()}</p>
    <ul class="trim-list">
      <li>{m.quotasettings_trim_history_item()}</li>
      <li>{m.quotasettings_trim_versions_item({ size: storageBytes(trimTarget.archiveBytes) })}</li>
      <li>{m.quotasettings_trim_chat_item()}</li>
      <li>{m.quotasettings_trim_figures_item()}</li>
    </ul>
    <p class="lp-text-secondary text-sm">{m.quotasettings_trim_footer()}</p>
  {/if}
</Modal>

<Modal bind:open={deleteResultsOpen} title={m.quotasettings_delete_results_title()}
       confirm={{ label: deleteResultsPending ? m.quotasettings_deleting() : m.common_delete(), tone: "error", disabled: deleteResultsPending, onclick: confirmDeleteResults }}>
  {#if deleteResultsTarget}
    <p>{m.quotasettings_delete_results_body()}</p>
  {/if}
</Modal>

<Modal bind:open={deleteTemplateOpen} title={m.quotasettings_delete_template_title()}
       confirm={{ label: deleteTemplatePending ? m.quotasettings_deleting() : m.common_delete(), tone: "error", disabled: deleteTemplatePending, onclick: confirmDeleteTemplate }}>
  {#if deleteTemplateTarget}
    <p>{m.quotasettings_delete_template_lead()}<strong>{deleteTemplateTarget.title}</strong>{m.quotasettings_delete_template_rest()}</p>
  {/if}
</Modal>

<style>
  .account-line { display: flex; align-items: center; gap: calc(var(--spacing) * 3); }
  .storage-bar { display: flex; height: 10px; border-radius: 9999px; overflow: hidden; background: var(--color-subtle); }
  .account-bar { flex: 1; }
  .doc-bar { width: 140px; flex-shrink: 0; }
  .bar-segment { flex: 0 0 auto; height: 100%; }
  .figure { background: var(--oi-blue); }
  .versions { background: var(--oi-orange); }
  .history { background: var(--oi-bluish-green); }
  .results { background: var(--oi-reddish-purple); }

  .storage-toolbar { display: flex; justify-content: space-between; align-items: center; gap: calc(var(--spacing) * 2); flex-wrap: wrap; }
  .legend { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 3); font-size: 0.75rem; color: var(--color-text-secondary); }
  .legend span { display: flex; align-items: center; gap: calc(var(--spacing) * 1); }
  .swatch { width: 10px; height: 10px; border-radius: 2px; }
  .toolbar-controls { display: flex; flex-wrap: wrap; max-width: 100%; gap: calc(var(--spacing) * 2); }
  .toolbar-controls input { width: 14rem; }
  .toolbar-controls select { width: auto; max-width: 100%; }

  .doc-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: calc(var(--spacing) * 3); align-items: center; min-height: 44px; padding: calc(var(--spacing) * 1) 0; border-bottom: 1px solid var(--color-divider); }
  .doc-row:last-child { border-bottom: 0; }
  .title-with-badge { display: flex; align-items: center; gap: calc(var(--spacing) * 1); min-width: 0; }
  .title-text { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: inherit; text-decoration: none; }
  .title-text:hover, .title-text:focus-visible { text-decoration: underline; }
  .doc-storage { display: flex; align-items: center; gap: calc(var(--spacing) * 2); }
  .doc-actions { display: flex; gap: calc(var(--spacing) * 1); }
  .doc-total { min-width: 4.5rem; text-align: right; white-space: nowrap; font-size: 0.875rem; font-variant-numeric: tabular-nums; color: var(--color-text-secondary); }
  .trim-error { color: var(--color-error-text); font-size: 0.75rem; }
  .trim-success { color: var(--color-text-secondary); font-size: 0.75rem; }
  .no-match { color: var(--color-text-secondary); font-size: 0.875rem; }
  .trim-list { padding-left: 1.5rem; margin: calc(var(--spacing) * 2) 0; }

  @media (max-width: 640px) {
    .doc-bar { width: 56px; }
    .toolbar-controls { width: 100%; }
    .toolbar-controls input { flex: 1; width: auto; min-width: 0; }
  }
  @media (max-width: 420px) {
    .doc-bar { display: none; }
  }
</style>
