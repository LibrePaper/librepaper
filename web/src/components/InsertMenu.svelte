<script>
  import { Menu } from "@skeletonlabs/skeleton-svelte";
  import { onDestroy, untrack } from "svelte";
  import MenubarMenu from "./MenubarMenu.svelte";
  import ExplorerMenu from "./ExplorerMenu.svelte";
  import Icon from "./Icon.svelte";
  import { menubar } from "../lib/menubar.svelte.js";
  import Modal from "./Modal.svelte";
  import { rankEntries, entryLabel } from "../lib/bibliography.js";
  import { m } from "../lib/paraglide/messages.js";
  import { FORMATS } from "../lib/starter.js";
  import { INSERT_ACTIONS, insertionAvailability, buildInsertion, gatherInsertEnvironments, gatherInsertTargets, insertEnvironmentFields } from "../lib/insert.js";

  /** @typedef {import("../lib/insert.js").InsertContext} InsertContext */
  /** @typedef {import("../lib/insert.js").InsertOptions} InsertOptions */
  /** @typedef {import("../lib/insert.js").InsertionDraft} InsertionDraft */
  /** @typedef {import("../lib/insert.js").InsertionResult} InsertionResult */
  /** @typedef {import("../lib/insert.js").FinalInsertion} FinalInsertion */
  /** @typedef {{key?: string; [field: string]: unknown}} InsertBibliographyEntry */
  /** @typedef {InsertBibliographyEntry & {zotero_item: string}} ZoteroEntry */
  /** @typedef {{doi: string, key: string, bibtex: string, title: string, authors: string[], year: number | "", type: string}} DoiEntry */
  /** @typedef {InsertContext & {bibliography?: InsertBibliographyEntry[] | {entries: InsertBibliographyEntry[]}; targetId?: string}} InsertMenuContext */
  /** @typedef {{
   * getContext?: () => InsertMenuContext | null;
   * oninsert?: (result: FinalInsertion, context: InsertMenuContext) => unknown;
   * onupload?: (file: File) => Promise<string>;
   * onpreview?: (path: string) => Promise<string | null | undefined>;
   * onpalette?: (id: "symbols" | "math") => void;
   * onfocus?: () => void;
   * oncancel?: (context: InsertMenuContext | null) => void;
   * onzoterosearch?: ((query: string) => Promise<ZoteroEntry[]>) | null;
   * onzoteroimport?: (items: ZoteroEntry[], bibPath: string | undefined, context: InsertMenuContext) => Promise<string[]>;
   * ondoilookup?: ((text: string) => Promise<DoiEntry>) | null;
   * ondoiimport?: (entries: DoiEntry[], bibPath: string | undefined, context: InsertMenuContext) => Promise<string[]>;
   * ontargets?: () => { files: string[], declared: boolean };
   * keys?: Record<string, string>;
   * disabled?: boolean;
   * demo?: boolean;
   * }} InsertMenuProps */
  /** @type {InsertMenuProps} */
  let { getContext, oninsert, onupload, onpreview, onpalette, onfocus, oncancel, onzoterosearch = null, onzoteroimport, ondoilookup = null, ondoiimport, ontargets, keys = {}, disabled = false, demo = false } = $props();

  /** @type {string | null} */
  let dialog = $state(null);
  let dialogOpen = $state(false);
  /** @type {InsertMenuContext | null} */
  let captured = $state(null);
  /** @type {InsertMenuContext | null} */
  let menuContext = $state(null);

  onDestroy(() => {
    clearTimeout(zoteroTimer);
    clearTimeout(doiTimer);
    if (menuContext) oncancel?.(menuContext);
    if (dialogOpen && captured && captured !== menuContext) oncancel?.(captured);
  });
  /** @type {InsertionDraft} */
  let draft = $state({});
  let query = $state("");
  let busy = $state(false);
  let error = $state("");
  let preview = $state(null);
  let dialogGeneration = 0;
  let source = $state(/** @type {"bibtex" | "zotero" | "doi"} */ ("bibtex"));
  const SOURCE_KEY = "librepaper.insert.citationSource";
  /** @returns {string} */
  function rememberedSource() {
    try { return localStorage.getItem(SOURCE_KEY) || ""; } catch { return ""; }
  }
  /** @param {string} value */
  function rememberSource(value) {
    try { localStorage.setItem(SOURCE_KEY, value); } catch { /* storage is a convenience */ }
  }
  const TARGET_KEY = "librepaper.insert.bibTarget";
  /** @returns {string} */
  function rememberedTarget() {
    try { return localStorage.getItem(TARGET_KEY) || ""; } catch { return ""; }
  }
  /** @type {string[]} */
  let bibFiles = $state([]);
  let bibTarget = $state("");
  /** @param {string} value */
  function chooseTarget(value) {
    bibTarget = value;
    try { localStorage.setItem(TARGET_KEY, value); } catch { /* storage is a convenience */ }
  }
  /** @type {DoiEntry[]} */
  let doiEntries = $state([]);
  /** @type {DoiEntry[]} */
  let doiSelected = $state([]);
  let doiLooking = $state(false);
  let doiError = $state("");
  let doiLookupCount = 0;
  let doiTimer = 0;
  /** @type {ZoteroEntry[]} */
  let zoteroEntries = $state([]);
  /** @type {ZoteroEntry[]} */
  let zoteroSelected = $state([]);
  let zoteroReady = $state(false);
  let zoteroError = $state("");
  let zoteroSearchCount = 0;
  let zoteroTimer = 0;

  /** @typedef {string | {label: string; ids: string[]}} InsertMenuEntry */
  // The common actions stay at the top. Everything else sits in a sub-menu
  // named after the section it used to head.
  /** @type {InsertMenuEntry[]} */
  const menuTree = [
    "figure", "table", "citation", "cross-reference", "footnote", "link", "heading",
    "inline-math", "display-math",
    { label: m.insertmenu_group_lists(), ids: ["bulleted-list", "numbered-list", "description-list"] },
    { label: m.insertmenu_group_theorems(), ids: ["theorem", "lemma", "proposition", "definition", "proof", "example", "remark"] },
    { label: m.insertmenu_group_blocks(), ids: ["quote", "quotation", "code-block"] },
    { label: m.common_document(), ids: ["abstract", "appendix", "toc", "bibliography", "label"] },
    { label: m.insertmenu_group_layout(), ids: ["page-break", "horizontal-rule", "columns", "custom-environment"] }
  ];

  /** @type {Record<string, InsertionDraft>} */
  const defaults = {
    heading: { text: "", level: "1", numbered: true, label: "" }, abstract: {}, appendix: {}, toc: {},
    figure: { path: "", caption: "", label: "", width: "" },
    table: { rows: 3, columns: 3, header: true, caption: "", label: "", alignment: "default" },
    citation: { keys: [], locator: "", style: "default" }, bibliography: { file: "" },
    "cross-reference": { target: "" }, label: { label: "" },
    "display-math": { numbered: true, label: "" },
    "code-block": { language: "" }, footnote: { text: "" }, link: { text: "", url: "" },
    theorem: { title: "", label: "" }, lemma: { title: "", label: "" }, proposition: { title: "", label: "" },
    definition: { title: "", label: "" }, proof: { title: "", label: "" }, example: { title: "", label: "" }, remark: { title: "", label: "" },
    columns: { columns: 2, gap: "" }, "custom-environment": { environment: "", title: "" }
  };

  const actionById = (id) => INSERT_ACTIONS.find((action) => action.id === id);
  /** @returns {InsertMenuContext} */
  function contextNow() { return menuContext || getContext?.() || { format: "markdown", path: "", text: "", selection: { from: 0, to: 0, text: "" } }; }
  function availability(id, context) { return insertionAvailability?.(id, context) || { enabled: true }; }
  function actionLabel(id) { return actionById(id)?.label || id; }
  function closeDialog() {
    const target = captured;
    clearTimeout(zoteroTimer);
    clearTimeout(doiTimer);
    dialogGeneration += 1;
    busy = false;
    dialogOpen = false;
    dialog = null;
    oncancel?.(target);
  }
  /** @returns {InsertionDraft} */
  function insertionOptions() { return { ...draft, title: draft.title || draft.text, src: draft.path, arguments: draft.argumentsText ? draft.argumentsText.split("\n") : [] }; }
  /** @param {unknown} cause @param {string} fallback @returns {string} */
  function errorMessage(cause, fallback) {
    return cause && typeof cause === "object" && "message" in cause ? String(cause.message) : fallback;
  }
  /** @param {string} id @param {InsertionDraft} options @param {InsertMenuContext} context @returns {InsertionResult} */
  function safeBuild(id, options, context) {
    // An empty figure dialog is not an error yet; the empty preview and the disabled Insert button say what is missing.
    if (id === "figure" && !options.src) { error = ""; return { text: "", notes: [], additionalEdits: [] }; }
    try { error = ""; return buildInsertion(id, options, context); }
    catch (cause) { const message = errorMessage(cause, m.insertmenu_insertion_invalid()); error = message; return { text: "", notes: [message], additionalEdits: [] }; }
  }
  /** @param {string} id */
  function startsDialog(id) {
    const context = contextNow();
    dialogGeneration += 1;
    const generation = dialogGeneration;
    captured = context;
    draft = { ...(defaults[id] || {}) };
    uploaded = [];
    query = "";
    error = "";
    source = "bibtex";
    zoteroEntries = [];
    zoteroSelected = [];
    zoteroReady = false;
    zoteroError = "";
    clearTimeout(zoteroTimer);
    clearTimeout(doiTimer);
    doiEntries = [];
    doiSelected = [];
    doiLooking = false;
    doiError = "";
    doiLookupCount += 1;
    const remembered = id === "citation" ? rememberedSource() : "";
    if (remembered === "doi" && ondoilookup) source = "doi";
    // Skeleton closes the menu after dispatching onSelect. Opening the modal
    // on the next task avoids that close event immediately dismissing it.
    setTimeout(() => {
      if (generation !== dialogGeneration) return;
      dialog = id;
      dialogOpen = true;
      preview = safeBuild(id, insertionOptions(), context);
      if (id === "citation" && onzoterosearch) void openZotero(generation, remembered);
    }, 0);
  }
  // The same context handling as the bar's menu opening, for the phone's
  // command list: the context of the last opening is released unless a dialog
  // took it, and a fresh one is read.
  function takeContext() {
    if (menuContext && !(dialogOpen && captured === menuContext)) oncancel?.(menuContext);
    menuContext = getContext?.() || null;
  }
  // The groups of the Insert menu as a flat list for the phone's command
  // view: the common actions, the two palettes, then one group per sub-menu.
  // An item that opens a dialog is marked with an ellipsis, as on the bar.
  export function mobileGroups() {
    takeContext();
    const item = (id) => {
      const state = availability(id, menuContext || {});
      return { id, label: `${actionLabel(id)}${actionById(id)?.dialog ? "…" : ""}`, disabled: !state.enabled, reason: state.reason || undefined };
    };
    const common = menuTree.filter((entry) => typeof entry === "string").map(item);
    return [
      { items: [...common, { id: "palette:symbols", label: m.insertmenu_symbols() }, { id: "palette:math", label: m.insertmenu_math() }] },
      ...menuTree.filter((entry) => typeof entry !== "string").map((entry) => ({ label: entry.label, items: entry.ids.map(item) })),
    ];
  }
  // The phone's command view closed without a choice: nothing will use the
  // context it read, so it is let go the way a new opening would.
  export function releaseMobile() {
    if (menuContext && !(dialogOpen && captured === menuContext)) oncancel?.(menuContext);
    menuContext = null;
  }
  /** @param {string} id */
  export function insertAction(id) {
    choose(id);
  }
  /** @param {string} id */
  function choose(id) {
    // A palette opener is answered by the reader, which owns the overlays. It
    // is handed on after the menu has closed, so the menu's focus restore does
    // not take the focus back from the dialog.
    if (id.startsWith("palette:")) {
      const paletteId = /** @type {"symbols" | "math"} */ (id.slice("palette:".length));
      setTimeout(() => onpalette?.(paletteId), 0);
      return;
    }
    const context = contextNow();
    const state = availability(id, context);
    if (!state.enabled) return;
    captured = context;
    const needsDialog = actionById(id)?.dialog;
    if (needsDialog) startsDialog(id);
    else {
      const result = safeBuild(id, {}, context);
      if (!result.text || result.notes?.length || result.additionalEdits?.length) {
        draft = {};
        const generation = ++dialogGeneration;
        setTimeout(() => {
          if (generation !== dialogGeneration) return;
          dialog = id;
          dialogOpen = true;
          preview = result;
        }, 0);
      } else void insert(id, {}, context);
    }
  }
  /** @param {string} id @param {InsertionDraft} options @param {InsertMenuContext} context */
  function insert(id, options, context) {
    let result;
    try { result = buildInsertion(id, options, context); }
    catch (cause) { error = errorMessage(cause, m.insertmenu_insertion_invalid()); return; }
    try { oninsert?.(result, context); }
    catch (cause) { error = errorMessage(cause, m.common_insertion_target_changed()); dialog = id; dialogOpen = true; return; }
    dialogGeneration += 1;
    dialogOpen = false;
    dialog = null;
    setTimeout(() => onfocus?.(), 0);
  }
  async function submit() {
    if (!dialog || !captured || busy) return;
    if (dialog === "citation" && source === "zotero") return submitImport((context) => onzoteroimport?.(zoteroSelected, targetChoice, context), m.insertmenu_zotero_import_failed());
    if (dialog === "citation" && source === "doi") return submitImport((context) => ondoiimport?.(doiSelected, targetChoice, context), m.insertmenu_doi_import_failed());
    busy = true;
    try { await insert(dialog, insertionOptions(), captured); }
    catch (cause) { error = errorMessage(cause, m.insertmenu_generate_failed()); }
    finally { busy = false; }
  }
  // Importing writes the items into the project bibliography, so the context
  // captured when the dialog opened is stale afterwards. A fresh one is taken.
  /** @param {(context: InsertMenuContext) => Promise<string[]> | undefined} importItems @param {string} failed */
  async function submitImport(importItems, failed) {
    const context = captured;
    if (!context) return;
    const generation = dialogGeneration;
    busy = true;
    error = "";
    try {
      const keys = await importItems(context);
      if (generation !== dialogGeneration) return;
      const stale = captured;
      oncancel?.(stale);
      if (menuContext === stale) menuContext = null;
      captured = getContext?.() ?? null;
      if (!captured) {
        error = m.insertmenu_document_changed();
        return;
      }
      busy = false;
      insert("citation", { ...insertionOptions(), keys }, captured);
    }
    catch (cause) { if (generation === dialogGeneration) error = errorMessage(cause, failed); }
    finally { if (generation === dialogGeneration) busy = false; }
  }
  /** @type {HTMLInputElement | undefined} */
  let uploadInput = $state();
  /** @type {string[]} */
  let uploaded = $state([]);
  /** @param {Event & {currentTarget: HTMLInputElement}} event */
  async function upload(event) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !onupload) return;
    const generation = dialogGeneration;
    busy = true;
    try {
      const path = await onupload(file);
      if (generation === dialogGeneration && dialog === "figure") { uploaded = [...uploaded.filter((entry) => entry !== path), path]; draft.path = path; }
    }
    catch (cause) { error = errorMessage(cause, m.insertmenu_upload_failed()); }
    finally { if (generation === dialogGeneration && dialog === "figure") busy = false; }
  }
  /** @returns {InsertBibliographyEntry[]} */
  function entries() { return Array.isArray(captured?.bibliography) ? captured.bibliography : captured?.bibliography?.entries || []; }
  const filteredEntries = $derived(rankEntries(entries(), query).slice(0, 30));
  const files = $derived((captured?.files || []).map((file) => typeof file === "string" ? file : file.path).filter((path) => (captured?.format === "latex" ? /\.bib$/i : captured?.format === "typst" ? /\.(bib|ya?ml)$/i : /\.(bib|json|ya?ml)$/i).test(path || "")));
  const selectedImage = $derived((captured?.files || []).find((file) => (typeof file === "string" ? file : file.path) === draft.path));
  // Images uploaded while the dialog is open, plus a chosen path the snapshot lacks; captured.files is taken when the dialog opens.
  const extraImages = $derived([...new Set([...uploaded, draft.path].filter((path) => path && !(captured?.files || []).some((file) => (typeof file === "string" ? file : file.path) === path)))]);
  const selectedImagePreview = $derived(selectedImage && typeof selectedImage !== "string" ? selectedImage.url : undefined);
  const references = $derived(gatherInsertTargets(captured || {}));
  const environmentFields = $derived(insertEnvironmentFields(draft.environment || "", captured || {}));
  const environments = $derived(gatherInsertEnvironments(captured || {}));
  /** @param {string | null} id */
  const needsText = (id) => ["heading", "link"].includes(id || "");
  const zoteroMode = $derived(dialog === "citation" && (source === "zotero" || source === "doi"));
  // The .bib the import goes into: only offered when the project has a choice.
  const targetChoice = $derived(zoteroMode && bibFiles.length >= 2 ? (bibFiles.includes(bibTarget) ? bibTarget : bibFiles[0]) : undefined);
  $effect(() => {
    if (!zoteroMode) return;
    untrack(() => {
      let files = [];
      try { files = ontargets?.()?.files ?? []; } catch { files = []; }
      bibFiles = files;
      const remembered = rememberedTarget();
      bibTarget = files.includes(remembered) ? remembered : files[0] ?? "";
    });
  });
  const importSelected = $derived(source === "doi" ? doiSelected : zoteroSelected);
  // Zotero and DOI modes need a selection. The preview may be empty until the import.
  const insertReady = $derived(zoteroMode ? importSelected.length > 0 : Boolean(preview?.text || preview?.additionalEdits?.length));
  /** @returns {InsertionResult | null} */
  function zoteroPreview() {
    if (!importSelected.length || !captured) return null;
    try { return buildInsertion("citation", { ...insertionOptions(), keys: importSelected.map((item) => item.key) }, captured); }
    catch { return null; }
  }
  /** @returns {string} */
  function zoteroReason() {
    if (!onzoterosearch) return m.insertmenu_zotero_desktop_only();
    if (zoteroReady) return "";
    return zoteroError ? m.insertmenu_zotero_not_running() : m.insertmenu_zotero_checking();
  }
  /** @param {string} text */
  async function searchZotero(text) {
    const generation = dialogGeneration;
    const search = ++zoteroSearchCount;
    let found;
    try { found = await onzoterosearch?.(text); }
    catch (cause) {
      if (generation === dialogGeneration && search === zoteroSearchCount) {
        zoteroReady = false;
        zoteroError = errorMessage(cause, m.insertmenu_zotero_not_running_error());
        zoteroEntries = [];
      }
      return;
    }
    if (generation !== dialogGeneration || search !== zoteroSearchCount) return;
    zoteroReady = true;
    zoteroError = "";
    zoteroEntries = found || [];
  }
  /** @param {number} generation */
  async function openZotero(generation, remembered = "") {
    await searchZotero("");
    if (generation !== dialogGeneration || !zoteroReady || source === "doi") return;
    if (remembered !== "zotero" && entries().length) return;
    source = "zotero";
    error = "";
  }
  // Typing in Zotero mode searches after a pause, so each keystroke does not
  // ask Zotero a question.
  function scheduleZotero() {
    if (source === "doi") return scheduleDoi();
    if (source !== "zotero") return;
    clearTimeout(zoteroTimer);
    const generation = dialogGeneration;
    const text = query;
    zoteroTimer = setTimeout(() => { if (generation === dialogGeneration) void searchZotero(text); }, 200);
  }
  /** @param {string} value */
  function chooseSource(value) {
    source = value === "zotero" ? "zotero" : value === "doi" && ondoilookup ? "doi" : "bibtex";
    rememberSource(source);
    error = "";
    if (source !== "doi") {
      doiLookupCount += 1;
      clearTimeout(doiTimer);
      doiLooking = false;
    }
    if (source === "zotero") scheduleZotero();
  }
  // A DOI is looked up on Enter or after a pause in typing. A newer lookup
  // or a closed dialog makes an older answer stale.
  function scheduleDoi() {
    clearTimeout(doiTimer);
    doiLookupCount += 1;
    doiLooking = false;
    const generation = dialogGeneration;
    const text = query;
    if (!text.trim()) { doiError = ""; return; }
    doiTimer = setTimeout(() => { if (generation === dialogGeneration) void lookupDoi(text); }, 400);
  }
  /** @param {string} text */
  async function lookupDoi(text) {
    clearTimeout(doiTimer);
    if (!text.trim() || !ondoilookup) return;
    const generation = dialogGeneration;
    const lookup = ++doiLookupCount;
    doiLooking = true;
    doiError = "";
    let found;
    try { found = await ondoilookup(text.trim()); }
    catch (cause) {
      if (generation === dialogGeneration && lookup === doiLookupCount && source === "doi") {
        doiLooking = false;
        doiError = errorMessage(cause, m.insertmenu_doi_lookup_failed());
      }
      return;
    }
    if (generation !== dialogGeneration || lookup !== doiLookupCount || source !== "doi") return;
    doiLooking = false;
    const same = (/** @type {DoiEntry} */ item) => item.doi.toLowerCase() === found.doi.toLowerCase();
    if (!doiEntries.some(same)) doiEntries = [...doiEntries, found];
    if (!doiSelected.some(same)) doiSelected = [...doiSelected, found];
    if (query === text) query = "";
  }
  /** @param {KeyboardEvent} event */
  function queryKeydown(event) {
    if (source !== "doi" || event.key !== "Enter" || !query.trim()) return;
    event.preventDefault();
    void lookupDoi(query);
  }
  /** @param {DoiEntry} entry @param {boolean} selected */
  function toggleDoi(entry, selected) {
    const others = doiSelected.filter((item) => item.doi.toLowerCase() !== entry.doi.toLowerCase());
    doiSelected = selected ? [...others, entry] : others;
  }
  /** @param {InsertBibliographyEntry} entry @returns {{author: string, year: string, title: string}} */
  function rowParts(entry) {
    const raw = entry.authors;
    const display = (/** @type {any} */ author) => author && typeof author === "object" ? String(author.name || author.family || [author.given, author.last].filter(Boolean).join(" ")) : String(author ?? "");
    const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(display).filter(Boolean);
    const first = (list[0] || "").trim();
    const surname = (first.includes(",") ? first.split(",", 1)[0] : first.split(/\s+/).at(-1) || first).replace(/^[{(]+|[})]+$/g, "");
    return { author: list.length > 1 ? m.bibliography_et_al({ author: surname }) : surname, year: entry.year ? String(entry.year) : "", title: entry.title ? String(entry.title) : "" };
  }
  /** @param {ZoteroEntry} entry @param {boolean} selected */
  function toggleZotero(entry, selected) {
    const others = zoteroSelected.filter((item) => item.zotero_item !== entry.zotero_item);
    zoteroSelected = selected ? [...others, entry] : others;
  }
  $effect(() => {
    if (dialog && captured && dialogOpen) preview = zoteroMode ? zoteroPreview() : safeBuild(dialog, insertionOptions(), captured);
  });
  // Zag closes a sub-menu only through its own trigger, so a sub-menu left
  // open when the bar moves on would stay on screen. Clearing the open group
  // whenever the bar stops showing Insert closes it with its parent.
  /** @type {string | null} */
  let openGroup = $state(null);
  $effect(() => { if (menubar.opened !== "insert") openGroup = null; });
</script>

{#snippet insertItem(id)}
  {@const state = availability(id, menuContext || {})}
  <Menu.Item value={id} class="menuitem" disabled={!state.enabled}>
    <span class="menuitem-label">{actionLabel(id)}{#if actionById(id)?.dialog}…{/if}</span>
    {#if state.reason}<span class="insert-reason">{state.reason}</span>{/if}
  </Menu.Item>
{/snippet}

{#snippet subMenu(entry)}
  {@const allDisabled = entry.ids.every((id) => !availability(id, menuContext || {}).enabled)}
  <!-- The child menu reports its own selections, so it gets the same handler
       as the bar's menu; Zag does not pass a sub-menu's select up to its parent. -->
  <Menu open={openGroup === entry.label}
        onOpenChange={(event) => { if (event.open) openGroup = entry.label; else if (openGroup === entry.label) openGroup = null; }}
        onSelect={(chosen) => choose(chosen.value)}>
    <Menu.TriggerItem value={"submenu:" + entry.label} class="menuitem" disabled={allDisabled}>
      <span class="menuitem-label">{entry.label}</span>
      <span class="menuitem-chevron" aria-hidden="true"><Icon name="chevron-right" size="1rem" /></span>
    </Menu.TriggerItem>
    <ExplorerMenu>
      {#each entry.ids as id}{@render insertItem(id)}{/each}
    </ExplorerMenu>
  </Menu>
{/snippet}

<MenubarMenu id="insert" label={m.common_insert()} {disabled}
             onopen={takeContext}
             onselect={choose}>
  <div class="insert-scroll">
  {#each menuTree as entry}
    {#if typeof entry === "string"}{@render insertItem(entry)}{/if}
  {/each}
  <div class="menu-separator" role="separator"></div>
  <Menu.Item value="palette:symbols" class="menuitem"><span class="menuitem-label">{m.insertmenu_symbols()}</span>{#if keys.symbols}<span class="menuitem-keys">{keys.symbols}</span>{/if}</Menu.Item>
  <Menu.Item value="palette:math" class="menuitem"><span class="menuitem-label">{m.insertmenu_math()}</span>{#if keys.math}<span class="menuitem-keys">{keys.math}</span>{/if}</Menu.Item>
  <div class="menu-separator" role="separator"></div>
  {#each menuTree as entry}
    {#if typeof entry !== "string"}{@render subMenu(entry)}{/if}
  {/each}
  </div>
</MenubarMenu>

{#snippet row(/** @type {InsertBibliographyEntry} */ entry)}
  {@const part = rowParts(entry)}
  <strong class="insert-key">{entry.key}</strong><span class="insert-who">{part.author}</span><span class="insert-year">{part.year}</span><span class="insert-title">{part.title}</span>
{/snippet}

<Modal bind:open={dialogOpen} title={dialog ? actionLabel(dialog) : m.common_insert()} description={captured?.format ? m.insertmenu_generated_for({ format: FORMATS.find((entry) => entry.id === captured.format)?.name ?? captured.format }) : null} onclose={closeDialog} wide resizable={dialog === "citation"}
  confirm={{
    form: "insert-dialog",
    label: m.common_insert(),
    // A failed Zotero import is retried with Insert, so its error does not disable it.
    disabled: busy || (Boolean(error) && !zoteroMode) || !insertReady,
    oncancel: closeDialog,
  }}>
  <!-- A form, so Enter in any of these fields inserts, the way Enter in the
       name field of the rename dialog renames. -->
  <form id="insert-dialog" class="flex flex-col gap-3" class:min-h-0={dialog !== "citation"} class:flex-1={dialog === "citation"} onsubmit={(event) => { event.preventDefault(); void submit(); }}>
  {#if dialog === "citation"}
    <label class="label">{m.insertmenu_source()}
      <select class="select" value={source} onchange={(event) => chooseSource(event.currentTarget.value)}>
        <option value="bibtex" disabled={!entries().length}>{entries().length ? "BibTeX" : m.insertmenu_bibtex_no_bibliography()}</option>
        <option value="zotero" disabled={!zoteroReady}>{zoteroReason() ? m.insertmenu_zotero_unavailable({ reason: zoteroReason() }) : "Zotero"}</option>
        {#if ondoilookup}<option value="doi">{m.insertmenu_doi()}</option>{/if}
      </select>
    </label>
    {#if targetChoice}
      <label class="label">{m.insertmenu_bib_target()}
        <select class="select" value={targetChoice} onchange={(event) => chooseTarget(event.currentTarget.value)}>
          {#each bibFiles as file (file)}<option value={file}>{file}</option>{/each}
        </select>
      </label>
    {/if}
    <input class="input" type="search" placeholder={source === "doi" ? m.insertmenu_doi_placeholder() : m.insertmenu_search_placeholder()} aria-label={source === "doi" ? m.insertmenu_doi() : m.insertmenu_search_label()} value={query}
           onkeydown={queryKeydown}
           oninput={(event) => { query = event.currentTarget.value; scheduleZotero(); }} />
    <div class="insert-results" role="group" aria-label={source === "zotero" ? m.insertmenu_zotero_items_group() : source === "doi" ? m.insertmenu_doi_items_group() : m.insertmenu_bibliography_group()}>
      {#if source === "zotero"}
        {#each zoteroEntries as entry}
          <label class="insert-result" data-tip={entryLabel(entry)}><input type="checkbox" value={entry.zotero_item} checked={zoteroSelected.some((item) => item.zotero_item === entry.zotero_item)} onchange={(event) => toggleZotero(entry, event.currentTarget.checked)} />{@render row(entry)}</label>
        {:else}<p class="panel-muted">{m.insertmenu_zotero_no_match()}</p>{/each}
      {:else if source === "doi"}
        {#each doiEntries as entry}
          <label class="insert-result" data-tip={entryLabel(entry)}><input type="checkbox" value={entry.doi} checked={doiSelected.some((item) => item.doi.toLowerCase() === entry.doi.toLowerCase())} onchange={(event) => toggleDoi(entry, event.currentTarget.checked)} />{@render row(entry)}</label>
        {/each}
        {#if doiLooking}<p class="panel-muted" role="status">{m.insertmenu_doi_looking_up()}</p>{/if}
        {#if doiError && !doiLooking}<p class="insert-error-text" role="alert">{doiError}</p>{/if}
      {:else}
        {#each filteredEntries as entry}
          <label class="insert-result" data-tip={entryLabel(entry)}><input type="checkbox" value={entry.key} bind:group={draft.keys} />{@render row(entry)}</label>
        {:else}<p class="panel-muted">{m.insertmenu_bibliography_no_match()}</p>{/each}
      {/if}
    </div>
    <label class="label">{m.insertmenu_citation_style()} <select class="select" bind:value={draft.style}><option value="default">{m.common_default()}</option><option value="narrative">{m.insertmenu_style_narrative()}</option><option value="parenthetical">{m.insertmenu_style_parenthetical()}</option></select></label>
    <label class="label">{m.insertmenu_locator()} <input class="input" bind:value={draft.locator} /></label>
  {:else if dialog === "figure"}
    <div class="label"><label class="label-text" for="insert-figure-image">{m.insertmenu_figure_image()}</label><div class="flex gap-2"><select id="insert-figure-image" class="select" bind:value={draft.path} disabled={busy}><option value="" disabled hidden>{m.insertmenu_figure_choose()}</option>{#each extraImages as path}<option value={path}>{path}</option>{/each}{#each (captured?.files || []) as file}{@const path = typeof file === "string" ? file : file.path}{#if /\.(png|jpe?g|gif|svg|pdf|webp)$/i.test(path || "")}<option value={path}>{path}</option>{/if}{/each}</select>{#if onupload}<button type="button" class="btn btn-sm lp-control-tonal-brand shrink-0" onclick={() => uploadInput?.click()} disabled={demo || busy} data-tip={demo ? m.insertmenu_upload_image_demo() : undefined}>{m.insertmenu_upload_image()}</button>{/if}</div></div>
    <input type="file" class="hidden" accept="image/*,.pdf" onchange={upload} bind:this={uploadInput} disabled={demo} />
    {#if draft.path && onpreview}
      {#await onpreview(draft.path) then url}{#if url}<img class="insert-image-preview" src={url} alt={m.insertmenu_figure_alt()} />{/if}{/await}
    {:else if selectedImagePreview}<img class="insert-image-preview" src={selectedImagePreview} alt={m.insertmenu_figure_alt()} />{/if}
    <label class="label">{m.insertmenu_caption()} <input class="input" bind:value={draft.caption} /></label>
    <label class="label">{m.common_label()} <input class="input" bind:value={draft.label} /></label>
    <label class="label">{m.insertmenu_width()} <input class="input" bind:value={draft.width} /></label>
  {:else if dialog === "table"}
    <div class="grid grid-cols-2 gap-3"><label class="label">{m.common_rows()} <input class="input" type="number" min="1" max="100" bind:value={draft.rows} /></label><label class="label">{m.common_columns()} <input class="input" type="number" min="1" max="30" bind:value={draft.columns} /></label></div>
    <label class="flex items-center gap-2"><input type="checkbox" bind:checked={draft.header} /> {m.insertmenu_header_row()}</label>
    <label class="label">{m.insertmenu_caption()} <input class="input" bind:value={draft.caption} /></label><label class="label">{m.common_label()} <input class="input" bind:value={draft.label} /></label>
    <label class="label">{m.insertmenu_alignment()} <select class="select" bind:value={draft.alignment}><option value="default">{m.common_default()}</option><option value="left">{m.insertmenu_align_left()}</option><option value="center">{m.insertmenu_align_center()}</option><option value="right">{m.insertmenu_align_right()}</option></select></label>
  {:else if dialog === "bibliography"}
    <label class="label">{m.insertmenu_bibliography_file()} <select class="select" bind:value={draft.file}><option value="" disabled hidden>{m.insertmenu_bibliography_choose_file()}</option>{#each files as file}<option value={file}>{file}</option>{/each}</select></label>
  {:else if dialog === "cross-reference"}
    <label class="label">{m.insertmenu_reference()} <select class="select" bind:value={draft.target}><option value="" disabled hidden>{m.insertmenu_reference_choose()}</option>{#each references as ref}{@const value = ref.id || ref.label}<option value={value}>{value}</option>{/each}</select></label>
  {:else if dialog === "display-math"}
    <label class="flex items-center gap-2"><input type="checkbox" bind:checked={draft.numbered} disabled={captured?.format === "markdown" || captured?.format === "org"} /> {m.insertmenu_numbered()}</label>
    <label class="label">{m.common_label()} <input class="input" bind:value={draft.label} /></label>
  {:else if dialog === "code-block"}
    <label class="label">{m.insertmenu_language()} <input class="input" bind:value={draft.language} /></label>
  {:else if dialog === "link"}
    <label class="label">{m.common_text()} <input class="input" bind:value={draft.text} /></label><label class="label">{m.insertmenu_url()} <input class="input" type="url" bind:value={draft.url} /></label>
  {:else if ["theorem", "lemma", "proposition", "definition", "proof", "example", "remark"].includes(dialog)}
    <label class="label">{m.insertmenu_title_optional()} <input class="input" bind:value={draft.title} /></label><label class="label">{m.common_label()} <input class="input" bind:value={draft.label} /></label>
  {:else if dialog === "columns"}
    <div class="grid grid-cols-2 gap-3"><label class="label">{m.common_columns()} <input class="input" type="number" min="2" max="6" bind:value={draft.columns} /></label>{#if captured?.format !== "quarto"}<label class="label">{m.insertmenu_gap_optional()} <input class="input" bind:value={draft.gap} /></label>{/if}</div>
  {:else}
    {#if dialog === "custom-environment"}<label class="label">{m.common_environment()} <input class="input" bind:value={draft.environment} /></label>{#if environments.length}<select class="select" aria-label={m.insertmenu_environments_label()} onchange={(event) => draft.environment = event.currentTarget.value}><option value="">{m.insertmenu_environment_choose()}</option>{#each environments as name}<option value={name}>{name}</option>{/each}</select>{/if}{/if}
    {#if dialog === "custom-environment" && environmentFields.length}<label class="label">{m.insertmenu_arguments()}<textarea class="textarea" rows={environmentFields.length} bind:value={draft.argumentsText}></textarea><span class="panel-muted">{m.insertmenu_arguments_hint({ fields: environmentFields.map(field => field.label).join(", ") })}</span></label>{/if}
    {#if needsText(dialog)}<label class="label">{m.common_text()} <input class="input" bind:value={draft.text} /></label>{/if}
    {#if dialog === "heading"}<div class="grid grid-cols-2 gap-3"><label class="label">{m.common_level()} <input class="input" type="number" min="1" max={captured?.format === "latex" ? 5 : 6} bind:value={draft.level} /></label><label class="flex items-center gap-2 mt-6"><input type="checkbox" bind:checked={draft.numbered} /> {m.insertmenu_numbered()}</label></div><label class="label">{m.common_label()} <input class="input" bind:value={draft.label} /></label>{/if}
    {#if dialog === "label"}<label class="label">{m.common_label()} <input class="input" bind:value={draft.label} /></label>{/if}
  {/if}
  {#if preview}
    <section class="insert-preview" aria-labelledby="insert-preview-heading"><h3 class="insert-preview-heading" id="insert-preview-heading">{m.insertmenu_preview_heading()}</h3>{#if preview.text}<pre>{preview.text}</pre>{:else}<p class="panel-muted">{m.insertmenu_preview_empty()}</p>{/if}{#if preview.notes?.length}<ul>{#each preview.notes as note}<li>{note}</li>{/each}</ul>{/if}{#if preview.additionalEdits?.length}<p class="panel-muted">{m.insertmenu_preview_edits()}</p>{#each preview.additionalEdits as edit}<pre>{edit.path ? `${edit.path}: ` : ""}{edit.insert || m.insertmenu_preview_delete()}</pre>{/each}{/if}</section>
  {/if}
  {#if error}<p class="insert-error" role="alert">{error}</p>{/if}
  </form>
</Modal>

<style>
  .menuitem-chevron { display: inline-flex; margin-left: auto; padding-left: calc(var(--spacing) * 2); }
  .menu-separator { height: 1px; margin: .2rem .4rem; background: var(--color-divider); }
  .insert-reason { flex: 0 0 auto; margin-left: auto; max-width: 9rem; overflow: hidden; color: var(--color-text-secondary); font-size: .7rem; text-overflow: ellipsis; white-space: nowrap; }
  .insert-results { flex: 1 1 16rem; min-height: 6rem; overflow: auto; border: 1px solid var(--color-divider); border-radius: var(--radius-base); }
  .insert-result { display: flex; align-items: baseline; gap: .6rem; padding: .3rem .7rem; font-size: .85rem; cursor: pointer; white-space: nowrap; }
  .insert-result input { flex: none; align-self: center; }
  .insert-key { flex: 0 1 auto; min-width: 0; max-width: 10rem; overflow: hidden; text-overflow: ellipsis; }
  .insert-who { flex: 0 1 auto; min-width: 0; max-width: 12rem; overflow: hidden; text-overflow: ellipsis; color: var(--color-text-secondary); }
  @media (max-width: 479px) { .insert-key, .insert-who { max-width: 7rem; } }
  .insert-year { flex: none; color: var(--color-text-secondary); }
  .insert-title { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .insert-error-text { padding: .5rem .7rem; color: var(--color-error-text); font-size: .85rem; }
  .insert-results > p { padding: .5rem .7rem; }
  .insert-result:hover { background: var(--color-subtle); }
  .insert-error { padding: .7rem 1rem; color: var(--color-error-text); background: var(--color-raised); border: 1px solid var(--color-error-solid); border-radius: var(--radius-base); box-shadow: var(--shadow-xl); }
  .insert-preview { margin-top: .4rem; border-top: 1px solid var(--color-divider); padding-top: .6rem; }
  .insert-preview-heading { font-size: .8rem; font-weight: 600; color: var(--color-text-secondary); }
  .insert-preview pre { max-height: 11rem; overflow: auto; margin-top: .5rem; padding: .7rem; background: var(--color-subtle); border-radius: var(--radius-base); font-size: .75rem; white-space: pre-wrap; }
  .insert-preview ul { margin: .5rem 0 0 1rem; color: var(--color-warning-text); font-size: .8rem; }
  .insert-image-preview { max-height: 10rem; max-width: 100%; object-fit: contain; border: 1px solid var(--color-divider); border-radius: var(--radius-base); }
  .insert-scroll { max-height: min(70vh, 34rem); overflow-y: auto; }
</style>
