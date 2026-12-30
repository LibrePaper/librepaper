<script>
  // The settings, as a full-screen page with a Back link rather than a
  // preferences window: a navigation list of categories at the left, one
  // category at a time at the right. It opens from the workspace navbar or
  // sidebar, and any entry point can open it on a given category.
  import { onMount, tick } from "svelte";
  import { createMachineView } from "../../lib/desktop/machine.svelte.js";
  import Modal from "../Modal.svelte";
  import { offered, search, has } from "./registry.js";
  import { m } from "../../lib/paraglide/messages.js";
  import { localBuildsAllowed } from "../../lib/host-switches.js";
  import GeneralSettings from "./GeneralSettings.svelte";
  import EditorSettings from "./EditorSettings.svelte";
  import LatexFilesSettings from "./LatexFilesSettings.svelte";
  import QuotaSettings from "./QuotaSettings.svelte";
  import BuildSettings from "./BuildSettings.svelte";
  import RendererSettings from "./RendererSettings.svelte";
  import DefaultPreviewSetting from "./DefaultPreviewSetting.svelte";
  import QuartoPreviewSourceSetting from "./QuartoPreviewSourceSetting.svelte";
  import LiveCompileSetting from "./LiveCompileSetting.svelte";
  import AccessibilitySetting from "./AccessibilitySetting.svelte";
  import SessionSettings from "./SessionSettings.svelte";
  import AccountSettings from "./AccountSettings.svelte";
  import RemoteSettings from "./RemoteSettings.svelte";
  import BackupsSettings from "./BackupsSettings.svelte";
  import AgentSettings from "./AgentSettings.svelte";
  import ToolsSettings from "./ToolsSettings.svelte";

  let {
    open = $bindable(false),
    category = $bindable("general"),
    // An entry to scroll to once the dialog shows, cleared after.
    entry = $bindable(""),
    // The editor.
    keys = "default",
    onkeys = undefined,
    completion = true,
    oncompletion = undefined,
    brackets = true,
    onbrackets = undefined,
    latexAssist = true,
    onlatexassist = undefined,
    proofing = "browser",
    onproofing = undefined,
    dialect = "american",
    ondialect = undefined,
    check = true,
    oncheck = undefined,
    visual = false,
    onvisual = undefined,
    // What the workspace can currently be asked to do, for the shortcut table
    // the editor category shows. The reader assembles it; lib/commands.js
    // decides from it what is available.
    commands = {},
    // The renderers, chosen per format for every document in this browser.
    userId = "anonymous",
    onbuildpreferences = undefined,
    onquartopreview = undefined,
    // The account and the server.
    account = {},
    remoteConnected = false,
    remoteNote = "",
    // The Run directory of the open document, read while a Quarto document is
    // open in the desktop app with its format set to this computer, and how
    // to ask for another.
    runDirectory = undefined,
    onchooserundirectory = undefined,
  } = $props();

  const view = createMachineView();
  onMount(() => view.start());

  // Whether this server's host allows building on this computer. Read again
  // each time the dialog opens: the answer can change while the page stays open.
  const localBuilds = $derived.by(() => { void open; return localBuildsAllowed(); });

  const context = $derived({ signedIn: Boolean(account.provider) });
  // Asked again each time the dialog opens, for the same reason.
  const available = $derived.by(() => { void open; return offered(context); });
  // The category shown: the one asked for, or the first when that id is unknown.
  const shown = $derived(available.find((each) => each.id === category) || available[0]);
  const row = (id) => Boolean(shown) && has(shown, id, context);

  let query = $state("");
  const found = $derived(search(query, context));
  // The navigation: every offered category or, while searching, only those
  // with a matching row.
  const nav = $derived(found ? found.map((match) => match.category) : available);
  const entriesOf = (id) => found?.find((match) => match.category.id === id)?.entries || [];

  let body = $state(null);
  async function go(id, target = "") {
    category = id;
    if (!target) return;
    await tick();
    body?.querySelector(`#${target}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  // A caller that names an entry before the dialog opens gets it scrolled to
  // once the body exists, then the request is cleared.
  $effect(() => {
    if (!open || !entry || !body) return;
    const target = entry;
    entry = "";
    void go(category, target);
  });
</script>

<Modal bind:open title={m.common_settings()} page>
  <div class="settings">
    <nav class="settings-nav" aria-label={m.settingsdialog_categories_label()}>
      <input class="input input-sm settings-search" type="search" placeholder={m.settingsdialog_search()} aria-label={m.settingsdialog_search()} bind:value={query} />
      {#each nav as item (item.id)}
        <button type="button" class={["settings-nav-item", { current: shown?.id === item.id }]}
                aria-current={shown?.id === item.id ? "page" : undefined} onclick={() => go(item.id)}>
          {item.says}
        </button>
        {#each entriesOf(item.id) as entry (entry.id)}
          <button type="button" class="settings-nav-entry" onclick={() => go(item.id, entry.id)}>{entry.says}</button>
        {/each}
      {/each}
      {#if found && !nav.length}<p class="settings-nav-empty">{m.settingsdialog_nothing_matches()}</p>{/if}
    </nav>

    <div class="settings-body" bind:this={body}>
      {#if shown}
        <header class="settings-head">
          <h3 class="settings-category">{shown.says}</h3>
          {#if shown.id === "tools" && view.state?.version}
            <span class="settings-scope">{m.settingsdialog_version({ version: view.state.version })}</span>
          {:else if shown.note}<span class="settings-scope">{shown.note}</span>{/if}
        </header>
        {#if shown.id === "general"}
          <GeneralSettings />
        {:else if shown.id === "editor"}
          <EditorSettings {keys} {onkeys} {completion} {oncompletion} {brackets} {onbrackets} {latexAssist} {onlatexassist} {proofing} {onproofing} {dialect} {ondialect} {check} {oncheck} {visual} {onvisual} {commands} />
        {:else if shown.id === "rendering"}
          <section class="settings-subsection">
            <div class="settings-section-title"><h4 class="settings-subhead">LaTeX</h4></div>
            <p class="settings-section-note">{localBuilds ? m.renderersettings_description({ name: "LaTeX" }) : m.renderersettings_description_browser_only({ name: "LaTeX" })}</p>
            <DefaultPreviewSetting format="latex" {userId} onpreferences={onbuildpreferences} />
            <LiveCompileSetting {userId} />
            <BuildSettings format="latex" {userId} onpreferences={onbuildpreferences} />
            <RendererSettings format="latex" {userId} {localBuilds} onpreferences={onbuildpreferences} />
            <LatexFilesSettings />
          </section>

          <section class="settings-subsection">
            <div class="settings-section-title"><h4 class="settings-subhead">Typst</h4></div>
            <p class="settings-section-note">{localBuilds ? m.renderersettings_description({ name: "Typst" }) : m.renderersettings_description_browser_only({ name: "Typst" })}</p>
            <DefaultPreviewSetting format="typst" {userId} onpreferences={onbuildpreferences} />
            <RendererSettings format="typst" {userId} {localBuilds} onpreferences={onbuildpreferences} />
          </section>

          <section class="settings-subsection">
            <div class="settings-section-title"><h4 class="settings-subhead">Markdown</h4></div>
            <p class="settings-section-note">{localBuilds ? m.renderersettings_description({ name: "Markdown" }) : m.renderersettings_description_browser_only({ name: "Markdown" })}</p>
            <DefaultPreviewSetting format="markdown" {userId} onpreferences={onbuildpreferences} />
            <RendererSettings format="markdown" {userId} {localBuilds} onpreferences={onbuildpreferences} />
          </section>

          <section class="settings-subsection">
            <div class="settings-section-title"><h4 class="settings-subhead">Quarto</h4></div>
            <p class="settings-section-note">{localBuilds ? m.settingsdialog_quarto_note() : m.settingsdialog_quarto_note_browser_only()}</p>
            <DefaultPreviewSetting format="quarto" {userId} onpreferences={onbuildpreferences} />
            <QuartoPreviewSourceSetting {userId} onchange={onquartopreview} />
            <RendererSettings format="quarto" {userId} {localBuilds} onpreferences={onbuildpreferences} />
          </section>

          <section class="settings-subsection">
            <div class="settings-section-title"><h4 class="settings-subhead">{m.accessibilitysetting_section()}</h4></div>
            <AccessibilitySetting {userId} />
          </section>
        {:else if shown.id === "agents"}
          <AgentSettings {view} />
        {:else if shown.id === "backups"}
          <BackupsSettings {account} />
        {:else if shown.id === "account"}
          <RemoteSettings {remoteConnected} {remoteNote} />
          {#if row("storage-account")}<QuotaSettings />{/if}
          {#if row("account-sessions")}<SessionSettings />{/if}
          {#if row("account-erase")}<AccountSettings {account} />{/if}
        {:else if shown.id === "tools"}
          <ToolsSettings {view} {runDirectory} {onchooserundirectory} />
        {/if}
      {/if}
    </div>
  </div>
</Modal>
