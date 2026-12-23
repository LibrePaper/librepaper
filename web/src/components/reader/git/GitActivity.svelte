<script>
  // The History tab of the Sync panel: every transfer this browser ran with the
  // target, newest first, grouped by the local day they ran on. Each row reads
  // as a past-tense label with its time, and opens to what it did.
  import { day } from "../../../lib/dates.js";
  import { locale } from "../../../lib/locale.js";
  import { m } from "../../../lib/paraglide/messages.js";
  import Icon from "../../Icon.svelte";

  let { entries = [], now = Date.now(), onhistory = null } = $props();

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

  // The rows of each local day, newest day first. A day heading is the word
  // for today or yesterday, else the date as the reader's language writes it.
  const groups = $derived.by(() => {
    const today = day(now);
    const yesterday = day(new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate() - 1));
    const out = [];
    entries.forEach((entry, index) => {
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

  // An entry is a pull into the project or a push to the target.
  const pulled = (entry) => entry.action === "to-project";

  function label(entry) {
    const count = entry.summary?.files;
    if (pulled(entry)) return count ? m.gitactivity_label_pulled_files({ count }) : m.gitactivity_label_pulled();
    return count ? m.gitactivity_label_pushed_files({ count }) : m.gitactivity_label_pushed();
  }

  // The time alone within a day group, and the full date and time for its tip.
  const clock = (at) => new Intl.DateTimeFormat(locale(), { hour: "numeric", minute: "2-digit" }).format(new Date(at));
  const stamp = (at) => new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(new Date(at));

  // What a transfer did, in one sentence.
  function sentence(entry) {
    if (entry.detail) return entry.detail;
    const count = entry.summary?.files;
    if (pulled(entry)) return count ? m.web_connection_pushed_project_files({ count }) : m.gitactivity_label_pulled();
    return label(entry);
  }
</script>

<div class="git-activity">
  <section class="git-recent" aria-label={m.gitactivity_recent_heading()}>
    {#if entries.length}
      {#each groups as group (group.key)}
        <h4 class="panel-meta git-day">{group.label}</h4>
        <ul class="git-entries">
          {#each group.items as { entry, index } (keyOf(entry, index))}
            <li>
              <details class="git-entry">
                <summary>
                  <span class="git-chev" aria-hidden="true"><Icon name="chevron-right" size={14} /></span>
                  <span class="sr-only">{m.gitactivity_outcome_ok()}</span>
                  <span class="git-direction panel-meta" aria-hidden="true"><Icon name={pulled(entry) ? "arrow-down" : "arrow-up"} size={14} /></span>
                  <span class="git-entry-name">{label(entry)}</span>
                  <span class="panel-meta git-entry-when" data-tip={stamp(entry.at)}>{clock(entry.at)}</span>
                </summary>
                <div class="git-entry-body">
                  <p>{sentence(entry)}</p>
                </div>
              </details>
            </li>
          {/each}
        </ul>
      {/each}
    {:else}
      <p class="panel-meta git-when">{m.gitactivity_none()}</p>
    {/if}
  </section>

  {#if onhistory}
    <div class="git-foot">
      <button type="button" class="git-action" onclick={onhistory}>{m.gitactivity_view_history()}</button>
    </div>
  {/if}
</div>

<style>
  .git-recent { margin-top: calc(var(--spacing) * 1); }
  .git-when { margin: calc(var(--spacing) * 1) 0 0; }
  .git-day { margin: calc(var(--spacing) * 3) 0 0; font-weight: 500; }
  .git-entries { margin: calc(var(--spacing) * 1) 0 0; padding: 0; list-style: none; }
  .git-entry summary { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; padding-block: calc(var(--spacing) * 1); cursor: pointer; list-style: none; }
  .git-entry summary::-webkit-details-marker { display: none; }
  .git-chev { flex: none; display: inline-flex; transition: transform .15s; }
  @media (prefers-reduced-motion: reduce) { .git-chev { transition: none; } }
  details[open] > summary .git-chev { transform: rotate(90deg); }
  .git-direction { flex: none; display: inline-flex; }
  .git-entry-name { flex: 1 1 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .git-entry-when { flex: none; font-variant-numeric: tabular-nums; }
  .git-entry-body { padding: 0 0 calc(var(--spacing) * 2) calc(var(--spacing) * 6); overflow-wrap: anywhere; }
  .git-entry-body p { margin: 0 0 calc(var(--spacing) * 1); }
  .git-foot { margin-top: calc(var(--spacing) * 3); padding-top: calc(var(--spacing) * 3); border-top: 1px solid var(--color-divider); }
  .git-action { display: inline-flex; align-items: center; padding: .15rem .35rem; margin-inline-start: calc(var(--spacing) * -1.5); border: 0; border-radius: .25rem; background: none; color: var(--color-link); font: inherit; cursor: pointer; }
  .git-action:hover { background: var(--color-row-hover); }
  @media (max-width: 767px) { .git-action { min-height: 2.75rem; } }
</style>
