<script>
  import ToolRow from "./ToolRow.svelte";
  import DesktopOnly from "../DesktopOnly.svelte";
  import { forgetCapabilities } from "../../lib/desktop/client.js";
  import { toolItems } from "../../lib/desktop/tools.js";
  import { leaf } from "../../lib/reader/run-directory.js";
  import { m } from "../../lib/paraglide/messages.js";

  // The page does not own the machine view; the dialog creates and starts it.
  // The Run directory is the reader's; it is read whenever a Quarto document is
  // open in the desktop app with its format set to this computer.
  let { view, runDirectory = undefined, onchooserundirectory = undefined } = $props();
  const runStatus = $derived(runDirectory?.loaded ? runDirectory.status : null);
  const runUsable = $derived(Boolean(runDirectory?.usable));
  const active = (status) => !["done", "complete", "completed", "succeeded", "failed", "error", "cancelled", "canceled", "stopped", "interrupted", "expired", "denied"].includes(String(status || "").toLowerCase());

  const DESCRIPTIONS = {
    zotero: m.toolssettings_zotero_description(),
  };

  const connected = $derived(view.available);
  // The render commands are set in Settings > Rendering. Their programs are listed here.
  const capabilities = $derived({ ...view.state?.tools, renderers: view.state?.settings?.renderers });
  // The programs worth showing are listed even when the desktop app did not report them.
  const tools = $derived(toolItems(capabilities));

  // The rescan also refreshes what the rest of the page knows about the tools.
  async function rescan() {
    if (await view.act("rescan", m.toolssettings_scan_complete(), "/tools/rescan", { method: "POST" })) forgetCapabilities();
  }

  function status(tool) {
    if (!connected) return { label: m.toolssettings_not_checked(), tone: "neutral" };
    if (tool?.available) return { label: tool.version ? m.toolssettings_available_version({ version: tool.version }) : m.toolssettings_available(), tone: "good" };
    return { label: m.common_not_found(), tone: "warn" };
  }

  function description(key, title, tool) {
    if (tool?.note) return tool.note;
    if (connected && !tool?.available) {
      return key === "zotero"
        ? m.toolssettings_zotero_open()
        : m.toolssettings_install({ title });
    }
    return DESCRIPTIONS[key] || "";
  }

  const jobs = $derived(view.list(view.state?.jobs));
  const sessions = $derived(view.list(view.state?.sessions));
  const running = $derived(jobs.length + sessions.length > 0);

  // Elapsed time when the desktop app says when the work started.
  function elapsed(item) {
    const seconds = typeof item.elapsed_seconds === "number" ? item.elapsed_seconds : (Date.now() - Date.parse(item.started_at || item.started || "")) / 1000;
    if (!Number.isFinite(seconds) || seconds < 0) return "";
    return seconds < 60 ? m.toolssettings_seconds({ count: Math.round(seconds) }) : m.toolssettings_minutes({ minutes: Math.floor(seconds / 60), seconds: Math.round(seconds % 60) });
  }
</script>

<DesktopOnly description={m.toolssettings_desktop_description()}>
{#if view.error}
  <p class="setting-description desktop-error" role="alert">{view.error}</p>
{/if}
{#if view.loadError}
  <p class="setting-description desktop-error" role="alert">{view.loadError}</p>
{/if}
{#if view.notice}
  <p class="setting-description desktop-notice" role="status">{view.notice}</p>
{/if}

{#if view.available}
  <section id="tools-programs" class="settings-subsection" aria-labelledby="tools-programs-heading">
    <div class="settings-section-title">
      <h4 class="settings-subhead" id="tools-programs-heading">{m.common_programs()}</h4>
      <button class="btn btn-sm lp-control-tonal-brand" type="button" disabled={Boolean(view.pending)} onclick={() => void rescan()}>{view.pending === "rescan" ? m.toolssettings_scanning() : m.toolssettings_rescan()}</button>
    </div>
    {#each tools as { key, title, tool } (key)}
      <ToolRow id={`tools-${key}`} {title} description={description(key, title, tool)} status={status(tool)} />
    {/each}
  </section>

  {#if runStatus}
    <section id="tools-run-directory" class="settings-subsection" aria-labelledby="tools-run-directory-heading">
      <div class="settings-section-title">
        <h4 class="settings-subhead" id="tools-run-directory-heading">{m.rundirectorycontrol_label()}</h4>
      </div>
      <ToolRow
        id="tools-run-directory-row"
        title={runStatus.path ? leaf(runStatus.path) : m.rundirectorycontrol_label()}
        description={runStatus.path ? (runUsable ? runStatus.path : m.rundirectorycontrol_missing({ path: runStatus.path })) : m.toolssettings_run_directory_none()}
        status={{ label: "", tone: "neutral" }}
      >
        {#snippet actions()}
          <button type="button" class="btn btn-sm lp-control-tonal-brand" aria-label={m.rundirectorycontrol_change_aria()} onclick={() => onchooserundirectory?.()}>{runStatus.path ? m.toolssettings_run_directory_change() : m.rundirectorycontrol_choose_chip()}</button>
        {/snippet}
      </ToolRow>
    </section>
  {/if}

  {#if running}
    <section id="tools-activity" class="settings-subsection">
      <div class="settings-section-title">
        <h4 class="settings-subhead">{m.common_activity()}</h4>
      </div>
      <table class="desktop-table">
        <thead><tr><th scope="col">{m.common_name()}</th><th scope="col">{m.toolssettings_col_elapsed()}</th><th scope="col">{m.toolssettings_col_status()}</th><th scope="col"><span class="sr-only">{m.toolssettings_col_action()}</span></th></tr></thead>
        <tbody>
          {#each jobs as job (job.id)}
            <tr>
              <th scope="row">{[job.kind, job.stage].filter(Boolean).join(" · ") || m.toolssettings_local_job()}</th>
              <td>{elapsed(job)}</td>
              <td>{job.status || m.toolssettings_running()}{job.error ? ` · ${job.error}` : ""}</td>
              <td class="desktop-action">{#if active(job.status)}<button class="btn btn-sm lp-control-tonal-brand" type="button" disabled={Boolean(view.pending)} onclick={() => void view.act(`job-${job.id}`, m.toolssettings_cancel_requested(), `/jobs/${view.id(job.id)}/cancel`, { method: "POST" })}>{m.common_cancel()}</button>{/if}</td>
            </tr>
          {/each}
          {#each sessions as session (session.id)}
            {const sessionStatus = $derived(session.status || session.state || "active")}
            <tr>
              <th scope="row">{session.name || session.agent || session.id || m.toolssettings_agent_session()}</th>
              <td>{elapsed(session)}</td>
              <td>{sessionStatus}</td>
              <td class="desktop-action">{#if active(sessionStatus)}<button class="btn btn-sm lp-control-tonal-brand" type="button" disabled={Boolean(view.pending)} onclick={() => void view.act(`session-${session.id}`, m.toolssettings_stop_requested(), `/agents/sessions/${view.id(session.id)}/cancel`, { method: "POST" })}>{m.common_stop()}</button>{/if}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  {/if}
{/if}
</DesktopOnly>

<style>
  .desktop-error { color: var(--color-error-text); }
  .desktop-notice { color: var(--color-success-text); }
  .desktop-table { width: 100%; margin-bottom: calc(var(--spacing) * 3); border-collapse: collapse; font-size: var(--panel-meta-size); }
  .desktop-table thead th { color: var(--panel-muted); font-weight: 500; }
  .desktop-table th, .desktop-table td { text-align: left; padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 4) calc(var(--spacing) * 1.5) 0; vertical-align: middle; }
  .desktop-table tbody tr { border-top: 1px solid var(--color-divider); }
  .desktop-table tbody th { font-weight: 500; }
  .desktop-action { text-align: right; padding-right: 0; }
</style>
