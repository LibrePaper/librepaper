<script>
  import { Tabs } from "@skeletonlabs/skeleton-svelte";
  import PanelTabs from "../PanelTabs.svelte";
  import IconButton from "../IconButton.svelte";
  import { m } from "../../lib/paraglide/messages.js";
  import { provenanceSentence } from "../../lib/latex/status-text.js";
  import { locale } from "../../lib/locale.js";
  import { arrange } from "../../lib/diagnostic-groups.js";

  let {
    diagnostics = [],
    // The editor's own checks on the open file, as `{ file, line, column,
    // severity, message }`. Listed above the compile's errors.
    checks = [],
    entry = "",
    canOpen = () => false,
    onopen,
    // The two LaTeX-only additions: what actually produced the current
    // preview, and every backend that was tried to get there. Both come
    // straight off the compile result Reader.svelte kept as
    // `lastLatexResult`; empty for every other format.
    // "Compiler errors remain in Diagnostics with source locations where
    // available. Preserve both attempts' logs when a browser failure led to
    // a local attempt."
    provenance = null,
    attempts = [],
    // The run's own transcript, exactly as the engine wrote it. The parsed
    // list above is a reading of this; when a compile stops for a reason the
    // parser has no line for -- "! Emergency stop." names no file and no line
    // -- the transcript is the only account there is, and a person who knows
    // LaTeX can read it faster than anyone can improve the parser.
    log = "",
    // true opens the panel on the Log tab; anything else opens on Problems,
    // which is where a failed compile's errors are listed.
    logOpen = undefined,
    // The last build's steps, and the build in flight (the `liveBuild` store's
    // value, or null). The Progress tab shows the live one while there is one.
    steps = [],
    live = null,
    // Asks the agent to fix one diagnostic. Absent where no agent is offered.
    onagent = undefined,
  } = $props();
  // Repeated diagnostics are folded into groups, and typesetting noise is set
  // apart in a collapsed section; see lib/diagnostic-groups.js.
  const accessibility = $derived(diagnostics.filter((item) => item.accessibility));
  const arranged = $derived(arrange(diagnostics.filter((item) => !item.accessibility), { entry }));
  // A check the compile also reported, at the same place with the same
  // message, is listed once, with the compile's entry.
  const openChecks = $derived(checks.filter((check) => !diagnostics.some((item) =>
    !item.accessibility && (item.file || entry) === check.file && item.line === check.line && item.message === check.message)));
  const openFile = $derived(openChecks[0]?.file || "");
  function noiseTotal(section) {
    return section.noise.reduce((sum, row) => sum + row.count, 0);
  }
  function toneLabel(tone) {
    return tone === "error" ? m.common_error() : tone === "warning" ? m.common_warning() : m.diagnostics_badge_note();
  }
  // The attempts that were superseded by the one that produced this preview
  // -- everything but the last -- kept collapsed by default: useful when a
  // fallback happened, noise otherwise.
  const earlier = $derived(attempts.length > 1 ? attempts.slice(0, -1) : []);
  // What TeX itself would have called the file, so a downloaded transcript
  // arrives under the name the log's own last line reports.
  const logName = $derived(`${(entry || "document").split("/").pop().replace(/\.[^.]+$/, "") || "document"}.log`);
  // The transcript to show. The result carries one for an ordinary compile,
  // but a run that stopped in a later stage -- a Biber failure, a worker that
  // died -- returns with the engine's log on the attempt that produced it and
  // nothing on the result itself, and the last attempt is the one no
  // "Earlier attempts" entry covers. Falling back to it is why this panel
  // shows a transcript whenever the compiler wrote one at all.
  const transcript = $derived(log || [...attempts].reverse().find((attempt) => attempt.log)?.log || "");
  const shownSteps = $derived(live ? live.steps : steps);
  const hasBuild = $derived(Boolean(live) || shownSteps.length > 0 || Boolean(transcript) || Boolean(provenance));
  const TABS = $derived([
    { id: "problems", label: m.diagnostics_tab_issues() },
    ...(hasBuild ? [{ id: "progress", label: m.diagnostics_tab_progress() }, { id: "log", label: m.diagnostics_tab_log() }] : []),
  ]);
  let picked = $state(null);
  const current = $derived(picked && TABS.some((tab) => tab.id === picked) ? picked : logOpen === true && hasBuild ? "log" : "problems");

  // Every transcript there is to read: one per step that kept a log, or the
  // run's own transcript when no step did.
  const logEntries = $derived.by(() => {
    const own = shownSteps.filter((step) => step.log).map((step) => ({ id: `step-${step.id}`, label: step.label || step.logName || logName, name: step.logName || logName, text: step.log }));
    return own.length ? own : transcript ? [{ id: "transcript", label: m.diagnostics_compile_log(), name: logName, text: transcript }] : [];
  });
  let pickedLog = $state(null);
  const shownLog = $derived(logEntries.find((entry) => entry.id === pickedLog) || logEntries[0] || null);

  // Elapsed time of a running step ticks once a second while Progress is shown.
  let now = $state(Date.now());
  const ticking = $derived(current === "progress" && shownSteps.some((step) => step.status === "running"));
  $effect(() => {
    if (!ticking) return;
    now = Date.now();
    const timer = setInterval(() => { now = Date.now(); }, 1000);
    return () => clearInterval(timer);
  });
  function statusLabel(status) {
    return { running: m.diagnostics_status_running, done: m.common_done, failed: m.diagnostics_status_failed, timeout: m.diagnostics_status_timeout, skipped: m.diagnostics_status_skipped }[status]?.() ?? status;
  }
  const STATUS_TONE = { failed: "error", timeout: "warning" };
  function duration(step) {
    const seconds = Math.max(0, ((step.endedAt ?? now) - step.startedAt) / 1000);
    const format = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
    if (seconds < 60) return m.diagnostics_step_seconds({ seconds: format.format(seconds) });
    return m.diagnostics_step_minutes({ minutes: format.format(Math.floor(seconds / 60)), seconds: format.format(Math.floor(seconds % 60)) });
  }

  /// The last 20 log lines: both backends' logs are preserved in full on the
  /// result, but a panel is not a terminal, and the tail is where a TeX or
  /// Biber run says why it stopped.
  function tail(log) {
    return (log || "").trim().split("\n").slice(-20).join("\n");
  }

  /// Hand the transcript over as a file. The object URL is revoked on the
  /// next frame: the download has been handed to the browser by then, and
  /// keeping it would pin the whole log in memory for the life of the page.
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text || ""], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    requestAnimationFrame(() => URL.revokeObjectURL(url));
  }
</script>

{#snippet location(item)}
  {#if canOpen(item)}
    <button type="button" class="anchor text-left" onclick={() => onopen?.(item)}
            data-tip={m.diagnostics_go_to_location()}>
      {item.file || entry}:{item.line}{item.column > 0 ? `:${item.column}` : ""}
    </button>
  {:else}
    <span>{item.file || entry}{item.line > 0 ? `:${item.line}` : ""}{item.line > 0 && item.column > 0 ? `:${item.column}` : ""}</span>
  {/if}
{/snippet}

{#snippet card(item, tone)}
  <li class="rounded-container border border-[var(--color-divider)] p-3">
    <div class="flex items-center justify-between gap-2 mb-2 diagnostic-head">
      <span class="badge lp-tone-{tone}">{toneLabel(tone)}</span>
      {#if onagent}
        <IconButton icon="bot" label={m.diagnostics_fix_with_agent()} onclick={() => onagent(item)} />
      {/if}
    </div>
    <p class="whitespace-pre-wrap break-words">{item.message}</p>
    {#if !item.accessibility && (item.file || item.line > 0)}
      <div class="panel-meta mt-2 break-all">
        {@render location(item)}
      </div>
    {/if}
    {#if item.hints?.length}
      <ul class="panel-muted mt-2 space-y-1">
        {#each item.hints as hint}<li class="whitespace-pre-wrap break-words">{hint}</li>{/each}
      </ul>
    {/if}
    {#if item.accessibility && item.details?.length}
      <details class="mt-2">
        <summary class="panel-meta">{m.pdfcheck_details()}</summary>
        <ul class="mt-2 space-y-2">
          {#each item.details as detail}
            <li class="panel-muted whitespace-pre-wrap break-words">
              <code>{detail.rule}</code>
              <p>{detail.message}</p>
            </li>
          {/each}
        </ul>
      </details>
    {/if}
  </li>
{/snippet}

{#snippet row(r, tone)}
  {#if r.kind === "single"}
    {@render card(r.item, tone)}
  {:else}
    <li class="rounded-container border border-[var(--color-divider)] p-3">
      <details>
        <summary class="diagnostic-summary">
          <span class="badge lp-tone-{tone}">{toneLabel(tone)}</span>
          <span class="diagnostic-summary-message">{r.item.message}</span>
          <span class="panel-meta">{m.diagnostics_occurrences({ count: r.count })}</span>
        </summary>
        <ul class="mt-2">
          {#each r.entries as sub, index (index)}
            <li class="diagnostic-entry">
              <div class="flex items-start justify-between gap-2 diagnostic-head">
                <p class="text-sm whitespace-pre-wrap break-words min-w-0">{sub.item.message}</p>
                {#if onagent}
                  <IconButton icon="bot" label={m.diagnostics_fix_with_agent()} onclick={() => onagent(sub.item)} />
                {/if}
              </div>
              {#if sub.count > 1}
                <p class="panel-meta">{m.diagnostics_occurrences({ count: sub.count })}</p>
              {/if}
              {#if sub.items.some((it) => it.file || it.line > 0)}
                <div class="panel-meta flex flex-wrap gap-x-3 gap-y-1 mt-1 break-all">
                  {#each sub.items.filter((it) => it.file || it.line > 0) as located, i (i)}
                    {@render location(located)}
                  {/each}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      </details>
    </li>
  {/if}
{/snippet}

<section class="panel panel-tabbed" aria-label={m.diagnostics_section_label()}>
  <PanelTabs id="diagnostics" label={m.diagnostics_section_label()} tabs={TABS} value={current} onchange={(next) => (picked = next)}>
    <Tabs.Content value="problems">
      <div class="diagnostics-body">
  {#if openChecks.length}
    <h3 class="panel-section-title mb-2">{m.diagnostics_group_open_file({ file: openFile, count: openChecks.length })}</h3>
    <ul class="space-y-3 mb-4">
      {#each openChecks as item, index (index)}
        {@render card(item, item.severity === "warning" ? "warning" : "error")}
      {/each}
    </ul>
  {/if}
  {#if arranged.errors.count === 0 && arranged.warnings.count === 0 && !accessibility.length && !openChecks.length}
    <p class="panel-muted">{m.diagnostics_no_problems()}</p>
  {/if}
  {#each [{ title: m.diagnostics_group_errors(), section: arranged.errors, tone: "error" }, { title: m.diagnostics_group_warnings(), section: arranged.warnings, tone: "warning" }, { title: m.diagnostics_group_notes(), section: arranged.notes, tone: "neutral" }] as group}
    {#if group.section.count > 0}
      <h3 class="panel-section-title mb-2">{group.title} ({group.section.count})</h3>
      {#if group.section.rows.length}
        <ul class="space-y-3 mb-4">
          {#each group.section.rows as r, index (r.key + index)}
            {@render row(r, group.tone)}
          {/each}
        </ul>
      {/if}
      {#if group.section.noise.length}
        <details class="mb-4">
          <summary class="panel-section-title">{m.diagnostics_typesetting_group({ count: noiseTotal(group.section) })}</summary>
          <ul class="space-y-3 mt-2">
            {#each group.section.noise as r, index (r.key + index)}
              {@render row(r, group.tone)}
            {/each}
          </ul>
        </details>
      {/if}
    {/if}
  {/each}
  {#if accessibility.length}
    <details class="mb-4" open>
      <summary class="panel-section-title">{m.pdfcheck_section()} ({new Intl.NumberFormat(locale()).format(accessibility.length)})</summary>
      <ul class="space-y-3 mt-2">
        {#each accessibility as item}
          {@render card(item, item.severity)}
        {/each}
      </ul>
    </details>
  {/if}
      </div>
    </Tabs.Content>
    {#if hasBuild}
      <Tabs.Content value="progress">
        <div class="diagnostics-body">
  {#if provenance}
    <details class="mb-4">
      <summary class="panel-section-title">{m.diagnostics_compiled_with()}</summary>
      <p class="lp-text-secondary text-sm mt-2">{provenanceSentence(provenance)}</p>
    </details>
  {/if}
          {#if shownSteps.length === 0}
            <p class="panel-muted">{m.diagnostics_no_steps()}</p>
          {:else}
            <ol class="space-y-2 mb-4" aria-label={m.diagnostics_tab_progress()}>
              {#each shownSteps as step (step.id)}
                <li class="rounded-container border border-[var(--color-divider)] p-3">
                  <div class="flex items-center justify-between gap-2">
                    <span class="badge lp-tone-{STATUS_TONE[step.status] || 'neutral'}">{statusLabel(step.status)}</span>
                    <span class="panel-meta">{duration(step)}</span>
                  </div>
                  <p class="mt-2 break-words">{step.label}</p>
                  {#if step.detail}<p class="panel-muted break-words">{step.detail}</p>{/if}
                  {#if step.reason}<p class="panel-muted break-words">{step.reason}</p>{/if}
                </li>
              {/each}
            </ol>
          {/if}
  {#if earlier.length}
    <details>
      <summary class="panel-section-title">{m.diagnostics_earlier_attempts({ count: earlier.length })}</summary>
      <ul class="space-y-3 mt-2">
        {#each earlier as attempt, index (index)}
          <li class="rounded-container border border-[var(--color-divider)] p-3">
            <p class="text-sm">
              <strong>{attempt.stage}</strong> ({attempt.backend}){attempt.reason ? ` — ${attempt.reason}` : ""}
            </p>
            {#if attempt.log}
              <pre class="lp-text-secondary text-xs whitespace-pre-wrap break-words mt-2">{tail(attempt.log)}</pre>
              <!-- The tail is the summary; this attempt's transcript is kept
                   in full on the result, so it can be taken away whole. -->
              <button type="button" class="btn btn-sm lp-control-tonal mt-2"
                      onclick={() => download(`${attempt.stage || "attempt"}-${index + 1}-${logName}`, attempt.log)}>
                {m.diagnostics_download_full_log()}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    </details>
  {/if}
        </div>
      </Tabs.Content>
      <Tabs.Content value="log">
        <div class="diagnostics-body diagnostics-log">
          {#if shownLog}
            {#if logEntries.length > 1}
              <select class="select mb-2" aria-label={m.diagnostics_log_pick()} value={shownLog.id}
                      onchange={(event) => (pickedLog = event.currentTarget.value)}>
                {#each logEntries as entry (entry.id)}<option value={entry.id}>{entry.label}</option>{/each}
              </select>
            {/if}
            <div class="flex gap-2">
              <button type="button" class="btn btn-sm lp-control-tonal-brand"
                      onclick={() => download(shownLog.name, shownLog.text)}>{m.common_download()}</button>
              <button type="button" class="btn btn-sm lp-control-tonal"
                      onclick={() => navigator.clipboard?.writeText(shownLog.text)}>{m.common_copy()}</button>
            </div>
            <pre class="log-text lp-text-secondary text-xs whitespace-pre-wrap break-words mt-2"
                 aria-label={m.diagnostics_compile_log()}>{shownLog.text}</pre>
          {:else}
            <p class="panel-muted">{m.diagnostics_no_log()}</p>
          {/if}
        </div>
      </Tabs.Content>
    {/if}
  </PanelTabs>
</section>

<style>
  /* The pane does not scroll; this body does. */
  .diagnostics-body { flex: 1 1 0; min-height: 0; overflow-y: auto; }
  /* The Log tab: the controls stay put and the transcript fills the rest of
     the pane, scrolling on its own. */
  .diagnostics-log { display: flex; flex-direction: column; overflow: hidden; }
  .diagnostics-log .log-text { flex: 1 1 0; min-height: 0; margin-bottom: 0; overflow: auto; }
  .diagnostic-head :global(.icon-control) { box-sizing: border-box; width: 32px; height: 32px; min-width: 32px; min-height: 32px; padding: 0; }
  .diagnostic-head :global(.icon-control svg) { width: 16px; height: 16px; }
  /* A collapsed group: the badge and count keep their width, the message
     takes what is left and truncates on one line. */
  .diagnostic-summary { display: flex; align-items: center; gap: 0.5rem; min-width: 0; cursor: pointer; list-style: none; }
  .diagnostic-summary::-webkit-details-marker { display: none; }
  /* A flex summary loses the browser's disclosure triangle; this puts it back. */
  .diagnostic-summary::before { content: "▸"; flex: 0 0 auto; transition: transform 0.15s; }
  details[open] > .diagnostic-summary::before { transform: rotate(90deg); }
  .diagnostic-summary > .badge, .diagnostic-summary > .panel-meta { flex: 0 0 auto; }
  .diagnostic-summary-message { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .diagnostic-entry { padding: 0.5rem 0; }
  .diagnostic-entry + .diagnostic-entry { border-top: 1px solid var(--color-divider); }
  /* Phones: the location link, the actions and the disclosure summaries are
     finger-sized. */
  @media (max-width: 767px) {
    .anchor { display: inline-flex; align-items: center; min-height: 2.75rem; }
    summary { min-height: 2.75rem; }
    .btn { min-height: 2.75rem; }
  }
</style>
