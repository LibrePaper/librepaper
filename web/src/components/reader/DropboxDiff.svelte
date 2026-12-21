<script>
  import { m } from "../../lib/paraglide/messages.js";
  import { wordDiff } from "../../lib/word-diff.js";

  let { local = "", remote = "" } = $props();
  const changes = $derived(wordDiff(local, remote, { scanLimit: 20000, timeout: 1000 }));

  function segments(text, startKey, endKey, changedKind) {
    const output = [];
    let cursor = 0;
    for (const change of changes) {
      const start = change[startKey];
      const end = change[endKey];
      if (start > cursor) output.push({ type: "plain", text: text.slice(cursor, start) });
      if (end > start) output.push({ type: changedKind, text: text.slice(start, end) });
      cursor = end;
    }
    if (cursor < text.length) output.push({ type: "plain", text: text.slice(cursor) });
    return output;
  }
</script>

<section class="dropbox-diff" aria-label={m.dropbox_view_diff()}>
  <section class="version local-version" aria-labelledby="dropbox-diff-local">
    <h4 id="dropbox-diff-local">{m.dropbox_diff_local()}</h4>
    <pre><code>{#each segments(local, "fromA", "toA", "deletion") as segment, index (`local:${index}`)}{#if segment.type === "deletion"}<del>{segment.text}</del>{:else}{segment.text}{/if}{/each}</code></pre>
  </section>
  <section class="version remote-version" aria-labelledby="dropbox-diff-remote">
    <h4 id="dropbox-diff-remote">{m.dropbox_diff_remote()}</h4>
    <pre><code>{#each segments(remote, "fromB", "toB", "insertion") as segment, index (`remote:${index}`)}{#if segment.type === "insertion"}<ins>{segment.text}</ins>{:else}{segment.text}{/if}{/each}</code></pre>
  </section>
</section>

<style>
  .dropbox-diff { display: grid; gap: calc(var(--spacing) * 2); min-width: 0; }
  .version { min-width: 0; }
  h4 { margin: 0 0 calc(var(--spacing) * .75); font-size: var(--text-sm); font-weight: 600; }
  pre { max-width: 100%; max-height: 20rem; margin: 0; overflow: auto; border: 1px solid var(--color-border); border-radius: var(--radius-base); padding: var(--spacing); background: var(--color-sidebar); color: var(--color-text); font: inherit; font-family: var(--font-mono, ui-monospace, monospace); font-size: var(--text-sm); line-height: 1.5; tab-size: 2; }
  code { white-space: pre-wrap; overflow-wrap: anywhere; }
  del, ins { border-radius: .15em; text-decoration-thickness: .1em; }
  del { color: var(--color-danger-text); background: color-mix(in srgb, var(--color-danger-solid) 12%, transparent); }
  ins { color: var(--color-success-text); background: color-mix(in srgb, var(--color-success-solid) 12%, transparent); }
</style>
