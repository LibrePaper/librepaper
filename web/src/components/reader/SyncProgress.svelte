<script>
  import { locale } from "../../lib/locale.js";
  import { m } from "../../lib/paraglide/messages.js";

  let { progress = null, onCancel = null, onRetry = null } = $props();
  const running = $derived(progress?.phase === "applying" || progress?.phase === "retrying");
  const cancelled = $derived(progress?.phase === "cancelled");
  // A failure that names no file and cannot be retried has nothing to add to the panel's error.
  const stopped = $derived(cancelled || (progress?.phase === "failed" && Boolean(progress.failedPath || onRetry)));
  const number = (value) => value.toLocaleString(locale());
</script>

{#if running}
  <div class="sync-progress">
    <p class="panel-meta" role="status">
      {progress.total ? m.syncprogress_files({ completed: number(progress.completed), total: number(progress.total) }) : m.dropbox_busy()}
    </p>
    {#if onCancel}
      <button type="button" class="btn btn-sm" onclick={() => onCancel()}>{m.common_cancel()}</button>
    {/if}
  </div>
{:else if stopped}
  <div class="sync-progress">
    {#if cancelled}
      <p class="panel-meta" role="status">{m.syncprogress_cancelled()}</p>
    {:else if progress.failedPath}
      <p class="panel-meta lp-text-error" role="status">{m.syncprogress_failed_path({ path: progress.failedPath })}</p>
    {/if}
    {#if onRetry}
      <button type="button" class="btn btn-sm lp-control-tonal-brand" onclick={() => onRetry()}>{m.common_retry()}</button>
    {/if}
  </div>
{/if}

<style>
  .sync-progress { display: flex; align-items: center; flex-wrap: wrap; gap: calc(var(--spacing) * 2); }
</style>
