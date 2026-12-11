<script>
  // The Recent activity section of the Git panel: the connection's recent
  // transfers, newest first, grouped by the local day they ran on, and at the
  // end the last commit the project and the branch agree on, as one line. A row opens to what the transfer did: a
  // sentence, the error if it failed, and the commands it ran. Expand all and
  // Collapse all open or close every row at once. With `recent`, only the newest
  // that many show until Show all is pressed.
  // The panel reads the log again whenever the connection changes.
  import { day, since } from "../../../lib/dates.js";
  import { locale } from "../../../lib/locale.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";
  import GitSteps from "./GitSteps.svelte";

  let { status, entries = [], now = Date.now(), onhistory = null, recent = 0 } = $props();

  const synced = $derived(status?.synced ?? null);
  const web = $derived(status?.remote_web || "");
  // Show all reveals the rest for as long as this component lives.
  let showAll = $state(false);
  const complete = $derived(!recent || showAll || entries.length <= recent);
  // The newest entries come first, so the shown ones are the first few.
  const visible = $derived(complete ? entries : entries.slice(0, recent));

  // Keys of the rows the person has opened. A row's key is its time and action,
  // so a new entry at the top leaves the other rows where they are.
  let opened = $state.raw(new Set());
  // A row's key is its time and action, plus how many earlier rows share both:
  // `at` is only to the second. Counted from the oldest, it stays the same when
  // a new row arrives at the top or the oldest drops out of the log.
  const keys = $derived.by(() => {
    const seen = new Map();
    const out = new Array(entries.length);
    for (let index = entries.length - 1; index >= 0; index--) {
      const base = `${entries[index].at}|${entries[index].action}`;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      out[index] = `${base}|${count}`;
    }
    return out;
  });
  const keyOf = (entry, index) => keys[index];
  const allOpen = $derived(entries.every((entry, index) => opened.has(keyOf(entry, index))));

  function setOpen(key, isOpen) {
    if (opened.has(key) === isOpen) return;
    const next = new Set(opened);
    if (isOpen) next.add(key);
    else next.delete(key);
    opened = next;
  }

  function toggleAll() {
    opened = allOpen ? new Set() : new Set(entries.map((entry, index) => keyOf(entry, index)));
  }

  // Entries from before the two-party panel keep their names: pull-project and
  // push-project are to-repository and to-project under the old verbs.
  const NAME = {
    "to-repository": () => m.gitactions_pull(),
    "to-project": () => m.gitactions_push(),
    "pull-project": () => m.gitactions_pull(),
    "push-project": () => m.gitactions_push(),
    "sync-origin": () => m.gitactions_sync(),
    "first-sync": () => m.gitfirstsync_confirm(),
    abort: () => m.gitconflicts_abort(),
    commit: () => m.gitconflicts_commit(),
    connect: () => m.gitweb_connect(),
  };

  // Which way the transfer moved the project's files, shown before the name.
  const DIRECTION = {
    "to-repository": "arrow-up",
    "to-project": "arrow-down",
    "pull-project": "arrow-up",
    "push-project": "arrow-down",
    "sync-origin": "arrow-up-down",
    "first-sync": "link",
    connect: "link",
    commit: "git-merge",
    abort: "git-merge",
  };

  // The rows of each local day, newest day first. A day heading is the word
  // for today or yesterday, else the date as the reader's language writes it.
  const groups = $derived.by(() => {
    const today = day(now);
    const yesterday = day(new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate() - 1));
    const out = [];
    visible.forEach((entry, index) => {
      const key = day(entry.at);
      let group = out[out.length - 1];
      if (!group || group.key !== key) {
        const label = key === today ? m.gitactivity_today()
          : key === yesterday ? m.gitactivity_yesterday()
          : new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(new Date(entry.at));
        group = { key, label, items: [] };
        out.push(group);
      }
      group.items.push({ entry, index });
    });
    return out;
  });

  // A transfer that stopped on conflicts is neither a success nor a failure.
  const stopped = (entry) => entry.ok && entry.summary?.stopped === "conflicts";
  const outcome = (entry) => (!entry.ok ? m.gitactivity_outcome_failed() : stopped(entry) ? m.gitactivity_outcome_stopped() : m.gitactivity_outcome_ok());

  // What a transfer did, in one sentence, from the small fields of its answer.
  function sentence(entry) {
    const done = entry.summary ?? {};
    if (entry.action === "to-repository" || entry.action === "pull-project") {
      if (done.stopped === "conflicts") return m.gitactivity_stopped();
      if (entry.action === "to-repository" && done.pushed === "pushed") {
        return done.target === "review" ? m.gitactivity_pushed_review() : m.gitactivity_pushed();
      }
      return done.merged === "merged" ? m.web_connection_pulled_project_merged()
        : done.merged === "fast-forward" ? m.web_connection_pulled_project_fast_forward()
        : m.web_connection_pulled_project_up_to_date();
    }
    if (entry.action === "to-project" || entry.action === "push-project") {
      const files = Number(done.files ?? done.pushed?.files) || 0;
      return files ? m.web_connection_pushed_project_files({ count: files }) : m.web_connection_pushed_project_nothing();
    }
    if (entry.action === "sync-origin") {
      if (done.stopped === "conflicts") return m.gitactivity_stopped();
      return done.pushed === "pushed" ? (done.compare_url ? m.web_connection_origin_review_pushed() : m.web_connection_origin_pushed()) : m.web_connection_origin_up_to_date();
    }
    if (entry.action === "first-sync") return done.stopped === "conflicts" ? m.gitactivity_stopped() : m.web_connection_first_sync_done();
    if (entry.action === "abort") return m.gitactivity_aborted();
    if (entry.action === "commit") return m.gitactivity_committed();
    return m.gitactivity_connected();
  }
</script>

<div class="git-activity">
  <section class="git-recent" aria-label={m.gitactivity_recent_heading()}>
    {#if complete && entries.length > 1}
      <div class="git-recent-head">
        <button type="button" class="panel-meta git-toggle" onclick={toggleAll}>
          {allOpen ? m.common_collapse_all() : m.common_expand_all()}
        </button>
      </div>
    {/if}
    {#if entries.length}
      {#each groups as group (group.key)}
        <h4 class="panel-meta git-day">{group.label}</h4>
        <ul class="git-entries">
          {#each group.items as { entry, index } (keyOf(entry, index))}
            <li>
              <details class="git-entry" open={opened.has(keyOf(entry, index))} ontoggle={(event) => setOpen(keyOf(entry, index), event.currentTarget.open)}>
                <summary>
                  <span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
                  <span class="git-entry-mark" class:git-ok={entry.ok && !stopped(entry)} class:lp-text-warning={stopped(entry)} class:lp-text-error={!entry.ok}>
                    <span aria-hidden="true"><Icon name={entry.ok && !stopped(entry) ? "check" : "triangle-alert"} size={14} /></span>
                  </span>
                  <span class="sr-only">{outcome(entry)}</span>
                  {#if DIRECTION[entry.action]}<span class="git-direction panel-meta" aria-hidden="true"><Icon name={DIRECTION[entry.action]} size={14} /></span>{/if}
                  <span class="git-entry-name">{NAME[entry.action]?.() ?? entry.action}</span>
                  <span class="panel-meta git-entry-when">{(void now, since(entry.at))}</span>
                </summary>
                <div class="git-entry-body">
                  <p>{entry.ok ? sentence(entry) : m.gitweb_summary_failed()}</p>
                  {#if entry.error}<p class="panel-meta lp-text-error">{entry.error}</p>{/if}
                  <GitSteps steps={entry.steps ?? []} plain />
                </div>
              </details>
            </li>
          {/each}
        </ul>
      {/each}
      {#if !complete}
        <button type="button" class="git-action git-show-all" onclick={() => (showAll = true)}>{m.gitactivity_show_all()}</button>
      {/if}
    {:else}
      <p class="panel-meta git-when">{m.gitactivity_none()}</p>
    {/if}
  </section>

  {#if synced}
    <p class="panel-meta git-synced">
      <span class="git-synced-label">{m.gitactivity_synced_heading()}</span>
      {#if web}
        <a class="git-sha" href="{web}/commit/{synced.commit}" target="_blank" rel="noopener noreferrer">{synced.short}</a>
      {:else}
        <span class="git-sha">{synced.short}</span>
      {/if}
      <span class="git-subject" data-tip-wait="long" data-tip={synced.subject}>{synced.subject}</span>
    </p>
  {/if}

  {#if onhistory}
    <div class="git-foot">
      <button type="button" class="git-action" onclick={onhistory}>{m.gitactivity_view_history()}</button>
    </div>
  {/if}
</div>

<style>
  .git-recent { margin-top: calc(var(--spacing) * 1); }
  .git-synced { display: flex; align-items: baseline; gap: calc(var(--spacing) * 2); min-width: 0; margin: calc(var(--spacing) * 3) 0 0; }
  .git-synced-label { flex: none; }
  .git-sha { flex: none; font-family: var(--font-mono, monospace); }
  .git-subject { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-when { margin: calc(var(--spacing) * 1) 0 0; }
  .git-recent-head { display: flex; justify-content: flex-end; }
  .git-show-all { margin-top: calc(var(--spacing) * 2); }
  .git-toggle { flex: none; display: inline-flex; align-items: center; padding: .15rem .35rem; margin-inline-end: calc(var(--spacing) * -1.5); border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-toggle:hover { background: var(--color-row-hover); }
  .git-day { margin: calc(var(--spacing) * 3) 0 0; font-weight: 500; }
  .git-entries { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; }
  .git-direction { flex: none; display: inline-flex; }
  .git-entry summary { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; padding-block: calc(var(--spacing) * 1.5); cursor: pointer; list-style: none; }
  .git-entry summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  @media (prefers-reduced-motion: reduce) { .git-chev { transition: none; } }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-entry-mark { flex: none; }
  .git-ok { color: var(--color-success-text); }
  .git-entry-name { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-entry-when { flex: none; }
  .git-entry-body { padding: 0 0 calc(var(--spacing) * 2) calc(var(--spacing) * 6); overflow-wrap: anywhere; }
  .git-entry-body p { margin: 0 0 calc(var(--spacing) * 1); }
  .git-foot { margin-top: calc(var(--spacing) * 3); padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-action { display: inline-flex; align-items: center; padding: .15rem .35rem; margin-inline-start: calc(var(--spacing) * -1.5); border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover { background: var(--color-row-hover); }
  a { color: var(--color-link); }
  @media (max-width: 767px) { .git-action, .git-toggle { min-height: 2.75rem; } }
</style>
