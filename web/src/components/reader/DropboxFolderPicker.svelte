<script>
  import { onMount, tick } from "svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { locale } from "../../lib/locale.js";
  import Icon from "../Icon.svelte";
  import Modal from "../Modal.svelte";

  let { client, initial = "", busy = false, onchoose, oncancel, onexpired } = $props();
  let open = $state(true);
  let path = $state("");
  let folders = $state([]);
  let filter = $state("");
  let loading = $state(false);
  let loaded = $state(false);
  let error = $state(null);
  let breadcrumbNav = $state(null);
  let requestId = 0;
  const parts = $derived(path.split("/").filter(Boolean));
  const breadcrumbs = $derived([
    { label: m.dropbox_folder_root(), path: "" },
    ...parts.map((name, index) => ({ label: name, path: `/${parts.slice(0, index + 1).join("/")}` })),
  ]);
  const query = $derived(filter.trim().toLocaleLowerCase(locale()));
  const visibleFolders = $derived(query ? folders.filter((item) => item.name.toLocaleLowerCase(locale()).includes(query)) : folders);

  onMount(() => { void browse(initial || ""); });

  async function browse(nextPath) {
    const request = ++requestId;
    path = nextPath;
    folders = [];
    filter = "";
    error = null;
    loaded = false;
    loading = true;
    try {
      const entries = await client.listFolders(nextPath);
      if (request !== requestId) return;
      folders = [...entries].sort((a, b) => a.name.localeCompare(b.name, locale(), { sensitivity: "base" }));
      loaded = true;
      await tick();
      if (breadcrumbNav) breadcrumbNav.scrollLeft = breadcrumbNav.scrollWidth;
    } catch (failure) {
      if (request !== requestId) return;
      if (failure?.tag === "missing_scope") {
        error = { kind: "scope", scope: failure.requiredScope || "files.metadata.read" };
      } else if (failure?.tag === "expired" || failure?.status === 401) {
        onexpired?.(failure);
        return;
      } else error = failure?.tag === "not_found"
          ? { kind: "missing" }
          : { kind: "failed" };
    } finally {
      if (request === requestId) loading = false;
    }
  }

  function choose() {
    // The top of the account would offer all of it to the project.
    if (!path || !loaded || loading || error) return;
    onchoose?.(path);
  }

  function close() {
    requestId++;
    open = false;
    oncancel?.();
  }
</script>

<Modal bind:open title={m.dropbox_choose_folder()} compact onclose={close}
  confirm={{ label: m.dropbox_use_folder(), disabled: busy || !path || !loaded || loading || Boolean(error), onclick: choose, oncancel: close }}>
  <div class="picker-body">
    <nav class="breadcrumbs" bind:this={breadcrumbNav} aria-label={m.dropbox_folder_label()}>
      {#each breadcrumbs as crumb, index (crumb.path)}
        {#if index}<Icon name="chevron-right" />{/if}
        <button type="button" class={{ current: index === breadcrumbs.length - 1 }}
          data-tip={crumb.path || m.dropbox_folder_root()} aria-current={index === breadcrumbs.length - 1 ? "location" : undefined}
          onclick={() => browse(crumb.path)}>{crumb.label}</button>
      {/each}
    </nav>

    {#if folders.length > 8 && loaded && !error}
      <label class="folder-filter">
        <Icon name="search" />
        <input class="input" type="search" bind:value={filter} placeholder={m.dropbox_filter_folders()} aria-label={m.dropbox_filter_folders()} />
      </label>
    {/if}

    {#if loading}
      <p class="picker-state" aria-live="polite">{m.common_loading()}</p>
    {:else if error?.kind === "scope"}
      <p class="picker-state" role="alert">{m.dropbox_folder_scope_error({ scope: error.scope })}</p>
    {:else if error?.kind === "missing"}
      <p class="picker-state" role="alert">{m.dropbox_missing()}</p>
    {:else if error}
      <p class="picker-state" role="alert">{m.dropbox_folder_failed()}</p>
      <button class="btn btn-sm lp-control-tonal self-center" type="button" onclick={() => browse(path)}>{m.common_retry()}</button>
    {:else if !folders.length}
      <p class="picker-state">{m.dropbox_folder_empty()}</p>
    {:else if !visibleFolders.length}
      <p class="picker-state">{m.dropbox_no_matches()}</p>
    {:else}
      <ul class="folder-list" aria-label={m.dropbox_choose_folder()}>
        {#each visibleFolders as item (item.path)}
          <li><button type="button" class="folder-row explorer-row" data-tip={item.path} onclick={() => browse(item.path)}>
            <Icon name="folder" /><span class="explorer-name">{item.name}</span><Icon name="chevron-right" />
          </button></li>
        {/each}
      </ul>
    {/if}
  </div>
</Modal>

<style>
  .picker-body { display: flex; min-height: 0; flex: 1 1 auto; flex-direction: column; gap: calc(var(--spacing) * 2); }
  .breadcrumbs { display: flex; flex: none; min-width: 0; align-items: center; gap: var(--spacing); overflow-x: auto; scrollbar-width: thin; }
  .breadcrumbs button { flex: none; max-width: 100%; overflow: hidden; border: 0; border-radius: var(--radius-base); padding: var(--spacing); background: transparent; color: var(--color-text-secondary); text-overflow: ellipsis; white-space: nowrap; }
  .breadcrumbs button:hover, .breadcrumbs button:focus-visible { background: var(--color-row-hover); color: var(--color-text); }
  .breadcrumbs button.current { color: var(--color-text); font-weight: var(--panel-title-weight); }
  .breadcrumbs :global(svg) { flex: none; width: calc(var(--spacing) * 4); height: calc(var(--spacing) * 4); color: var(--color-text-secondary); }
  .folder-filter { display: flex; flex: none; align-items: center; gap: calc(var(--spacing) * 2); color: var(--color-text-secondary); }
  .folder-filter :global(svg) { flex: none; width: calc(var(--spacing) * 4); height: calc(var(--spacing) * 4); }
  .folder-filter input { min-width: 0; flex: 1; }
  .folder-list { display: block; min-height: 0; flex: 1 1 auto; overflow: auto; margin: 0; padding: 0; list-style: none; }
  .folder-row { border-radius: var(--radius-base); color: var(--color-text); }
  .folder-row:hover, .folder-row:focus-visible { background: var(--color-row-hover); }
  .folder-row :global(svg) { color: var(--color-text-secondary); }
  .picker-state { padding-block: var(--panel-section-gap); margin: auto; color: var(--color-text-secondary); text-align: center; }
</style>
