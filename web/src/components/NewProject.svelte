<script>
  import { tick, untrack } from "svelte";
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import { m } from "../lib/paraglide/messages.js";
  // The New project page: three ways to begin, one name. Blank starts from an
  // empty document in the chosen format, From Template starts from a catalog,
  // Upload Files from what the person already has. The desktop app adds a
  // fourth, From a Link, which opens a project someone shared rather than
  // creating one. Nothing here creates a
  // project until Create project is pressed; switching tabs and picking a
  // template only change what the button would make.
  //
  // All state lives in this file, not in the tabs, because a tab that is not
  // showing is not in the page and must still remember what was typed in it.
  import Modal from "./Modal.svelte";
  import OmittedFilesDialog from "./OmittedFilesDialog.svelte";
  import IconButton from "./IconButton.svelte";
  import * as localBridge from "../lib/desktop/client.js";
  import { SHELL_HEADERS, upload, checkUploadCapacity } from "../lib/api.js";
  import { storageBytes } from "../lib/quota-preferences.js";
  import { FORMATS, formatNamed, fillTemplate } from "../lib/starter.js";
  import { BUILT_IN, templateFiles } from "../lib/templates.js";
  import { droppedFiles } from "../lib/file-manager.js";
  import { belongsInRunDirectory } from "../lib/reader/run-directory.js";
  import { unzip } from "../lib/zip.js";
  import {
    catalog, browse, formatSummary, pickFormat, uniqueName,
    stage, settle, unstage, wrapperOf, finalPaths,
    tree, suggestName, bytes, projectedUploadBytes,
  } from "../lib/new-project.js";

  let {
    me = {},
    rules = {},
    templateRows = [],
    takenTitles = [],
    tab: initialTab = "blank",
    initialFormat = "",
    initialTemplate = "",
    ontab = undefined,
    oncancel = undefined,
    ondeletetemplate = undefined,
  } = $props();

  const FORMAT_KEY = "librepaper.template-format";
  const TABS = [
    { id: "blank", label: m.newproject_tab_blank() },
    { id: "template", label: m.newproject_tab_template() },
    { id: "upload", label: m.common_upload_files() },
    ...(localBridge.desktop() ? [{ id: "link", label: m.newproject_tab_link() }] : []),
  ];

  // A link from this server, share links included, opens here with its key.
  // Links are pasted rather than passed by the system, so a key never leaves the page.
  let linkInput = $state("");
  let linkError = $state("");
  function openLink(event) {
    event.preventDefault();
    linkError = "";
    let url;
    try { url = new URL(linkInput.trim(), location.href); } catch { linkError = m.newproject_link_not_link(); return; }
    if (url.origin !== location.origin) { linkError = m.newproject_link_paste_from({ host: location.host }); return; }
    location.assign(url.href);
  }

  function rememberedFormat() {
    try {
      const saved = localStorage.getItem(FORMAT_KEY) ?? "";
      return FORMATS.some((each) => each.id === saved) ? saved : "";
    } catch {
      return "";
    }
  }

  function remember(id) {
    try {
      localStorage.setItem(FORMAT_KEY, id);
    } catch {
      // Not remembering is a convenience lost, not an error.
    }
  }

  let tab = $state(untrack(() => (TABS.some((each) => each.id === initialTab) ? initialTab : "blank")));
  let name = $state("");
  // Once the person has typed in the name, no suggestion replaces it.
  let nameTouched = $state(false);
  let error = $state("");
  let busy = $state(false);
  let blankFormat = $state(untrack(() => (FORMATS.some((f) => f.id === initialFormat) ? initialFormat : rememberedFormat() || "latex")));
  // A page that opens on Blank has the name selected, so typing replaces the
  // suggestion. Moving to Blank later leaves focus on the tab strip.
  let focusedOnce = untrack(() => tab !== "blank");
  $effect(() => {
    if (tab !== "blank" || focusedOnce) return;
    focusedOnce = true;
    // After a tick, once the suggested name is in the field to be selected.
    void tick().then(() => {
      const input = /** @type {HTMLInputElement | null} */ (document.getElementById("new-project-name"));
      input?.focus();
      input?.select();
    });
  });

  function changeTab(id) {
    if (id === tab) return;
    tab = id;
    error = "";
    ontab?.(id);
  }

  /* ---------------------------------------------------------- template */

  let query = $state("");
  let formatFilter = $state("");
  let sort = $state("name-asc");
  let selectedId = $state(untrack(() => initialTemplate));
  // The format picked for each template, so going back to one finds it as left.
  // A template opened with a format (from the starter row) starts in that format.
  let chosenFormats = $state(untrack(() => (
    initialTemplate && FORMATS.some((each) => each.id === initialFormat) ? { [initialTemplate]: initialFormat } : {}
  )));

  const templates = $derived(catalog(BUILT_IN, templateRows));
  const shown = $derived(browse(templates, { query, format: formatFilter, sort }));
  const selected = $derived(shown.find((each) => each.id === selectedId) ?? null);
  const templateFormat = $derived(selected
    ? pickFormat(selected, { chosen: chosenFormats[selected.id] ?? "", filter: formatFilter, preferred: rememberedFormat() })
    : "");

  // A template that a search or filter hides is no longer the choice.
  $effect(() => {
    if (selectedId && !shown.some((each) => each.id === selectedId)) selectedId = "";
  });

  function clearFilters() {
    query = "";
    formatFilter = "";
  }

  const countText = $derived(m.common_template_count({ count: shown.length }));

  /* ------------------------------------------------------------ details */

  let detail = $state(null);
  let detailOpen = $state(false);
  let detailPaths = $state([]);
  const detailFormat = $derived(detail
    ? pickFormat(detail, { chosen: chosenFormats[detail.id] ?? "", filter: formatFilter, preferred: rememberedFormat() })
    : "");

  function showDetail(template) {
    detail = template;
    detailOpen = true;
  }

  // The file list is read only when the dialog is open, so the catalog itself
  // never loads a template's files.
  $effect(() => {
    const template = detailOpen ? detail : null;
    const format = detailFormat;
    detailPaths = [];
    if (!template || template.custom || !format) return;
    let stale = false;
    templateFiles(template.id, format)
      .then((files) => { if (!stale) detailPaths = files.map((file) => file.path).sort(); })
      .catch(() => {});
    return () => { stale = true; };
  });

  /* ------------------------------------------------------------- upload */

  // Entries are { path, file, source }; see lib/new-project.js.
  let staged = $state.raw([]);
  let conflicts = $state.raw([]);
  let unsupported = $state.raw([]);
  let problems = $state.raw([]);
  let notes = $state.raw([]);
  // Set when an archive held a script or data file, which belongs in the Run directory.
  let archiveLocal = $state(false);
  // The files an archive left out, listed once the whole add is staged.
  let omitted = $state.raw([]);
  let omittedOpen = $state(false);
  let reading = $state(false);
  let strip = $state(true);
  let progress = $state({ loaded: 0, total: 0 });
  let filesInput = $state(null);
  let folderInput = $state(null);
  const canBrowseFolder = "webkitdirectory" in HTMLInputElement.prototype;

  const archives = $derived([...new Set(staged.map((entry) => entry.source).filter(Boolean))]);
  const wrapper = $derived(wrapperOf(staged));
  const paths = $derived(finalPaths(staged, strip && wrapper !== ""));
  const hasDocument = $derived(paths.some((path) => (rules?.extensions || []).some((ext) => path.toLowerCase().endsWith(ext.toLowerCase()))));
  const localHint = $derived(archiveLocal || unsupported.some(belongsInRunDirectory));
  const totalSize = $derived(staged.reduce((sum, entry) => sum + entry.file.size, 0));
  const stagedTree = $derived(tree(staged.map((entry, index) => ({ path: paths[index], size: entry.file.size }))));
  const stagedPath = $derived(new Map(paths.map((path, index) => [path, staged[index].path])));
  // A folder in the tree is named by its shown path; the staged one carries
  // the wrapper back when it was stripped.
  const stagedFolder = (path) => (strip && wrapper ? `${wrapper}/${path}` : path);

  function resetStaging() {
    error = "";
    staged = [];
    conflicts = [];
    unsupported = [];
    problems = [];
    notes = [];
    archiveLocal = false;
    omitted = [];
    strip = true;
  }

  // Zip files become the files inside them, labelled with the archive's name;
  // everything else is staged as it came.
  async function addItems(items) {
    if (!items.length) return;
    reading = true;
    error = "";
    try {
      const incoming = [];
      const fresh = { notes: [], problems: [] };
      const omittedNow = [];
      for (const item of items) {
        if (!/\.zip$/i.test(item.path)) {
          incoming.push({ path: item.path, file: item.file, source: "" });
          continue;
        }
        const source = item.path.split("/").at(-1);
        // Only an archive needs the upload module, which reads the project's
        // opening file. A page that only drops plain files never loads it.
        const { expandArchives } = await import("../lib/project-upload.js");
        try {
          const opened = await expandArchives([item], rules, unzip);
          for (const entry of opened.files) incoming.push({ path: entry.path, file: entry.file, source });
          omittedNow.push(...opened.omitted);
          if (opened.omitted.length) {
            const count = opened.omitted.length;
            fresh.notes.push(m.newproject_skipped_files({ count, source }));
            if (opened.omitted.some(belongsInRunDirectory)) archiveLocal = true;
          }
          for (const root of opened.roots ?? []) {
            if (root) fresh.notes.push(m.newproject_archive_root_removed({ root }));
          }
        } catch (failure) {
          fresh.problems.push(m.newproject_archive_problem({ source, message: failure?.message || m.newproject_archive_unreadable() }));
        }
      }
      const result = stage(staged, incoming, rules);
      staged = result.staged;
      conflicts = [...conflicts, ...result.conflicts];
      unsupported = [...new Set([...unsupported, ...result.skipped])];
      problems = [...problems, ...fresh.problems, ...result.errors];
      notes = [...notes, ...fresh.notes];
      if (omittedNow.length) {
        omitted = omittedNow;
        omittedOpen = true;
      }
    } catch (failure) {
      problems = [...problems, failure?.message || m.newproject_files_not_added()];
    } finally {
      reading = false;
    }
  }

  function picked(event) {
    const input = event.currentTarget;
    const items = [...input.files].map((file) => ({ file, path: file.webkitRelativePath || file.name }));
    input.value = "";
    void addItems(items);
  }

  function settleConflicts(choice) {
    error = "";
    staged = settle(staged, conflicts, choice);
    conflicts = [];
  }

  /* ------------------------------------------------------ the name field */

  const suggestion = $derived.by(() => {
    const fresh = uniqueName(takenTitles);
    if (tab === "template") return selected ? uniqueName(takenTitles, selected.name) : fresh;
    if (tab === "upload") return suggestName(staged, { archives }) || fresh;
    return fresh;
  });
  $effect(() => {
    if (nameTouched) return;
    name = suggestion;
    // A suggestion that changes under the selected name (the project list
    // arrived late) stays selected, so typing still replaces it.
    void tick().then(() => {
      const input = /** @type {HTMLInputElement | null} */ (document.getElementById("new-project-name"));
      if (input && document.activeElement === input && !nameTouched) input.select();
    });
  });

  /* ------------------------------------------------------------- create */

  function refuse(message, focusId = "") {
    error = message;
    if (focusId) document.getElementById(focusId)?.focus();
  }

  async function finish(response, editing) {
    if (!response.ok) {
      error = (await response.json().catch(() => ({}))).error || m.newproject_create_failed();
      return false;
    }
    const doc = await response.json();
    // Straight into the project: the point of making one is to work in it.
    // A new blank or template project opens in the source editor on phones.
    if (editing) {
      const url = new URL(doc.url, location.href);
      url.searchParams.set("edit", "1");
      location.href = url.href;
    } else {
      location.href = doc.url;
    }
    return true;
  }

  // The same multipart publish a directory uses. The server names the format
  // from the opening file's extension.
  async function publishBuiltIn(id, format, title) {
    const files = fillTemplate(await templateFiles(id, format), format, { title, author: me.name });
    const form = new FormData();
    for (const file of files) form.append("file", new Blob([file.text], { type: "text/plain" }), file.path);
    form.append("title", title);
    return upload(form);
  }

  async function create(event) {
    event.preventDefault();
    if (busy) return;
    // The tab pressed, not whichever one is showing when the request returns.
    const from = tab;
    const title = name.trim();
    if (!title) return refuse(m.common_give_project_name(), "new-project-name");
    if (from === "template" && !selected) return refuse(m.newproject_template_required());
    if (from === "upload" && !hasDocument) return refuse(m.newproject_document_required());
    busy = true;
    error = "";
    let navigated = false;
    try {
      let response;
      if (from === "blank") {
        remember(blankFormat);
        response = await publishBuiltIn("blank", blankFormat, title);
      } else if (from === "template") {
        if (selected.custom) {
          response = await fetch(`/api/documents/${selected.id}/fork`, {
            method: "POST",
            headers: { ...SHELL_HEADERS, "Content-Type": "application/json" },
            body: JSON.stringify({ title }),
          });
        } else {
          remember(templateFormat);
          response = await publishBuiltIn(selected.id, templateFormat, title);
        }
      } else {
        const entries = staged.map((entry, index) => ({ ...entry, finalPath: paths[index] }));
        const initialBytes = totalSize;
        let quota = await checkUploadCapacity("/api/account/upload-check", { bytes: initialBytes });
        if (!quota.fits) {
          const projected = await projectedUploadBytes(entries, rules);
          if (projected < initialBytes) quota = await checkUploadCapacity("/api/account/upload-check", { bytes: projected });
          if (!quota.fits) {
            error = quota.scope === "deployment"
              ? m.common_server_storage_full()
              : m.newproject_storage_exceeded({ size: storageBytes(projected), remaining: storageBytes(quota.remainingBytes) });
            return;
          }
        }
        const form = new FormData();
        entries.forEach((entry) => form.append("file", entry.file, entry.finalPath));
        form.append("title", title);
        progress = { loaded: 0, total: 0 };
        response = await upload(form, { onprogress: (loaded, total) => (progress = { loaded, total }) });
      }
      navigated = await finish(response, from !== "upload");
    } catch (failure) {
      error = failure?.message || m.newproject_create_failed();
    } finally {
      if (!navigated) busy = false;
    }
  }

  /* ----------------------------------------------- dropping onto the page */

  let overlay = $state(false);

  // Files dragged in from the desktop, anywhere on the page. Other drags (text,
  // links, things from within the page) are not ours and are ignored.
  $effect(() => {
    const withFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
    // Enter and leave fire for every element the pointer crosses; counting
    // them keeps the overlay from flickering as it moves over children.
    let depth = 0;
    const enter = (event) => {
      if (!withFiles(event)) return;
      event.preventDefault();
      depth += 1;
      overlay = true;
    };
    const over = (event) => {
      if (!withFiles(event)) return;
      event.preventDefault();
      overlay = true;
    };
    const leave = (event) => {
      if (!withFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay = false;
    };
    const drop = (event) => {
      if (!withFiles(event)) return;
      // Always, so the browser never navigates to the dropped file.
      event.preventDefault();
      depth = 0;
      overlay = false;
      // The browser releases the drag data once this handler returns, so the
      // entries are captured before anything is awaited.
      const captured = droppedFiles(event.dataTransfer);
      changeTab("upload");
      captured.then((result) => addItems(result.files)).catch(() => {
        problems = [...problems, m.newproject_drop_failed()];
      });
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  });
</script>

<section id="new-project" class="new-project">
  <header class="np-head">
    <h1>{m.common_new_project()}</h1>
    <button type="button" class="btn btn-sm new-project-cancel lp-control-tonal-brand" onclick={() => oncancel?.()}>{m.common_cancel()}</button>
  </header>

  <Tabs value={tab} onValueChange={(event) => changeTab(event.value)}
        ids={{ trigger: (one) => `new-project-tab-${one}`, content: (one) => `new-project-pane-${one}` }}>
    <Tabs.List class="np-tabs" aria-label={m.newproject_tabs_label()}>
      {#each TABS as one (one.id)}
        <Tabs.Trigger value={one.id}>{one.label}</Tabs.Trigger>
      {/each}
    </Tabs.List>

    <Tabs.Content value="blank">
      {#if tab === "blank"}
        <form id="new-project-form" class="np-form" onsubmit={create}>
          {@render nameField()}
          <label class="np-field" for="new-project-blank-format">
            <span class="np-label">{m.newproject_format_label()}</span>
            <select id="new-project-blank-format" class="select" bind:value={blankFormat}>
              {#each FORMATS as format}<option value={format.id}>{format.name}</option>{/each}
            </select>
          </label>
          {@render problem()}
          <div class="np-actions">
            <button type="submit" class="btn btn-sm new-project-create lp-control-brand" disabled={busy}>{busy ? m.newproject_creating() : m.newproject_create()}</button>
          </div>
        </form>
      {/if}
    </Tabs.Content>

    <Tabs.Content value="template">
      {#if tab === "template"}
        {@render templatePicker()}
      {/if}
    </Tabs.Content>

    <Tabs.Content value="upload">
      {#if tab === "upload"}
        {@render uploader()}
      {/if}
    </Tabs.Content>

    <Tabs.Content value="link">
      {#if tab === "link"}
        <form class="np-form open-link" onsubmit={openLink}>
          <p class="np-muted">{m.newproject_link_intro()}</p>
          <input class="input input-sm" type="url" placeholder={m.newproject_link_placeholder()} aria-label={m.newproject_link_label()} bind:value={linkInput} />
          <div class="np-actions">
            <button type="submit" class="btn btn-sm lp-control-brand">{m.common_open()}</button>
          </div>
          {#if linkError}<p class="open-link-error" role="alert">{linkError}</p>{/if}
        </form>
      {/if}
    </Tabs.Content>
  </Tabs>
</section>

{#if overlay}
  <div class="drop-overlay" aria-hidden="true"><p>{m.newproject_drop_overlay()}</p></div>
{/if}

<OmittedFilesDialog bind:open={omittedOpen} files={omitted} />

<Modal bind:open={detailOpen} title={detail?.name ?? m.common_template()} wide>
  {#snippet children()}
    {#if detail}
      <div class="np-detail">
        {#if detail.description}<p>{detail.description}</p>{/if}
        <p class="np-muted">{m.newproject_detail_formats({ formats: detail.formats.map((id) => formatNamed(id).name).join(", ") })}</p>
        {#if detail.custom}
          <div class="np-detail-actions">
            <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => (location.href = detail.url)}>{m.newproject_open_template()}</button>
            <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => { const gone = detail; detailOpen = false; ondeletetemplate?.(gone); }}>{m.common_move_to_trash()}</button>
          </div>
        {:else if detailPaths.length}
          <p class="np-muted">{m.newproject_detail_files({ format: formatNamed(detailFormat).name })}</p>
          <ul class="np-detail-files">
            {#each detailPaths as path}<li>{path}</li>{/each}
          </ul>
        {/if}
      </div>
    {/if}
  {/snippet}
</Modal>

{#snippet nameField()}
  <label class="np-field np-grow" for="new-project-name">
    <span class="np-label">{m.newproject_name_label()}</span>
    <input id="new-project-name" class="input" autocomplete="off" bind:value={name}
           oninput={() => (nameTouched = true)} />
  </label>
{/snippet}

{#snippet problem()}
  {#if error}<p class="new-project-error lp-text-error text-sm" role="alert">{error}</p>{/if}
{/snippet}

{#snippet templatePicker()}
  <div class="np-toolbar">
    <label class="np-field np-search" for="template-search">
      <span class="np-label">{m.newproject_search_label()}</span>
      <input id="template-search" class="input" type="search" placeholder={m.newproject_search_placeholder()} bind:value={query} />
    </label>
    <label class="np-field" for="template-format">
      <span class="np-label">{m.newproject_format_label()}</span>
      <select id="template-format" class="select" bind:value={formatFilter}>
        <option value="">{m.newproject_all_formats()}</option>
        {#each FORMATS as format}<option value={format.id}>{format.name}</option>{/each}
      </select>
    </label>
    <label class="np-field" for="template-sort">
      <span class="np-label">{m.common_sort()}</span>
      <select id="template-sort" class="select" bind:value={sort}>
        <option value="name-asc">{m.newproject_sort_name_asc()}</option>
        <option value="name-desc">{m.newproject_sort_name_desc()}</option>
      </select>
    </label>
    <p class="template-count np-muted" aria-live="polite">{countText}</p>
  </div>

  {#if shown.length}
    <table class="template-table">
      <thead>
        <tr>
          <th class="col-pick"><span class="sr-only">{m.newproject_choose()}</span></th>
          <th class="col-name">{m.common_name()}</th>
          <th class="col-say">{m.newproject_col_description()}</th>
          <th class="col-formats">{m.newproject_col_formats()}</th>
          <th class="col-info"><span class="sr-only">{m.common_details()}</span></th>
        </tr>
      </thead>
      <tbody>
        {#each shown as template (template.id)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -- the radio in the row is the keyboard path; the row is the larger target -->
          <tr data-template={template.id} class={{ selected: selectedId === template.id }} onclick={() => (selectedId = template.id)}>
            <td class="col-pick">
              <input type="radio" name="template" value={template.id} aria-label={m.newproject_choose_template({ name: template.name })}
                     checked={selectedId === template.id} onchange={() => (selectedId = template.id)} />
            </td>
            <td class="col-name">{template.name}</td>
            <td class="col-say" data-tip-wait="long" data-tip={template.description}>{template.description || (template.custom ? m.newproject_custom_template() : "")}</td>
            <td class="col-formats">{formatSummary(template.formats)}</td>
            <td class="col-info">
              <button type="button" class="template-info" aria-label={m.newproject_details_for({ name: template.name })}
                      onclick={(event) => { event.stopPropagation(); showDetail(template); }}>
                <span aria-hidden="true">i</span>
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <div class="np-empty">
      <p class="template-empty">{m.newproject_no_match()}</p>
      <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={clearFilters}>{m.newproject_clear_filters()}</button>
    </div>
  {/if}

  {#if selected}
    <form id="new-project-form" class="np-create" onsubmit={create}>
      <p class="np-muted np-selected">{m.newproject_selected({ name: selected.name })}</p>
      {@render nameField()}
      {#if !selected.custom}
        <label class="np-field" for="new-project-format">
          <span class="np-label">{m.newproject_format_label()}</span>
          <select id="new-project-format" class="select" value={templateFormat}
                  onchange={(event) => (chosenFormats = { ...chosenFormats, [selected.id]: event.currentTarget.value })}>
            {#each selected.formats as id}<option value={id}>{formatNamed(id).name}</option>{/each}
          </select>
        </label>
      {/if}
      <button type="submit" class="btn btn-sm new-project-create lp-control-brand" disabled={busy}>{busy ? m.newproject_creating() : m.newproject_create()}</button>
      {@render problem()}
    </form>
  {:else}
    {@render problem()}
  {/if}
{/snippet}

{#snippet browseButtons()}
  <button type="button" class="btn btn-sm upload-browse-files lp-control-tonal-brand" onclick={() => filesInput?.click()}>{m.newproject_browse_files()}</button>
  {#if canBrowseFolder}
    <button type="button" class="btn btn-sm upload-browse-folder lp-control-tonal-brand" onclick={() => folderInput?.click()}>{m.newproject_browse_folder()}</button>
  {/if}
{/snippet}

{#snippet treeNode(node)}
  {#if node.children}
    <div class="upload-folder">
      <div class="upload-folder-name">
        {node.name} <span class="np-muted">{m.newproject_folder_files({ count: node.count })}</span>
        <IconButton icon="x" label={m.newproject_remove_folder({ path: node.path })} tone="plain" size="btn-icon-sm"
                    onclick={() => { staged = unstage(staged, stagedFolder(node.path)); error = ""; }} />
      </div>
      <ul>
        {#each node.children as child (child.path)}<li>{@render treeNode(child)}</li>{/each}
      </ul>
    </div>
  {:else}
    <div class="upload-file">
      <span class="upload-file-name">{node.name}</span>
      <span class="np-muted">{bytes(node.size)}</span>
      <IconButton icon="x" label={m.newproject_remove_file({ path: node.path })} tone="plain" size="btn-icon-sm"
                  onclick={() => { staged = unstage(staged, stagedPath.get(node.path) ?? node.path); error = ""; }} />
    </div>
  {/if}
{/snippet}

{#snippet uploader()}
  <input id="upload-files" type="file" multiple hidden onchange={picked} bind:this={filesInput} />
  <input id="upload-folder" type="file" webkitdirectory hidden onchange={picked} bind:this={folderInput} />

  {#if !staged.length}
    <div class="upload-drop">
      <p>{m.newproject_drop_here()}</p>
      <div class="np-row">{@render browseButtons()}</div>
    </div>
  {:else}
    <div class="upload-more">
      <span>{m.newproject_add_more()}</span>
      <div class="np-row">{@render browseButtons()}</div>
    </div>
  {/if}

  {#if reading}<p class="np-muted" role="status">{m.newproject_reading()}</p>{/if}

  {#if conflicts.length}
    <div class="np-conflicts" role="group" aria-label={m.newproject_conflicts_group()}>
      <p>{m.newproject_conflicts({ count: conflicts.length, paths: conflicts.map((one) => one.path).join(", ") })}</p>
      <div class="np-row">
        <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => settleConflicts("replace")}>{m.common_replace()}</button>
        <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => settleConflicts("keep-both")}>{m.common_keep_both()}</button>
        <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => settleConflicts("skip")}>{m.common_skip()}</button>
      </div>
    </div>
  {/if}
  {#if unsupported.length}
    <p class="np-muted">{m.newproject_unsupported({ names: unsupported.join(", ") })}</p>
  {/if}
  {#if localHint}<p class="np-muted">{m.common_scripts_stay_local()}</p>{/if}
  {#each notes as note}<p class="np-muted">{note}</p>{/each}
  {#each problems as one}<p class="new-project-error lp-text-error text-sm" role="alert">{one}</p>{/each}

  {#if staged.length}
    <form id="new-project-form" class="np-preview" onsubmit={create}>
      <div class="np-form">
        {@render nameField()}
      </div>

      <p class="np-muted">
        {m.newproject_staged_summary({ count: staged.length, size: bytes(totalSize) })}
        {#if archives.length} {m.newproject_staged_from({ archives: archives.join(", ") })}{/if}
      </p>

      {#if wrapper}
        <label class="np-check">
          <input id="upload-strip" type="checkbox" bind:checked={strip} />
          <span>{m.newproject_strip_label({ wrapper })}</span>
        </label>
      {/if}

      <div class="np-treehead">
        <span class="np-label">{m.common_files()}</span>
        <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={resetStaging}>{m.newproject_clear_all()}</button>
      </div>
      <ul class="upload-tree">
        {#each stagedTree as node (node.path)}<li>{@render treeNode(node)}</li>{/each}
      </ul>

      {#if !hasDocument}
        <p class="new-project-error lp-text-error text-sm" role="alert">{m.newproject_document_required()}</p>
      {/if}
      {@render problem()}

      {#if busy}
        <div class="np-progress">
          <progress class="upload-progress" value={progress.loaded} max={progress.total || 1}></progress>
          <p class="np-muted" aria-live="polite">{m.newproject_uploading({ loaded: bytes(progress.loaded), total: bytes(progress.total || totalSize) })}</p>
        </div>
      {/if}

      <div class="np-actions">
        <button type="submit" class="btn btn-sm new-project-create lp-control-brand" disabled={busy || !hasDocument}>{busy ? m.newproject_creating() : m.newproject_create()}</button>
      </div>
    </form>
  {/if}
{/snippet}

<style>
  .new-project { max-width: 1440px; margin-inline: auto; padding: calc(var(--spacing) * 8); display: flex; flex-direction: column; gap: calc(var(--spacing) * 4); }
  .np-head { display: flex; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 3); }
  .np-head h1 { font-size: var(--text-2xl); font-weight: 600; margin: 0; }
  .np-muted { color: var(--color-text-secondary); font-size: var(--text-sm); margin: 0; }

  /* An underline in the brand colour and nothing else, as in the panels. */
  :global(.np-tabs) { display: flex; gap: calc(var(--spacing) * 6); border-bottom: 1px solid var(--color-border-strong); margin-bottom: calc(var(--spacing) * 5); }
  :global(.np-tabs > [role="tab"]) { padding: calc(var(--spacing) * 2) calc(var(--spacing)); cursor: pointer; color: var(--color-text-secondary); border-bottom: 2px solid transparent; margin-bottom: -1px; }
  :global(.np-tabs > [role="tab"][data-selected]) { color: var(--color-link); border-color: var(--color-link); }
  :global(.np-tabs > [role="tab"]:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: 2px; }

  .np-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: calc(var(--spacing) * 4); max-width: 48rem; }
  .np-field { display: flex; flex-direction: column; gap: calc(var(--spacing)); min-width: 0; }
  .np-grow { flex: 1 1 16rem; }
  .np-label { font-size: var(--text-sm); color: var(--color-text-secondary); }
  .np-actions { display: flex; justify-content: flex-end; }
  .np-preview .np-actions { width: 100%; }
  .open-link p { flex-basis: 100%; }
  .open-link input { flex: 1; min-width: 12rem; max-width: 32rem; }
  .open-link-error { color: var(--color-error-text); font-size: var(--text-sm); }
  .np-form :global(.new-project-error) { flex-basis: 100%; order: 1; margin: 0; }
  .np-row { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 2); }

  .np-toolbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: calc(var(--spacing) * 3); margin-bottom: calc(var(--spacing) * 3); }
  .np-search { flex: 1 1 18rem; max-width: 28rem; }
  .template-count { margin-left: auto; align-self: center; }

  .template-table { width: 100%; table-layout: fixed; border-collapse: collapse; }
  .template-table th { text-align: left; font-size: var(--text-xs); text-transform: uppercase; letter-spacing: .04em; color: var(--color-text-secondary); font-weight: 600; padding: calc(var(--spacing) * 2); }
  .template-table td { height: 3rem; padding: 0 calc(var(--spacing) * 2); border-top: 1px solid var(--color-border-strong); vertical-align: middle; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .template-table tbody tr { cursor: pointer; }
  .template-table tbody tr:hover { background: var(--color-row-hover); }
  .template-table tbody tr.selected { background: var(--color-row-selected); }
  .col-pick { width: 2.5rem; }
  .col-info { width: 3rem; text-align: right; }
  .col-name { width: 24%; font-weight: 500; }
  .col-say { width: 50%; color: var(--color-text-secondary); }
  .col-formats { font-size: var(--text-sm); color: var(--color-text-secondary); }
  .col-pick input { margin: 0; cursor: pointer; accent-color: var(--color-focus); }
  .col-pick input:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
  .template-info { display: inline-grid; place-items: center; width: 1.5rem; height: 1.5rem; border: 1px solid var(--color-border); border-radius: 50%; background: transparent; color: var(--color-text-secondary); font-size: var(--text-xs); font-style: italic; font-weight: 600; cursor: pointer; }
  .template-info:hover { background: var(--color-row-hover); }
  .template-info:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }

  .np-empty { display: flex; flex-direction: column; align-items: flex-start; gap: calc(var(--spacing) * 3); padding-block: calc(var(--spacing) * 6); }
  .template-empty { margin: 0; color: var(--color-text-secondary); }

  /* Stays in reach on a long catalog without covering any row: it sits in the
     flow after the table and only sticks once the table runs past the window. */
  .np-create { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; align-items: flex-end; gap: calc(var(--spacing) * 4); padding-block: calc(var(--spacing) * 3); background: var(--color-shell); border-top: 1px solid var(--color-border-strong); }
  .np-selected { align-self: center; }
  .np-create :global(.new-project-create) { margin-left: auto; }
  .np-create :global(.new-project-error) { flex-basis: 100%; margin: 0; }

  .np-detail { display: flex; flex-direction: column; gap: calc(var(--spacing) * 2); }
  .np-detail p { margin: 0; }
  .np-detail-actions { display: flex; gap: calc(var(--spacing) * 2); }
  .np-detail-files { margin: 0; padding-left: calc(var(--spacing) * 5); font-size: var(--text-sm); list-style: disc; }

  .upload-drop { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: calc(var(--spacing) * 4); min-height: 14rem; padding: calc(var(--spacing) * 6); border: 2px dashed var(--color-border); border-radius: 12px; text-align: center; }
  .upload-drop p { margin: 0; font-size: var(--text-lg); }
  .upload-more { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: calc(var(--spacing) * 3); padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4); border: 1px dashed var(--color-border); border-radius: 8px; }
  .np-conflicts { display: flex; flex-direction: column; gap: calc(var(--spacing) * 2); margin-top: calc(var(--spacing) * 3); }
  .np-conflicts p { margin: 0; font-size: var(--text-sm); overflow-wrap: anywhere; }
  .np-preview { display: flex; flex-direction: column; gap: calc(var(--spacing) * 3); margin-top: calc(var(--spacing) * 4); }
  .np-check { display: flex; align-items: center; gap: calc(var(--spacing) * 2); font-size: var(--text-sm); }
  .np-treehead { display: flex; align-items: center; justify-content: space-between; }

  .upload-tree, .upload-tree ul { list-style: none; margin: 0; padding: 0; }
  .upload-tree ul { padding-left: calc(var(--spacing) * 4); }
  .upload-tree .upload-folder-name { display: flex; align-items: center; gap: var(--spacing); padding-block: calc(var(--spacing)); font-weight: 500; }
  .upload-file { display: flex; align-items: center; gap: calc(var(--spacing) * 3); min-height: 2rem; border-top: 1px solid var(--color-border-strong); }
  .upload-file-name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .upload-progress { width: 100%; accent-color: var(--color-focus); }
  .np-progress { display: flex; flex-direction: column; gap: calc(var(--spacing)); }

  .drop-overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: color-mix(in srgb, var(--color-shell) 85%, transparent); border: 3px dashed var(--color-brand); pointer-events: none; }
  .drop-overlay p { margin: 0; font-size: var(--text-xl); font-weight: 600; }

  @media (max-width: 767px) {
    .new-project { padding: calc(var(--spacing) * 4); }
    .np-search { flex-basis: 100%; max-width: none; }
    .np-toolbar .np-field:not(.np-search) { flex: 1 1 8rem; }
    .np-toolbar .np-field :global(.select) { width: 100%; }
    .template-count { margin-left: 0; width: 100%; }

    /* The same rows as a list: name over description over formats, so nothing
       needs a sideways scroll. */
    .template-table, .template-table tbody { display: block; }
    .template-table thead { display: none; }
    .template-table tbody tr { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "pick name info" "pick say info" "pick formats info"; column-gap: calc(var(--spacing) * 2); align-items: center; padding-block: calc(var(--spacing) * 2); border-top: 1px solid var(--color-border-strong); }
    .template-table td { display: block; width: auto; height: auto; padding: 0; border: 0; }
    .template-table .col-pick { grid-area: pick; width: auto; }
    .template-table .col-name { grid-area: name; width: auto; }
    .template-table .col-say { grid-area: say; width: auto; }
    .template-table .col-formats { grid-area: formats; width: auto; font-size: var(--text-xs); }
    .template-table .col-info { grid-area: info; width: auto; }

    .np-create { flex-direction: column; align-items: stretch; }
    .np-create :global(.new-project-create) { margin-left: 0; }
    .np-form { max-width: none; }
    .np-actions { justify-content: stretch; width: 100%; }
    .np-actions :global(.new-project-create) { width: 100%; }
  }
</style>
