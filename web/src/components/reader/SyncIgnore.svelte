<script>
  import { untrack } from "svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { IGNORE_DOCS_URL } from "../../lib/site-links.js";
  import Icon from "../Icon.svelte";

  const drafts = new Map();

  let {
    read,
    save,
    onsaved = () => {},
    identity = "",
    target = "",
    unavailable = "",
    disabled = false,
    active = true,
  } = $props();

  let text = $state("");
  let revision = $state("");
  let baseline = $state("");
  let loading = $state(false);
  let saving = $state(false);
  let error = $state("");
  /** @type {string | null} */
  let loadedIdentity = $state(null);
  let dirty = $derived(text !== baseline);
  let changed = $derived(dirty && identity !== loadedIdentity);
  let canEdit = $derived(active && !unavailable && !disabled && !loading && !saving && loadedIdentity === identity);
  let generation = 0;

  $effect(() => {
    if (loadedIdentity !== null && dirty) drafts.set(loadedIdentity, { text, baseline, revision });
  });

  $effect(() => {
    // Invalidate pending operations even if the user switches back to this target.
    void identity;
    generation++;
    loading = saving = false;
    error = "";
    if (!untrack(() => dirty)) loadedIdentity = null;
  });

  $effect(() => {
    if (!active || unavailable || disabled) return;
    // Only target and availability changes initiate a read. Failures wait for retry.
    void identity;
    untrack(() => {
      if (!dirty && identity !== loadedIdentity && !loading) void load();
    });
  });

  async function load() {
    const target = identity;
    const request = generation;
    loading = true;
    error = "";
    try {
      const result = await read();
      if (request !== generation || target !== identity) return;
      baseline = result.text || "";
      const draft = drafts.get(target);
      text = draft?.text ?? baseline;
      revision = result.revision;
      loadedIdentity = target;
    } catch {
      if (request === generation) error = m.syncignore_load_failed();
    } finally {
      if (request === generation) loading = false;
    }
  }

  async function saveChanges() {
    if (!canEdit || !dirty) return;
    const target = identity;
    const request = generation;
    saving = true;
    error = "";
    try {
      const result = await save(text, revision);
      if (request !== generation || target !== identity) return;
      revision = result.revision;
      baseline = text;
      drafts.delete(target);
      await onsaved();
    } catch {
      if (request === generation) error = m.syncignore_save_failed();
    } finally {
      if (request === generation) saving = false;
    }
  }

  function revert() {
    text = baseline;
    drafts.delete(identity);
    error = "";
  }
</script>

<section class="sync-ignore" aria-label={m.syncignore_tab()}>
  {#if target && !unavailable}<strong class="target" data-tip={target}>{target}</strong>{/if}
  <p>{m.syncignore_description()}</p>
  <a class="docs-link" href={IGNORE_DOCS_URL} target="_blank" rel="noopener noreferrer">
    {m.syncignore_docs()}<Icon name="link" size={14} />
  </a>
  {#if unavailable}
    <p class="panel-muted">{unavailable}</p>
  {:else if loading}
    <p role="status">{m.syncignore_loading()}</p>
  {:else}
    {#if error || changed}
      <p class="lp-text-error" role="alert">{error || m.syncignore_target_changed()}</p>
      <button type="button" class="btn btn-sm lp-control-tonal reload" disabled={disabled || saving} onclick={load}>
        {loadedIdentity === null ? m.common_retry() : m.historyworkspace_reload_latest()}
      </button>
    {/if}
    {#if loadedIdentity !== null}
      <label class="panel-meta" for="sync-ignore-editor">{m.syncignore_file()}</label>
      <textarea id="sync-ignore-editor" class="textarea editor" spellcheck="false" wrap="off"
        value={text} readonly={!canEdit} oninput={(event) => text = event.currentTarget.value}></textarea>
      <p class="panel-meta">{m.syncignore_hint()}</p>
      <div class="actions">
        <button type="button" class="btn btn-sm lp-control-tonal" disabled={!canEdit || !dirty} onclick={revert}>{m.syncignore_revert()}</button>
        <button type="button" class="btn btn-sm lp-control-brand" disabled={!canEdit || !dirty} onclick={saveChanges}>
          <Icon name="check" size={14} />{saving ? m.common_saving() : m.common_save()}
        </button>
      </div>
    {/if}
  {/if}
</section>

<style>
  .sync-ignore {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    gap: calc(var(--spacing) * 2);
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
    overflow-wrap: anywhere;
    color: var(--color-text);
  }
  p { margin: 0; }
  .target { flex: none; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .docs-link, .reload { align-self: flex-start; }
  .docs-link { display: inline-flex; align-items: center; gap: var(--spacing); color: var(--color-link); }
  .editor {
    flex: 1 0 12rem;
    width: 100%;
    min-width: 0;
    resize: vertical;
    font: inherit;
    font-family: var(--font-mono, monospace);
    line-height: 1.5;
    tab-size: 2;
  }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--spacing); }
  .actions button { display: inline-flex; align-items: center; gap: var(--spacing); }
</style>
