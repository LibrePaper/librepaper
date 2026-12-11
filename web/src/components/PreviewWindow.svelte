<script>
  import { onDestroy, onMount } from "svelte";
  import Preview from "./Preview.svelte";
  import PreviewControls from "./PreviewControls.svelte";
  import { onMode } from "../lib/theme.js";
  import { openWindowLink } from "../lib/reader/preview-window.js";
  import { desktop, shellAction } from "../lib/desktop/client.js";
  import { m } from "../lib/paraglide/messages.js";
  // The preview in a window of its own, opened from the editor. The editor
  // owns the document and the state; this window hosts the same frame and
  // relays what passes through it, so the editor and the frame stay one
  // conversation whichever window the preview is in.
  //
  // The editor may never come. Without a source within WAIT_MS the window says
  // so, rather than waiting on a blank page forever.
  const WAIT_MS = 4000;

  let { id } = $props();

  let src = $state(null);
  let docsOrigin = $state(null);
  // "waiting" until the editor sends a source, "open" once it has, and
  // "closed" when the editor asks for the window to go or never answers.
  let phase = $state("waiting");
  let viewerView = $state(null);
  let viewerTool = $state("select");
  let findAsk = $state(0);
  let darkNow = $state(false);
  $effect(() => onMode((next) => (darkNow = next === "dark")));

  let preview = $state(null);
  let link = null;
  let timer = null;

  function fromFrame(message) {
    switch (message.type) {
      case "viewer-state":
        viewerView = message.drawn
          ? {
              mode: String(message.mode || "auto"), scale: Number(message.scale) || null,
              page: message.page, pages: message.pages, sidebar: message.sidebar, spread: message.spread,
              invert: message.invert, presenting: message.presenting, find: message.find,
            }
          : null;
        break;
      case "viewer-find-open":
        findAsk += 1;
        break;
    }
    // Everything goes back to the editor, which decides what it means there.
    link?.frame(message);
  }

  function onSource(source) {
    if (source.src !== src) {
      // A new document is a new frame, which has nothing drawn in it yet.
      viewerView = null;
      viewerTool = "select";
      findAsk = 0;
    }
    src = source.src;
    docsOrigin = source.docsOrigin;
    document.title = m.previewwindow_title({ name: source.title || "LibrePaper" });
    phase = "open";
  }

  async function closeWindow() {
    link?.dispose();
    link = null;
    if (desktop()) await shellAction("close-window").catch(() => {});
    else window.close();
    // A window the browser would not close still shows that it is done.
    phase = "closed";
  }

  onMount(() => {
    link = openWindowLink({
      id,
      onSource,
      onTell: (message) => preview?.tell(message),
      onClose: () => void closeWindow(),
      onFocus: () => window.focus(),
    });
    link.hello();
    timer = setTimeout(() => {
      if (phase === "waiting") phase = "closed";
    }, WAIT_MS);
  });

  onDestroy(() => {
    clearTimeout(timer);
    link?.dispose();
    link = null;
  });

  function leaving() {
    link?.bye();
  }
</script>

<svelte:window onpagehide={leaving} />

{#snippet previewControls()}
  {#if viewerView}
    <PreviewControls view={viewerView} tool={viewerTool} dark={darkNow} {findAsk}
      send={(message) => {
        // The inversion is also a preference, which the editor keeps.
        if (message.type === "viewer-invert") link?.frame({ type: "viewer-invert-chosen", invert: message.invert });
        return preview?.tell(message);
      }}
      onmode={(nextMode) => {
        // Optimistic, so the select does not snap back while the page is redrawn.
        viewerView = { ...viewerView, mode: nextMode };
        preview?.tell({ type: "viewer-scale", mode: nextMode });
      }}
      ontool={(next) => {
        viewerTool = next;
        preview?.tell({ type: "viewer-tool", tool: next });
      }}
      onpresent={() => preview?.present()}
      downloads={[]} ondownload={() => {}} />
  {/if}
{/snippet}

<div class="preview-window">
  {#if phase === "closed"}
    <p class="message lp-text-secondary text-sm">{m.previewwindow_closed()}</p>
  {:else if phase === "waiting" || !src}
    <p class="message lp-text-secondary text-sm">{m.previewwindow_waiting()}</p>
  {:else}
    <Preview bind:this={preview} {src} {docsOrigin} onmessage={fromFrame} onload={() => link?.load()} controls={previewControls}
             notice={undefined} cover={undefined} status={undefined} />
  {/if}
</div>

<style>
  /* The frame takes the whole window: the root is the viewport, and the
     preview's own pane is a flex child of it. */
  .preview-window {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
    min-height: 0;
  }

  .message {
    flex: 1 1 auto;
    display: grid;
    place-items: center;
    margin: 0;
    padding: 1.5rem;
    text-align: center;
  }
</style>
