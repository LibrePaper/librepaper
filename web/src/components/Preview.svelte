<script>
  import { onMount, untrack } from "svelte";
  import { mode, onMode, onPalette, paperMode, onPaper } from "../lib/theme.js";
  import { createFrameMessageReceiver } from "../lib/frame-messages.js";
  import { documentFonts } from "../lib/document-fonts.js";
  import { m } from "../lib/paraglide/messages.js";
  // The document, on its own origin, in a frame.
  //
  // Nothing here can touch it: the agent injected into it does the DOM work
  // and reports back. Anchoring stays on this side -- the agent sends text,
  // this sends back the offsets to paint.
  //
  // Everything arriving from the frame is untrusted. The injected agent
  // shares an origin with the document, and a hostile document can rewrite it.
  //
  // `controls` is whatever the format in the frame can be asked for -- page,
  // zoom, search and a cursor tool for a PDF, nothing for flowing HTML. It is
  // a snippet rather than anything this component knows about, and it stands
  // in a slim band across the top of the pane, above the frame and never over
  // it, so no control can cover a page. The pane is a column: the band takes
  // the height it needs and the frame the rest, and a format whose snippet
  // renders nothing leaves the frame the whole pane, so it loses no height at
  // all. What is being previewed is said in the Files pane, by the eye beside
  // the file, rather than spelled out again here.
  //
  // `notice` is a chip naming the file the pane shows when the open file is
  // drawn inside the file that includes it. It sits in its own slim band under
  // the controls rather than over the frame, for the same reason the controls
  // do: nothing may cover a page, least of all at phone width.
  //
  // A thin progress line along the top edge signals a render under way without
  // covering the document, and nothing shows for renders under the
  // steady-busy threshold.
  let { src, docsOrigin, onmessage, onload, grabbing = false, away = false, controls, notice, cover, status, dimmed = false, busy = false, progress = null, id = undefined, role = undefined, labelledby = undefined } = $props();

  let frame = $state(null);
  let viewport = $state(null);
  let heldWidth = $state(0);
  let heldHeight = $state(0);
  let receiver;
  onMount(() => {
    receiver = createFrameMessageReceiver({
      getFrame: () => frame,
      getSrc: () => src,
      getDocsOrigin: () => docsOrigin,
      onmessage: (message) => onmessage?.(message),
    });
    window.addEventListener("message", receiver.receive);
    const observer = new ResizeObserver(() => {
      if (away || !viewport) return;
      // A frame reshaped to nothing reports zero; holding that would make the
      // next restore put the frame back at no size.
      const width = viewport.clientWidth;
      const height = viewport.clientHeight;
      if (width > 0 && height > 0) {
        heldWidth = width;
        heldHeight = height;
      }
    });
    observer.observe(viewport);
    const stopMode = onMode(() => sendTheme());
    const stopPaper = onPaper(() => sendTheme());
    const stopPalette = onPalette(() => sendTheme());
    const standard = () => document.fullscreenElement === frame;
    const current = () => standard() || /** @type {any} */ (document).webkitFullscreenElement === frame;
    let presenting = false;
    const changed = () => {
      const on = !!frame && current();
      if (on === presenting) return;
      presenting = on;
      tell({ type: "viewer-present", on });
    };
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("webkitfullscreenchange", changed);
      stopMode();
      stopPaper();
      stopPalette();
      window.removeEventListener("message", receiver.receive);
      receiver.dispose();
      observer.disconnect();
    };
  });

  /// `transfer` is for the one message that carries megabytes: a LaTeX
  /// document's pages arrive as PDF bytes, and handing the buffer over rather
  /// than copying it saves the copy on every recompile. Everything else is
  /// small and is cloned, as it always was.
  export function tell(message, transfer) {
    if (!frame?.contentWindow) return false;
    let target;
    let trusted;
    try {
      target = new URL(src, location.href);
      trusted = new URL(docsOrigin, location.href).origin;
    } catch {
      return false;
    }
    if (!trusted || target.origin !== trusted) return false;
    frame.contentWindow.postMessage({ librepaper: true, ...message }, trusted, transfer);
    return true;
  }

  // The pane can return from away at the size it had, so no resize reaches the
  // frame and WebKit may leave it unpainted. Ask it to repaint on the way back.
  let wasAway = untrack(() => away);
  $effect(() => {
    const now = away;
    const returned = wasAway && !now;
    wasAway = now;
    if (returned) untrack(() => tell({ type: "repaint" }));
  });

  /// The theme as the frame should show it: the mode, and the paper the
  /// preview is drawn on. Sent when either changes and once the frame loads.
  function sendTheme() {
    return tell({ type: "theme", mode: mode(), paper: paperMode(), surface: editorSurface() });
  }

  /// The bundled document fonts, as bytes for the frame to register. Sent when
  /// the frame loads, not with the theme: no transfer list, so the buffers stay
  /// here and the next frame load can send them again.
  async function sendFonts() {
    const faces = await documentFonts();
    if (faces.length) tell({ type: "fonts", faces });
  }

  /// The editor's surface (background and text) as resolved colours, read from
  /// the theme tokens the editor itself uses, so the preview sits on the same
  /// ground in every palette. Null when the preview paper stays light in a dark
  /// app: the frame then keeps the house light paper.
  function editorSurface() {
    if (mode() === "dark" && paperMode() === "light") return null;
    const probe = document.createElement("div");
    probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;background-color:var(--color-shell);color:var(--color-text)";
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const surface = { paper: style.backgroundColor, ink: style.color };
    probe.remove();
    return surface;
  }

  /// Presentation mode. A message carries no user activation, so the frame
  /// cannot go fullscreen itself; this has to run inside the click, with
  /// nothing awaited first. The frame is told once the browser has actually
  /// changed state, which also covers leaving with Escape.
  export function present() {
    if (!frame) return;
    if (frame.requestFullscreen) frame.requestFullscreen().catch(() => {});
    else frame.webkitRequestFullscreen?.();
  }

  /// Where "Focus Preview" goes. The frame rather than the section around it:
  /// focusing the iframe puts the keyboard inside the document, so the arrow
  /// keys scroll the pages instead of whatever was focused behind them.
  export function focus() {
    frame?.focus();
  }

</script>

<section class={["viewport", { away }]} bind:this={viewport} inert={away} id={id} role={role} aria-labelledby={labelledby} aria-label={labelledby ? undefined : m.common_preview()}
         style:--held-width="{heldWidth}px" style:--held-height="{heldHeight}px">
  {#if busy}
    <div class="render-line" role="progressbar" aria-label={m.preview_rendering_label()} aria-valuemin="0" aria-valuemax={progress ? progress.total : undefined} aria-valuenow={progress ? progress.done : undefined}>
      <span class={["render-line-bar", { indeterminate: !progress }]} style:width={progress ? `${Math.min(100, (progress.done / progress.total) * 100)}%` : null}></span>
    </div>
  {/if}
  {@render controls?.()}
  {#if notice}<div class="notice-band">{@render notice()}</div>{/if}
  <!-- Laid over the frame rather than replacing it: the frame keeps its real
       size underneath, so a page drawn while this is up is drawn to fit. -->
  {#if cover}<div class="cover">{@render cover()}</div>{/if}
  {@render status?.()}
  <!-- allow-same-origin refers to the document's own origin, not this one, so
       the agent can read the document while the document can read nothing
       here. While a separator is being dragged the frame is deafened: it
       swallows pointer events while it has them, and the drag would be lost
       over it. -->
  {#key src}
    <iframe
      bind:this={frame}
      title={m.common_document()}
      {src}
      onload={() => {
        receiver?.frameLoaded();
        onload?.();
        tell({ type: "reader-ready" });
        sendTheme();
        sendFonts();
      }}
      class={{ dimmed }}
      style:pointer-events={grabbing ? "none" : null}
      allow="fullscreen"
      sandbox="allow-same-origin allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms"
    ></iframe>
  {/key}
</section>

<style>
  /* The last result stays up, dimmed, while a local run works on the next. */
  iframe {
    transition: opacity 150ms ease;
  }
  iframe.dimmed {
    opacity: .55;
  }

  .cover {
    position: absolute;
    inset: 0;
    z-index: 8;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--color-preview);
  }

  .notice-band {
    display: flex;
    flex: none;
    justify-content: flex-end;
    padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2);
    min-width: 0;
  }

  .notice-band :global(.notice-chip) {
    display: inline-flex;
    align-items: center;
    gap: calc(var(--spacing) * 1);
    max-width: 100%;
    min-width: 0;
    padding: calc(var(--spacing) * 0.5) calc(var(--spacing) * 2);
    border-radius: var(--radius-base);
    background: var(--color-row-hover);
    color: var(--color-text-secondary);
    font-size: var(--text-xs);
  }

  .notice-band :global(.notice-chip > span) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .render-line {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 2px;
    overflow: hidden;
    pointer-events: none;
    z-index: 9;
  }

  .render-line-bar {
    height: 100%;
    background: var(--color-brand);
    transition: width 120ms linear;
  }

  .render-line-bar.indeterminate {
    width: 35%;
    animation: render-sweep 1.1s ease-in-out infinite;
  }

  @keyframes render-sweep {
    from { transform: translateX(-100%); }
    to { transform: translateX(285%); }
  }

  @media (prefers-reduced-motion: reduce) {
    .render-line-bar.indeterminate {
      animation: none;
      width: 100%;
      opacity: .5;
    }
  }
</style>
