<script>
  import { basename } from "../../lib/file-manager.js";
  import { m } from "../../lib/paraglide/messages.js";

  /** @type {{ path: string, url: string }} */
  let { path, url } = $props();
  const isPdf = $derived(path.toLowerCase().endsWith(".pdf"));
  const isDisplayableImage = $derived(/\.(?:png|jpg|jpeg|gif|svg|webp)$/i.test(path));
</script>

<div class="figureview">
  {#if !isDisplayableImage && !isPdf}
    <div class="notyet">
      <p class="lp-text-secondary text-sm">{m.readerd_figure_not_displayable({ name: basename(path) })}</p>
    </div>
  {:else if !url}
    <p>{m.readerd_figure_fetching({ path: path })}</p>
  {:else if isPdf}
    <object data={url} type="application/pdf" title={path}>
      <p>{path}</p>
    </object>
  {:else}
    <img src={url} alt={path} />
  {/if}
</div>
