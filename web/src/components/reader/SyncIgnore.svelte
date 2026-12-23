<script module>
  /** @type {Map<string, { text: string, baseline: string, revision: string }>} */
  const drafts = new Map();
</script>

<script>
  import { untrack } from "svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { IGNORE_DOCS_URL } from "../../lib/site-links.js";
  import Icon from "../Icon.svelte";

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
  let canEdit = $derived(active && !unavailable && !disabled && !loading && !saving && loadedIdentity === identity);
  let generation = 0;

  $effect(() => {
    void identity;
    generation++;
    loading = saving = false;
    error = "";
    loadedIdentity = null;
  });

  $effect(() => {
    if (!active || unavailable || disabled) return;
    const target = identity;
    untrack(() => {
      if (loadedIdentity === target || loading) return;
      const draft = drafts.get(target);
      if (draft) {
        ({ text, baseline, revision } = draft);
        loadedIdentity = target;
      } else void load();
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
      revision = result.revision;
      loadedIdentity = target;
      edit(drafts.get(target)?.text ?? baseline);
    } catch {
      if (request === generation) error = m.syncignore_load_failed();
    } finally {
      if (request === generation) loading = false;
    }
  }

  function edit(value) {
    text = value;
    if (text === baseline) drafts.delete(identity);
    else drafts.set(identity, { text, baseline, revision });
  }

  async function saveChanges() {
    if (!canEdit || !dirty) return;
    const target = identity;
    const request = generation;
    saving = true;
    error = "";
    try {
      const savedText = text;
      const result = await save(savedText, revision);
      if (drafts.get(target)?.text === savedText) drafts.delete(target);
      if (request !== generation || target !== identity) return;
      revision = result.revision;
      baseline = savedText;
      await onsaved();
    } catch {
      if (request === generation) error = m.syncignore_save_failed();
    } finally {
      if (request === generation) saving = false;
    }
  }

  function revert() {
    edit(baseline);
    error = "";
  }
</script>

<section class="sync-ignore" aria-label={m.syncignore_tab()}>
  {#if target && !unavailable}<strong class="target" data-tip={target}>{target}</strong>{/if}
  {#if !unavailable}<p>{m.syncignore_description()}</p>{/if}
  <a class="docs-link" href={IGNORE_DOCS_URL} target="_blank" rel="noopener noreferrer">
    {m.syncignore_docs()}<Icon name="link" size={14} />
  </a>
  {#if unavailable}
    <p class="panel-muted">{unavailable}</p>
  {:else if loading}
    <p role="status">{m.syncignore_loading()}</p>
  {:else}
    {#if error}
      <p class="lp-text-error" role="alert">{error}</p>
      <button type="button" class="btn btn-sm lp-control-tonal reload" disabled={disabled || saving} onclick={load}>
        {loadedIdentity === null ? m.common_retry() : m.historyworkspace_reload_latest()}
      </button>
    {/if}
    {#if loadedIdentity === identity}
      <label class="panel-meta" for="sync-ignore-editor">{m.syncignore_file()}</label>
      <textarea id="sync-ignore-editor" class="textarea editor" spellcheck="false" wrap="off"
        value={text} readonly={!canEdit} oninput={(event) => edit(event.currentTarget.value)}></textarea>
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
