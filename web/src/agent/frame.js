// The half of the reader that lives inside the document.
//
// Documents are served from their own origin, so the sidebar cannot reach into
// them any more. This script is injected into every document and does the work
// that needs the DOM: read the text, paint highlights, report selections. It
// talks to the sidebar over postMessage and holds no opinions of its own --
// anchoring is still decided in the sidebar, which sends back offsets.
//
// It shares an origin with the document, so a hostile document could tamper
// with it. That is why the sidebar treats everything arriving from here as
// untrusted input rather than as fact.

import { createKatexCache, createKatexLoader, createMathTypesetter, forgetRenderedFormula, prepareMathMorph } from "../lib/math.js";
import { createDiagramCache, createDiagramRenderer, createMermaidLoader, createMermaidMathLoader } from "../lib/mermaid.js";
import { installCitationPopup } from "./citation-popup.js";
import { perfEnd, perfStart } from "../lib/perf-marks.js";
import { shiftAnnotationRanges } from "../lib/shift-annotation-ranges.js";
import { parseSourcepos } from "../lib/sourcepos.js";
import { watchPinch } from "../lib/pinch.js";
import { linkedScrollTop, surroundingHeadings } from "../lib/heading-scroll.js";
import { morphChildren } from "./morph.js";

(() => {
  // Where this agent is allowed to speak. It is injected into a document on
  // the documents origin, and what it sends back is the document's own text:
  // the passage under the caret, the selection, the projection of the page.
  // Falling back to "*" meant that a page framed by anyone at all was handed
  // all of it. There is exactly one reader entitled to hear from this agent,
  // it is named when the script is injected, and without that name the agent
  // says nothing rather than saying it to everybody.
  const script = /** @type {HTMLScriptElement | null} */ (document.currentScript);
  const readerParameter = script ? new URL(script.src).searchParams.get("reader") : null;
  let READER = "";
  try { READER = readerParameter ? new URL(readerParameter).origin : ""; } catch { READER = ""; }
  let table = null; // {nodes, starts, index, joined}

  // The observer that republishes on the document's own edits (armed in
  // watch()). Painting highlights mutates the DOM too, and left running the
  // observer cannot tell our own brushwork
  // from the document changing under us. `quietly` disconnects around such a
  // mutation and discards whatever records piled up meanwhile, so only the
  // document's own changes ever reach republish(). It can be called before
  // watch() has run -- a highlight can arrive before the document settles --
  // in which case there is nothing to suspend.
  let observer = null;
  function quietly(fn) {
    if (!observer) {
      fn();
      return;
    }
    observer.disconnect();
    fn();
    observer.takeRecords();
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  }

  // The styles of the page being shown. The frame is an empty shell and the
  // whole document -- head and body -- arrives over
  // the channel, so the head has to be installed here or every document would
  // render as unstyled HTML. Only `<style>` and `<link rel=stylesheet>` are
  // taken, and the title: nothing else in a head is this frame's to run.
  let installed = "";
  let installedNodes = [];
  // The paper the preview is drawn on, set by the reader's theme message.
  // Light until the reader says otherwise.
  let paper = "light";
  // Whether the frame set data-theme on the root itself. An attribute the
  // document supplied is never changed.
  let themeSetByFrame = false;
  // The reader's own surface colours ({ paper, ink }), or null for the house
  // defaults. They override the house variables on both :root and .lp-dark.
  let surface = null;
  // The `sources` the current preview's data-sourcepos tags name (project
  // paths, or null for a bundled package), or null when the render gave none.
  let previewSources = null;
  function setSurface(next) {
    const ok = (value) => typeof value === "string" && value.length > 0 && value.length < 200;
    const wanted = next && ok(next.paper) && ok(next.ink) ? { paper: next.paper, ink: next.ink } : null;
    if (wanted?.paper === surface?.paper && wanted?.ink === surface?.ink) return;
    surface = wanted;
    applyPaper();
  }
  function applyPaper() {
    const root = document.documentElement;
    if (surface) {
      root.style.setProperty("--lp-paper", surface.paper);
      root.style.setProperty("--lp-ink", surface.ink);
    } else {
      root.style.removeProperty("--lp-paper");
      root.style.removeProperty("--lp-ink");
    }
    root.classList.toggle("librepaper-dark", paper === "dark");
    // The house stylesheet redefines its colour variables under .lp-dark.
    root.classList.toggle("lp-dark", paper === "dark");
    if (themeSetByFrame) root.dataset.theme = paper;
  }
  function setPaper(next) {
    if ((next !== "light" && next !== "dark") || next === paper) return;
    paper = next;
    applyPaper();
    // Drawn diagrams are in the palette of the old paper. `diagrams` is first
    // used from the message listener, which runs only after this module has
    // finished, so the const is always initialized by then.
    diagrams.retheme();
    // The washes are mixed from the paper, so the marks are painted again.
    if (lastRanges.length) highlight(lastRanges);
  }
  // Live previews sit in a reading canvas owned by the shell. Keep this style
  // separate from the document's own stylesheet so published pages and
  // typst's generated rules remain untouched. adoptStyles keeps it appended
  // after the document styles and it only applies while previewing flow HTML.
  const previewCanvasStyle = `
    /* The paper follows the reader's theme. The theme arrives by message and
       is applied as the librepaper-dark class: WebKit answers a frame's
       prefers-color-scheme from the system rather than from the page around
       it, so these rules key on the class and never on the media query. Only
       the root defaults change, and the flow body. A document that colours its
       own body or text keeps its colours. Downloads and published HTML never
       load these rules. */
    /* The layout is the same on either paper. Only the colours differ. */
    html.librepaper-preview.librepaper-flow body {
      box-sizing: border-box;
      width: 100%;
      max-width: none;
      min-height: 100vh;
      margin: 0;
      padding: 32px 40px;
    }
    html.librepaper-preview.librepaper-flow img {
      max-width: 100%;
      height: auto;
    }
    @media (max-width: 640px) {
      html.librepaper-preview.librepaper-flow body {
        padding: 24px 20px;
      }
    }
    /* Documents in the house style (librepaper-house: the root carries the
       house variables) colour themselves, and go dark through .lp-dark. The
       rules below are for documents with styles of their own, such as a
       Quarto page rendered by the paired app. */
    /* Light paper, the default. Its ink is set here too, so a dark reader does
       not hand the body light text on the white page. */
    html.librepaper-preview:not(.librepaper-dark) { color-scheme: light; }
    html.librepaper-preview:not(.librepaper-dark):not(.librepaper-house) { background-color: #fff; color: #000; }
    /* House documents sit on the reader's editor surface when the reader sends
       it (--lp-paper and --lp-ink are then set on the root), and on the house
       paper otherwise. */
    html.librepaper-preview.librepaper-house { background-color: var(--lp-paper); color: var(--lp-ink); }
    html.librepaper-preview:not(.librepaper-dark):not(.librepaper-house).librepaper-flow body { color: #000; background: #fff; }
    /* Dark paper. Flow images stay white, so a transparent plot drawn for white
       paper remains readable, and Typst's paged SVG output is pages of paper. */
    html.librepaper-preview.librepaper-dark { color-scheme: dark; }
    html.librepaper-preview.librepaper-dark:not(.librepaper-house) { background-color: #1c1f1e; color: #e4e7e5; }
    html.librepaper-preview.librepaper-dark:not(.librepaper-house).librepaper-flow body { color: #e4e7e5; background: #1c1f1e; }
    html.librepaper-preview.librepaper-dark:not(.librepaper-house).librepaper-flow img { background-color: #fff; }
    html.librepaper-preview.librepaper-dark svg.typst-doc { background-color: #fff; }
    /* Code is coloured by the document for white paper. Blocks stay light, like
       images, so their syntax colours keep their contrast. Inline code takes
       the paper's ink on a faint chip, whatever colours the document gave it. */
    html.librepaper-preview.librepaper-dark:not(.librepaper-house).librepaper-flow :is(pre, div.sourceCode) { background-color: #f2f4f7; color: #1a1d21; }
    html.librepaper-preview.librepaper-dark:not(.librepaper-house).librepaper-flow :not(pre) > code { background-color: rgb(255 255 255 / 0.1); color: inherit; }
    :where(html.librepaper-preview.librepaper-flow li:has(
      > input[type="checkbox"]:first-child,
      > label:first-child > input[type="checkbox"]:first-child,
      > p:first-child > input[type="checkbox"]:first-child,
      > p:first-child > label:first-child > input[type="checkbox"]:first-child
    ))::marker { content: none; }
    html.librepaper-preview.librepaper-flow input[data-lp-compiler-task] {
      accent-color: var(--lp-accent);
      margin: 0 .45em 0 -1.4rem;
      vertical-align: -.1em;
    }
    /* Shared Quarto results: the saved output of a collaborator's run under
       each code cell of the draft. Output whose code changed since is faded
       and marked on its left, so it never passes for current output. */
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output { margin: 0.5em 0 1em; }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output img { max-width: 100%; height: auto; }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output pre,
    html.librepaper-preview:not(.librepaper-house).librepaper-flow .lp-cell-output pre,
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output pre code,
    html.librepaper-preview:not(.librepaper-house).librepaper-dark.librepaper-flow .lp-cell-output pre { background: none; border: 0; box-shadow: none; border-radius: 0; padding: 0; margin: 0.25em 0; }
    html.librepaper-preview:not(.librepaper-house).librepaper-dark.librepaper-flow .lp-cell-output :is(pre, pre code) { background: transparent; color: inherit; }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output table { border-collapse: collapse; }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output :is(th, td) { padding: 0.25em 0.6em; border-bottom: 1px solid rgb(127 127 127 / 0.35); }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output thead th { font-weight: bold; border-bottom: 1px solid rgb(127 127 127 / 0.8); }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output :is(figure, figcaption) { text-align: center; }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output figcaption { font-size: 0.85em; opacity: 0.7; }
    html.librepaper-preview:not(.librepaper-house) .lp-cell-output-stale { opacity: 0.5; border-left: 3px dashed currentColor; padding-left: 0.75em; }
    html.librepaper-preview .lp-mermaid { margin: 1em 0; text-align: center; }
    html.librepaper-preview .lp-mermaid svg { max-width: 100%; height: auto; }
    html.librepaper-preview .lp-mermaid figcaption { font-size: 0.85em; opacity: 0.7; }
    html.librepaper-preview .lp-results-note { font-size: 0.85em; opacity: 0.7; }
  `;
  const previewStyle = document.createElement("style");
  previewStyle.dataset.librepaperPreview = "canvas";
  previewStyle.textContent = previewCanvasStyle;

  // Math arrives as TeX in tagged spans and is typeset here, with a KaTeX
  // fetched from this origin the first time a document needs one. The path is
  // written in at build time, beside the copy of KaTeX the build made.
  const loadKatex = createKatexLoader({ base: __KATEX__, document, window });
  // One cache of rendered formulas for the live preview.
  const katexCache = createKatexCache();
  const typesetMath = createMathTypesetter({ base: __KATEX__, document, window, load: loadKatex, cache: katexCache });
  // Mermaid diagrams, drawn the same way: a cache of drawn SVG shared by the
  // live body and the detached page, and a loader for Mermaid itself, which
  // is fetched from this origin the first time a document has a diagram. The
  // math plugin for formulas in diagrams is fetched only for a diagram that
  // has one.
  const diagrams = createDiagramRenderer({
    document,
    window,
    load: createMermaidLoader({ base: __MERMAID__, document, window }),
    loadMath: createMermaidMathLoader({ base: __MERMAID__, document, window }),
    cache: createDiagramCache(),
    theme: () => (document.documentElement.classList.contains("librepaper-dark") ? "dark" : "default"),
  });

  // The one mark this file draws that is not the document's: the ring around
  // whichever annotation the sidebar has singled out. Installed once, up
  // front: unlike the document's own styles, nothing here ever needs to
  // change, and it survives every body replacement `adoptStyles` does for a
  // live preview.
  const markStyle = document.createElement("style");
  markStyle.dataset.librepaperMarks = "1";
  markStyle.textContent = `
    /* The span a jump from the source has just landed on, painted for about a
       second by flashLanding. The Custom Highlight API draws it where it is
       supported; elsewhere nothing is drawn. */
    ::highlight(librepaper-landing) {
      background-color: rgb(230 159 0 / 0.35);
    }
    /* The annotation the sidebar has singled out: a ring around every piece
       of its passage, so that it stands out from the wash the others sit
       under. */
    mark[data-librepaper][data-librepaper-selected] {
      outline: 2px solid #0072b2;
      outline-offset: 1px;
      border-radius: 2px;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }
    /* On dark paper the blue is lifted to a sky blue, which stands out on the
       dark ground. */
    html.librepaper-dark mark[data-librepaper][data-librepaper-selected] {
      outline-color: #56b4e9;
    }
    /* A figure whose bytes have not reached this frame yet, as on a page kept
       from an earlier visit: its space is held without a broken-image icon
       until the render that brings the bytes replaces the page. */
    img[src^="about:blank#librepaper-asset="] {
      visibility: hidden;
    }
  `;
  document.head.appendChild(markStyle);

  // Hovering a citation shows its bibliography entry. This is an author aid
  // for the preview only: saved pages carry no scripts, so it lives here, not
  // in the document.
  installCitationPopup({ document, window, quietly });

  // LaTeXML picks its colours by prefers-color-scheme, which WebKit answers
  // from the system rather than from the reader. In the preview, its two
  // blocks become nested rules keyed on the paper class instead, so they
  // follow the paper. If upstream changes the wording of these conditions,
  // the rewrite stops matching and LaTeXML falls back to the system setting.
  // Nesting turns the dark block's :root rule into a descendant selector that
  // matches nothing, which is intended: the paper rules above colour the page.
  function followPaper(css) {
    return css
      .replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{/g, "html.librepaper-dark {")
      .replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)\s*\{/g, "html:not(.librepaper-dark) {");
  }

  function adoptStyles(parsed, presentation) {
    // Quarto's layout selectors depend on attributes of both root elements.
    // Keep the body itself (and its observer), copying only presentation
    // attributes, never event handlers. Remove these again for the draft.
    for (const [target, incoming] of [[document.documentElement, parsed.documentElement], [document.body, parsed.body]]) {
      for (const name of ["class", "id", "lang", "dir", "style"]) {
        if (incoming.hasAttribute(name)) target.setAttribute(name, incoming.getAttribute(name));
        else target.removeAttribute(name);
      }
    }
    document.documentElement.classList.add("librepaper-preview");
    // The document's own data-theme wins. Without one the frame names the theme
    // after the paper: Calepin's Pico, like many themes, turns its text light on
    // a dark system unless the root names a theme.
    if (parsed.documentElement.hasAttribute("data-theme")) {
      document.documentElement.setAttribute("data-theme", parsed.documentElement.getAttribute("data-theme"));
      themeSetByFrame = false;
    } else {
      themeSetByFrame = true;
    }
    applyPaper();
    document.documentElement.classList.toggle("librepaper-flow", presentation !== "document" && !parsed.body.querySelector(":scope > svg.typst-doc"));
    const wanted = [...parsed.head.querySelectorAll("style, link[rel~='stylesheet' i]")];
    const markup = wanted.map((node) => node.outerHTML).join("");
    if (markup !== installed) {
      installed = markup;
      for (const node of installedNodes) node.remove();
      installedNodes = wanted.map((node) => {
        const clone = node.cloneNode(true);
        if (clone.localName === "style" && clone.hasAttribute("data-latexml-css")) clone.textContent = followPaper(clone.textContent);
        return document.head.appendChild(clone);
      });
    }
    document.documentElement.classList.toggle("librepaper-house", wanted.some((node) => node.localName === "style" && node.textContent.includes("--lp-ink")));
    const title = parsed.head.querySelector("title");
    if (title) document.title = title.textContent || "";
    // Re-append after replacing document styles, and also on the fast path
    // above, so this override always wins the cascade.
    document.head.appendChild(previewStyle);
  }

  // One tint per tool, so what a mark means is legible without opening the
  // sidebar. Hue carries the meaning and the wash stays pale: these sit under
  // running text for as long as the document is open, and a saturated wash
  // would fight the words it is meant to mark. Kept in step with the tool
  // buttons and the sidebar labels, which use the same hues. The hues are
  // literal Okabe-Ito hex, because this frame cannot read the app's CSS
  // variables.
  /** @type {Record<string, [number, number, number]>} */
  const TINTS = {
    commenting: [230, 159, 0], // #e69f00
    highlighting: [0, 158, 115], // #009e73
  };
  /** @type {[number, number, number]} */
  const NEUTRAL = [153, 153, 153]; // #999999, resolved: the colour has served its purpose
  /** @param {string} motivation @returns {[number, number, number]} */
  const tintOf = (motivation) => TINTS[motivation] || TINTS.commenting;
  // Each annotation stacked on the same words takes the wash a step deeper,
  // stopping where the ink would start to struggle against it. On light paper
  // the base hue is mixed toward white until it reaches that lightness. On dark
  // paper the hue itself is laid thinly over the ground and each stacked
  // annotation thickens it, so light ink stays readable.
  /** @param {[number, number, number]} rgb @param {number} depth @param {number} [alpha] */
  const wash = (rgb, depth, alpha = 1) => {
    if (paper === "dark") {
      const thickness = alpha * (0.5 + (Math.min(depth, 5) - 1) * 0.1);
      return `rgb(${rgb.join(" ")} / ${thickness.toFixed(3)})`;
    }
    const target = Math.max(70, 90 - (Math.min(depth, 5) - 1) * 5) / 100;
    const lightness = (Math.max(...rgb) + Math.min(...rgb)) / 510;
    const mix = (target - lightness) / (1 - lightness);
    const [r, g, b] = rgb.map((channel) => Math.round(channel + (255 - channel) * mix));
    return `rgb(${r} ${g} ${b} / ${alpha})`;
  };

  let clickRenderGeneration = 0;
  function post(message) {
    if (!READER) return;
    const navigation = ["click", "caret", "pdf-caret"].includes(message.type);
    const frameGeneration = globalThis.librepaperViewer?.frameGeneration ?? clickRenderGeneration;
    parent.postMessage({ librepaper: true, ...message, ...(navigation ? { frameGeneration } : {}) }, READER);
  }

  // One walk of the document builds the text-node table (with a node->index
  // map for fast lookup) and the cumulative-offset table.
  // Rebuilt whenever the highlights change the node structure underneath us.
  // The joined text is a separate, lazy step: a repaint needs the table but
  // not the string, and joining a large document is the most expensive thing
  // here, so it is only paid for on the first `text()` call after a scan.
  function scan() {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    const nodes = [];
    const starts = [];
    const index = new Map();
    let total = 0;
    let node;
    while ((node = walker.nextNode())) {
      if (node instanceof Text) {
        const parent = node.parentElement;
        if (parent && ["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) continue;
        index.set(node, nodes.length);
        starts.push(total);
        nodes.push(node);
        total += node.data.length;
      }
    }
    table = { nodes, starts, index, joined: null };
  }

  const text = () => table.joined ?? (table.joined = table.nodes.map((node) => node.data).join(""));

  // Index of the node containing `offset`, by binary search over the table.
  function nodeAt(offset) {
    let lo = 0;
    let hi = table.nodes.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (table.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  // The stretch of each text node a segment covers. Painting never spans
  // nodes, so a passage that crosses element boundaries is highlighted piece
  // by piece rather than dropped.
  function piecesFor(start, end) {
    const pieces = [];
    for (let i = nodeAt(start); i < table.nodes.length; i++) {
      const nodeStart = table.starts[i];
      if (nodeStart >= end) break;
      const nodeEnd = nodeStart + table.nodes[i].data.length;
      if (nodeEnd <= start) continue;
      const from = Math.max(start, nodeStart) - nodeStart;
      const to = Math.min(end, nodeEnd) - nodeStart;
      if (to > from) pieces.push({ node: table.nodes[i], from, to, end: nodeStart + to });
    }
    return pieces;
  }

  // The tint over text a jump from the source has just landed on: every
  // piece of it, not only the first, for about a second. A browser without the
  // Custom Highlight API gets nothing extra; the scroll is the whole effect.
  // The next correction a long locate has queued (see the "locate" message).
  let locateSettle = 0;

  // When the reader last scrolled the preview by hand. Caret-following stays
  // quiet for a while after that, so a keystroke does not pull the page back
  // from the passage the reader is reading.
  const FOLLOW_PAUSE_MS = 2500;
  // How long an arriving reader's passage is watched for layout shifts after it
  // is first found on screen.
  const ARRIVE_WATCH_MS = 500;
  let readerScrolledAt = -Infinity;
  // A scroll event alone does not say who scrolled: the browser also scrolls
  // when a repaint changes heights above the view (scroll anchoring, blocks
  // drawn under content-visibility). So a scroll counts as the reader's only
  // while a pointer is held, which covers dragging the scrollbar.
  let pointerHeld = false;

  let landingTimer = 0;
  function flashLanding(pieces) {
    if (!globalThis.CSS?.highlights || typeof Highlight !== "function") return;
    const ranges = pieces.map((piece) => {
      const range = document.createRange();
      range.setStart(piece.node, piece.from);
      range.setEnd(piece.node, piece.to);
      return range;
    });
    CSS.highlights.set("librepaper-landing", new Highlight(...ranges));
    clearTimeout(landingTimer);
    landingTimer = setTimeout(() => {
      landingTimer = 0;
      CSS.highlights.delete("librepaper-landing");
    }, 1000);
  }

  // Paint, from a list of {id, start, end, resolved} the sidebar worked out.
  //
  // Comments overlap: one passage sits inside another, or the two cross. Marks
  // cannot nest through surroundContents, and painting one range after another
  // would leave the second reading offsets that the first has already split.
  // So the ranges are cut into elementary segments -- every stretch covered by
  // the same set of comments -- and each segment is painted once, whatever
  // order the comments arrive in. Painting runs right to left, which leaves the
  // node and offset of every piece still to come untouched.
  // The ranges last asked for, so a repaint of the document can put the marks
  // back in the same breath rather than a round trip later.
  let lastRanges = [];
  // The annotation singled out, by either side. Marks are rebuilt on every
  // repaint, so the ring is put back after each one rather than kept on a node.
  let selectedId = "";
  function applySelected() {
    document.querySelectorAll("[data-librepaper-selected]").forEach((node) => {
      if (node instanceof HTMLElement) delete node.dataset.librepaperSelected;
    });
    if (!selectedId) return;
    const id = CSS.escape(selectedId);
    document
      .querySelectorAll(`mark[data-librepaper~="${id}"]`)
      .forEach((node) => {
        if (node instanceof HTMLElement) node.dataset.librepaperSelected = "";
      });
  }
  function select(id) {
    selectedId = id == null ? "" : String(id);
    quietly(applySelected);
  }

  const annotationColor = (item) =>
    typeof item?.color === "string" && /^#[0-9a-f]{6}$/i.test(item.color)
      ? item.color.toLowerCase() : null;

  // Those ranges are offsets into the text as it was, and the text has just
  // changed. The common prefix and suffix isolate the edited interval, so
  // ranges crossing it keep their outside text anchored while later offsets
  // move by the length delta. Without this the marks are painted off until the
  // sidebar's own answer lands, which reads as a twitch on every keystroke.
  function shiftRanges(ranges) {
    const before = published || "";
    scan();
    const after = text();
    return shiftAnnotationRanges(before, after, ranges);
  }

  // Unwrap every highlight mark and rejoin the text nodes it split, which
  // restores the pristine text-node structure.
  function removeMarks() {
    document
      .querySelectorAll("mark[data-librepaper]")
      .forEach((mark) => mark.replaceWith(...mark.childNodes));
    document.body.normalize();
  }

  // What the marks were last painted for, and on which body. A repaint asked
  // for the same ranges on the same body changes nothing, so it is skipped.
  // `bodyGeneration` moves whenever the body is replaced, and the painted key
  // is cleared whenever something outside painting may have removed marks.
  let bodyGeneration = 0;
  let paintedKey = null;
  let paintedGeneration = -1;

  function highlight(ranges) {
    lastRanges = ranges;
    // The washes are mixed from the paper, so a change of paper is a change of
    // paint even when the ranges are the same.
    const key = `${paper}\n${JSON.stringify(ranges)}`;
    if (key === paintedKey && paintedGeneration === bodyGeneration) return;
    paintedKey = null;
    quietly(() => {
      removeMarks();
    });
    scan();

    const painted = ranges.filter((item) => item.end > item.start);
    const edges = [...new Set(painted.flatMap((item) => [item.start, item.end]))].sort(
      (a, b) => a - b,
    );
    // A sweep, rather than asking every comment about every segment: walk the
    // edges in order, opening each comment at its start and closing it at its
    // end, so the covering set is carried along instead of recomputed.
    const opening = new Map();
    for (const item of painted) {
      if (!opening.has(item.start)) opening.set(item.start, []);
      opening.get(item.start).push(item);
    }
    const active = new Set();
    const plan = [];
    for (let i = 0; i + 1 < edges.length; i++) {
      const [start, end] = [edges[i], edges[i + 1]];
      for (const item of opening.get(start) || []) active.add(item);
      for (const item of active) if (item.end <= start) active.delete(item);
      if (!active.size) continue;
      const covering = [...active];
      for (const piece of piecesFor(start, end)) plan.push({ piece, covering });
    }

    quietly(() => {
      // One live Range instead of one per piece, because the browser updates
      // every live Range on each DOM change, and the pieces are wrapped one
      // after another.
      const range = document.createRange();
      for (const { piece, covering } of plan.reverse()) {
        range.setStart(piece.node, piece.from);
        range.setEnd(piece.node, piece.to);
        const mark = document.createElement("mark");
        // Every comment covering this stretch is named, so a click can pick the
        // most specific one and `reveal` can find any of them.
        mark.dataset.librepaper = covering.map((item) => item.id).join(" ");
        const live = covering.filter((item) => !item.resolved);
        // The innermost annotation is the one this stretch most specifically
        // belongs to, so its tool decides the colour; the number of annotations
        // stacked here decides how deep the wash goes.
        const inner = (live.length ? live : covering).reduce((a, b) =>
          b.end - b.start < a.end - a.start ? b : a,
        );
        const custom = live.length ? annotationColor(inner) : null;
        const shade = custom
          ? `color-mix(in srgb, ${custom} 42%, transparent)`
          : live.length
          ? wash(tintOf(inner.motivation), live.length, 0.42)
          : wash(NEUTRAL, 1, 0.24);
        mark.style.cssText = `background:${shade};color:inherit;cursor:pointer`;
        range.surroundContents(mark);
        // The same innermost annotation the colour came from is the one a click
        // on this stretch means.
        mark.onclick = () => { select(inner.id); post({ type: "focus", id: inner.id }); };
      }
    });
    quietly(applySelected);
    paintedKey = key;
    paintedGeneration = bodyGeneration;
    // surroundContents splits the text nodes it wraps, so the table built above
    // no longer describes the document. A selection made after a highlight
    // would land in a node the table has never seen, and report offsets against
    // text that is missing whatever the splits left behind. The marks add no
    // text, so the rescan still matches the reader's copy.
    //
    // This rescan is not a third scan by the time republish() gets involved:
    // the painting above ran inside `quietly`, so the observer never saw it
    // and there is no queued republish() to race with this one.
    scan();
  }

  // A selection becomes a W3C TextQuoteSelector: the quoted text plus the
  // context each side, which is what the sidebar anchors with.

  // Resolves a Range boundary to a {node, offset} pair inside a text node.
  // Almost always the container already is one. A triple-click, though, hands
  // back an element with a child offset: the boundary sits between two of its
  // children, so it is the start of the child after it or the end of the one
  // before, whichever is a text node. Anything less direct is left alone, and
  // the selection is given up quietly, as before.
  function textPointOf(container, offset) {
    if (container.nodeType === Node.TEXT_NODE) return { node: container, offset };
    const after = container.childNodes[offset];
    if (after && after.nodeType === Node.TEXT_NODE) return { node: after, offset: 0 };
    const before = container.childNodes[offset - 1];
    if (before && before.nodeType === Node.TEXT_NODE) return { node: before, offset: before.data.length };
    return null;
  }

  // Where in the published text the reader has got to, as the offset of the
  // first words they can see.
  //
  // Asked for when a newer version of the document is about to replace this
  // page. The offset itself is worth nothing afterwards -- the next rendering
  // starts from different text -- but the words at it are how the sidebar puts
  // the reader back where they were, so this only has to be right about which
  // words those are.
  //
  // Found by asking the document what sits at a point, rather than by
  // measuring text nodes until one is on screen: a paper has thousands of them
  // and this is a question about exactly one. The point is a little below the
  // top edge, because the line straddling the edge is half cut off and nobody
  // is reading it, and it is tried across the width, because the middle of a
  // page can be a figure, a margin, or the gap between two columns.
  function readingPosition() {
    if (!table?.nodes.length) return null;
    const y = readingY();
    for (const fraction of [0.5, 0.25, 0.75]) {
      const at = offsetAtPoint(Math.round(innerWidth * fraction), y);
      if (at !== null) return at;
    }
    return null;
  }

  // The probe height shared by the text offset and the PDF point, so both
  // describe the same line.
  function readingY() {
    return Math.min(Math.max(1, innerHeight - 1), 80);
  }

  function offsetAtPoint(x, y) {
    let container = null;
    let offset = 0;
    if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      if (!position) return null;
      container = position.offsetNode;
      offset = position.offset;
    } else if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      if (!range) return null;
      container = range.startContainer;
      offset = range.startOffset;
    } else {
      return null;
    }
    const point = container && textPointOf(container, offset);
    if (!point) return null;
    const index = table.index.get(point.node);
    if (index === undefined) return null;
    return table.starts[index] + point.offset;
  }

  // Which source lines a selection came from, when the preview says: the
  // data-sourcepos attributes on the elements at either end of the range. It
  // is only a hint that narrows the server's search, so anything unclear, or
  // too broad to help, gives none.
  const SOURCE_HINT_MAX_LINES = 200;
  const OCCURRENCE_MAX_COUNT = 1000;
  function sourceHint(range, exact, selectedStart) {
    const sources = previewSources;
    if (!sources) return null;
    const startElement = sourcedElementAt(range.startContainer);
    const endElement = sourcedElementAt(range.endContainer);
    const start = parseSourcepos(startElement?.getAttribute("data-sourcepos"));
    const end = parseSourcepos(endElement?.getAttribute("data-sourcepos"));
    if (!start || !end || start.tag !== end.tag) return null;
    const path = sources[start.tag];
    if (typeof path !== "string" || !path) return null;
    const from_line = Math.min(start.from, end.from);
    const to_line = Math.max(start.to, end.to);
    if (to_line - from_line > SOURCE_HINT_MAX_LINES) return null;
    const hint = { path, from_line, to_line };
    // Both ends in one element: its lines are the hint's lines, so the copy of
    // the words the selection is can be named as well.
    if (startElement && startElement === endElement) {
      const copy = copyOf(startElement, exact, selectedStart);
      if (copy) Object.assign(hint, copy);
    }
    return hint;
  }

  function sourcedElementAt(node) {
    const element = node?.nodeType === 3 ? node.parentElement : node;
    return element?.closest?.("[data-sourcepos]") ?? null;
  }

  // The stretch of the text table an element's own text fills, from its first
  // text node to its last, or null when the table keeps none of it. Scripts
  // and styles are not in the table, so they are not in the span.
  function textSpanOf(element) {
    let first = -1;
    let last = -1;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const index = table.index.get(node);
      if (index === undefined) continue;
      if (first < 0) first = index;
      last = index;
    }
    if (first < 0) return null;
    return { from: table.starts[first], to: table.starts[last] + table.nodes[last].data.length };
  }

  // Which copy of the selected words the selection is, among the copies inside
  // its element: how many start before it, and how many there are. Counted in
  // the same text the selection's offset is in, so the copy the selection
  // starts at is the one the offset names. If no copy starts there, the two
  // text models disagree and nothing is said. A single copy needs no index.
  function copyOf(element, exact, selectedStart) {
    const span = textSpanOf(element);
    if (!span) return null;
    const elementText = text().slice(span.from, span.to);
    const before = selectedStart - span.from;
    let count = 0;
    let occurrence = -1;
    for (let at = elementText.indexOf(exact); at !== -1; at = elementText.indexOf(exact, at + 1)) {
      if (at === before) occurrence = count;
      count++;
      if (count > OCCURRENCE_MAX_COUNT) return null;
    }
    if (occurrence < 0 || count < 2) return null;
    return { occurrence, count };
  }

  function captureSelection() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) {
      post({ type: "selection", selector: null });
      return;
    }

    const range = selection.getRangeAt(0);
    // Draft Quarto inserts cached figures, tables, and text as generated
    // content.  Their visible words are not source prose, so a text quote
    // taken from them cannot safely be backfilled to a .qmd span.  Until an
    // artifact identity selector is available, make generated output
    // explicitly non-commentable instead of attaching a note to nearby prose.
    const generated = (node) => {
      const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      return element?.closest?.("[data-librepaper-generated='quarto']");
    };
    if (generated(range.startContainer) || generated(range.endContainer)) {
      post({ type: "selection", selector: null });
      return;
    }
    const startPoint = textPointOf(range.startContainer, range.startOffset);
    const endPoint = textPointOf(range.endContainer, range.endOffset);
    if (!startPoint || !endPoint) return;
    const startIndex = table.index.get(startPoint.node);
    const endIndex = table.index.get(endPoint.node);
    if (startIndex === undefined || endIndex === undefined) return;
    let start = table.starts[startIndex] + startPoint.offset;
    let end = table.starts[endIndex] + endPoint.offset;

    const all = text();
    // The quote is cut from the same string the sidebar anchors against, not
    // from selection.toString(): that one collapses runs of whitespace and
    // inserts a break at every block boundary, so a passage spanning two
    // elements came back as text that appears nowhere in the document and
    // could never be re-anchored. Trimming moves the ends in rather than
    // rewriting what lies between them, which keeps the offsets true.
    while (start < end && /\s/.test(all[start])) start++;
    while (end > start && /\s/.test(all[end - 1])) end--;
    const exact = all.slice(start, end);
    if (!exact) return;

    const box = range.getBoundingClientRect();
    const hint = sourceHint(range, exact, start);
    post({
      type: "selection",
      selector: {
        exact,
        prefix: all.slice(Math.max(0, start - 64), start),
        suffix: all.slice(end, end + 64),
        // A W3C TextPositionSelector alongside the quote. The quote stays the
        // authority; this only says which copy was meant when a document
        // repeats itself and the context cannot tell them apart.
        position: start,
        ...(hint ? { hint } : {}),
      },
      // Viewport coordinates inside the frame; the sidebar adds the frame's
      // own offset to place its button.
      rect: { top: box.top, left: box.left, right: box.right, bottom: box.bottom },
    });
  }


  // The app hands over the bundled fonts as bytes, since the document cannot
  // fetch them from its own origin. Each face is registered once.
  const addedFaces = new Set();
  function addFonts(faces) {
    if (!document.fonts || typeof FontFace === "undefined" || !Array.isArray(faces)) return;
    for (const face of faces) {
      if (typeof face?.family !== "string" || !(face.data instanceof ArrayBuffer)) continue;
      const { style, weight, unicodeRange } = face.descriptors || {};
      const key = [face.family, style, weight, unicodeRange].join("\n");
      if (addedFaces.has(key)) continue;
      try {
        document.fonts.add(new FontFace(face.family, face.data, { style, weight, unicodeRange }));
        addedFaces.add(key);
      } catch {
        // A face the browser refuses is left out; the others still load.
      }
    }
  }

  // The figures the reader sends for a preview, by digest, each as a blob URL
  // made here. A page refers to a figure by `about:blank#librepaper-asset=<sha>`
  // (see figures.js, which owns that format), and the preview substitutes the
  // blob URL before the page is parsed, so the bytes cross the channel once
  // rather than inside every keystroke's HTML.
  const frameFigures = new Map();
  // The types a figure may be given. The reader sends the type it worked out
  // from the file name, and this end does not trust it: an SVG or HTML blob
  // would run as this origin. figures.js has the other copy of this list.
  const FRAME_FIGURE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]);
  const FIGURE_REFERENCE = /about:blank#librepaper-asset=([0-9A-Za-z%]+)/g;
  function addFigures(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (typeof item?.sha !== "string" || !(item.bytes instanceof Uint8Array) || typeof item.type !== "string") continue;
      if (frameFigures.has(item.sha)) continue;
      const type = FRAME_FIGURE_TYPES.has(item.type) ? item.type : "application/octet-stream";
      frameFigures.set(item.sha, URL.createObjectURL(new Blob([item.bytes], { type })));
    }
  }
  function withFigureUrls(html) {
    return html.replace(FIGURE_REFERENCE, (whole, sha) => {
      const url = frameFigures.get(sha);
      return url ? `${url}#librepaper-asset=${sha}` : whole;
    });
  }

  // Give each figure in a parsed page a decoding hint, so decoding happens off
  // the main thread. Done on the parsed page, so every keystroke yields
  // identical attributes and the morph sees no change.
  const FIGURE_SOURCE = /#librepaper-asset=[0-9A-Za-z%]+$/;
  function hintFigures(root) {
    // The draft renderer leaves the attribute-list width after
    // a standalone image as literal paragraph text. Adapt only this exact,
    // source-mapped Quarto shape in the live DOM; source and saved HTML stay
    // untouched. A .qmd source is the format identifier carried by preview.
    if (/\.qmd$/i.test(previewSources?.[0] ?? "")) {
      for (const paragraph of root.querySelectorAll("p[data-sourcepos]:has(> img[data-sourcepos])")) {
        if (paragraph.children.length !== 1 || paragraph.firstElementChild?.tagName !== "IMG" || paragraph.childNodes.length !== 2) continue;
        const img = paragraph.firstElementChild;
        if (paragraph.lastChild?.nodeType !== Node.TEXT_NODE) continue;
        const width = /^\s*\{width=(\d{1,3})%\}\s*$/.exec(paragraph.lastChild.textContent || "");
        if (!width || Number(width[1]) < 1 || Number(width[1]) > 100) continue;
        const figure = root.ownerDocument.createElement("figure");
        figure.className = "quarto-float quarto-figure quarto-figure-center";
        figure.setAttribute("data-sourcepos", paragraph.getAttribute("data-sourcepos"));
        img.style.width = `${Number(width[1])}%`;
        paragraph.replaceWith(figure);
        figure.append(img);
        const alt = img.getAttribute("alt");
        if (alt) {
          const caption = root.ownerDocument.createElement("figcaption");
          caption.className = "quarto-float-caption quarto-float-caption-bottom";
          caption.textContent = alt;
          figure.append(caption);
        }
      }
    }
    for (const img of root.querySelectorAll("img")) {
      if (!FIGURE_SOURCE.test(img.getAttribute("src") || "")) continue;
      if (!img.hasAttribute("decoding")) img.setAttribute("decoding", "async");
    }
  }

  addEventListener("message", (event) => {
    if (!READER || event.source !== parent || event.origin !== READER) return;
    const message = event.data;
    if (!message || message.librepaper !== true) return;
    if (message.type === "scroll-progress") {
      const progress = message.progress;
      if (typeof progress === "number" && Number.isFinite(progress)) {
        readerScrolledAt = -Infinity;
        pendingProgress = undefined;
        cancelAnimationFrame(locateSettle);
        locateSettle = 0;
        const el = document.scrollingElement || document.documentElement;
        const top = linkedScrollTop(el, document.body, progress, message.headings);
        scrollTo({ top, behavior: "instant" });
      }
      return;
    }
    if (message.type === "figures") addFigures(message.items);
    // The frame can finish loading and publish before Svelte has bound the
    // iframe element used to authenticate its message source. The reader
    // acknowledges its own load event so that readiness is never a one-shot
    // race.
    if (message.type === "reader-ready") publish(true);
    // The reader's theme. `paper` is what the preview is drawn on, which can
    // differ from the mode when the reader has set it separately.
    if (message.type === "theme") {
      setPaper(message.paper ?? message.mode);
      setSurface(message.surface);
    }
    if (message.type === "fonts") addFonts(message.faces);
    if (message.type === "repaint") repaint();
    if (message.type === "highlight") highlight(message.ranges || []);
    // The editor's live preview. The document being previewed is not yet
    // published, so it arrives as HTML over this channel rather than as a
    // page to load -- which keeps it on this origin, where a document belongs,
    // instead of inside the reader's. Only the body is replaced: the styles
    // came from the same template that rendered this, and the observer is
    // attached to the body element, which has to survive.
    //
    // innerHTML does not run scripts, so a preview never executes anything.
    if (message.type === "preview") {
      if (!message.pdf) clickRenderGeneration = Number.isSafeInteger(message.frameGeneration) ? message.frameGeneration : 0;
      cancelAnimationFrame(locateSettle);
      // The sources the page's data-sourcepos tags name. Kept for the next
      // selection; a page without them clears the ones from the last page.
      previewSources = Array.isArray(message.sources) ? message.sources : null;
      // A LaTeX document arrives as PDF bytes rather than as HTML, and the
      // page it arrives on -- the PDF viewer -- draws
      // it itself into a text layer of ordinary spans. Nothing below applies
      // to that: there is no markup to parse and no body to replace, and
      // doing either would wipe the pages out from under the viewer. That is
      // the whole of the agent's knowledge of PDFs. Drawing the pages mutates
      // the body, so the observer at the bottom of this file republishes the
      // text exactly as it does for a document that builds itself in
      // JavaScript -- one code path for "the document changed", not two.
      if (message.pdf) return;
      // The body is about to be replaced or morphed, so marks painted on the
      // old one no longer count as painted.
      bodyGeneration += 1;
      const totalStart = perfStart();
      const parseStart = perfStart();
      const parsed = new DOMParser().parseFromString(withFigureUrls(String(message.html || "")), "text/html");
      perfEnd("lp:preview:parse", parseStart);
      // The frame this arrives in is an empty shell -- nothing rendered is
      // stored any more, so there is no page whose styles the body could
      // inherit. The page's own head comes with it, and is installed once:
      // it is the same template on every keystroke, so it is replaced only
      // when it actually differs.
      adoptStyles(parsed, message.presentation);
      hintFigures(parsed.body);
      document.documentElement.classList.add("lp-live-preview");
      // Marks go first: they split text nodes, and the morph compares the
      // page with the unmarked source.
      // KaTeX puts itself on the window when its script loads.
      const katex = /** @type {any} */ (window).katex;
      const katexReady = !!katex;
      // The one case that replaces rather than morphs: math waiting for a
      // KaTeX that is not loaded yet. A page without math morphs always.
      const awaitingKatex = !katexReady
        && !!parsed.body.querySelector("span[data-math-style], span.math:not([data-math-style])");
      const typesetStart = perfStart();
      const equal = katexReady ? prepareMathMorph(parsed.body, parsed) : undefined;
      perfEnd("lp:preview:typeset:prepare", typesetStart);
      // Diagrams already drawn are swapped in on the parsed page too, so the
      // morph compares drawn with drawn and an unchanged diagram keeps its nodes.
      diagrams.applyCached(parsed.body);
      quietly(() => {
        const swapStart = perfStart();
        removeMarks();
        if (awaitingKatex) {
          // The first document with math: the parsed nodes move in as they
          // are, without a second parse, and typesetMath below starts the
          // load. Later keystrokes morph.
          document.body.replaceChildren(...document.adoptNode(parsed.body).childNodes);
        } else {
          morphChildren(document.body, parsed.body, { equal, beforeUpdate: forgetRenderedFormula });
        }
        perfEnd("lp:preview:swap", swapStart);
        // Typeset before publishing the text when KaTeX is already loaded.
        // The first load publishes through the observer when rendering lands.
        const liveTypesetStart = perfStart();
        typesetMath();
        perfEnd("lp:preview:typeset", liveTypesetStart);
        diagrams.render();
      });
      // Replacing the body throws away every mark on it, and the ranges to
      // paint again only arrive after the sidebar has seen the new text and
      // worked them out. Between the two the document would show no
      // highlights at all -- which, at one repaint per keystroke, is a flicker
      // over the whole document while you type.
      //
      // So the marks go straight back on, in the same breath as the text, at
      // the offsets they had a moment ago. Typing shifts them by however much
      // was typed, which is a few characters for a few milliseconds, and then
      // the sidebar's own answer arrives and corrects them.
      if (lastRanges.length) highlight(shiftRanges(lastRanges));
      // Directly, not through the observer: the observer waits a quarter of a
      // second before republishing, and a preview should keep up with typing.
      const publishStart = perfStart();
      publish(true);
      perfEnd("lp:preview:publish", publishStart);
      perfEnd("lp:preview:total", totalStart);
    }

    // Show the reader where a place in the text is. The offset is into the
    // text this frame published, which is the only thing both sides agree on:
    // the editor works out which offset a caret in the source corresponds to,
    // and this end knows which node holds it.
    if (message.type === "locate") {
      // Automatic caret-following waits while the reader is reading elsewhere.
      // An explicit "Show in preview" always goes through, and so does a
      // reader arriving from the source, which is a change of face, not a follow.
      if (!message.flash && !message.arriving && performance.now() - readerScrolledAt < FOLLOW_PAUSE_MS) return;
      // A newer jump, or a new page, ends the corrections an earlier long jump
      // still has queued, so they cannot pull the preview back to its passage.
      cancelAnimationFrame(locateSettle);
      const start = Number(message.start) || 0;
      const pieces = piecesFor(start, start + Math.max(1, Number(message.length) || 1));
      const [piece] = pieces;
      if (!piece) return;
      if (message.flash) flashLanding(pieces);
      const range = document.createRange();
      range.setStart(piece.node, piece.from);
      range.setEnd(piece.node, piece.to);
      // Scrolled to a third of the way down rather than to the very top: a
      // line pinned to the edge of the frame reads as cut off.
      const target = () => scrollY + range.getBoundingClientRect().top - innerHeight / 3;
      // An arriving reader whose passage is on screen keeps the page as it is.
      // The page was hidden, so its blocks are drawn as it comes on screen and
      // the passage can move after this message. It is watched for a moment and
      // brought back if it leaves the view. A gesture of the reader cancels this.
      if (message.arriving) {
        const until = performance.now() + ARRIVE_WATCH_MS;
        const watch = () => {
          if (performance.now() >= until) return;
          const rect = range.getBoundingClientRect();
          if (rect.top < 0 || rect.bottom > innerHeight) scrollTo({ top: target(), behavior: "instant" });
          locateSettle = requestAnimationFrame(watch);
        };
        watch();
        return;
      }
      const top = target();
      if (Math.abs(top - scrollY) <= innerHeight * 1.5) {
        scrollTo({ top, behavior: "smooth" });
        return;
      }
      // The live preview lays out blocks far off screen at an estimated height
      // until they are drawn (content-visibility in document.css). A long smooth
      // scroll draws every block it passes, the page shrinks under it, and it
      // lands well past the passage. A long jump goes there at once instead,
      // then corrects for the blocks drawn on arrival until the place holds.
      scrollTo({ top, behavior: "instant" });
      let corrections = 0;
      const settle = () => {
        const next = target();
        if (Math.abs(next - scrollY) <= 2 || corrections++ >= 5) return;
        scrollTo({ top: next, behavior: "instant" });
        locateSettle = requestAnimationFrame(settle);
      };
      locateSettle = requestAnimationFrame(settle);
      return;
    }
    // The reader switched to the preview from the source, in a window that
    // shows one of them at a time.
    if (message.type === "arrive") {
      arrivedAt = performance.now();
      return;
    }
    if (message.type === "reading-position") {
      if (innerHeight > 0 && innerWidth > 0) measureReading();
      const moved = arrivedAt === null || readerScrolledAt > arrivedAt || wentAt > arrivedAt;
      post({ type: "reading-position", start: lastReading.start, pdf: lastReading.pdf, moved });
      return;
    }
    if (message.type === "synctex-locate") {
      if (message.flash === false && !message.arriving && performance.now() - readerScrolledAt < FOLLOW_PAUSE_MS) return;
      globalThis.librepaperViewer?.locatePoint?.(message.page, message.x, message.y, message.flash, message.arriving);
      return;
    }

    if (message.type === "select") select(message.id);
    if (message.type === "reveal") {
      wentAt = performance.now();
      select(message.id);
      const id = CSS.escape(String(message.id));
      document
        .querySelector(`mark[data-librepaper~="${id}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });

  // Repaint nudge. WebKit (the macOS app's WKWebView) can leave this frame
  // unpainted after it is resized or brought back into view, and it stays
  // blank until the DOM next changes. An opacity just under 1 invalidates the
  // whole page without moving anything. The MutationObserver watches
  // document.body only (childList and characterData), so this style change on
  // documentElement does not trigger a republish. The debounce matches the
  // stream of resizes a window drag produces.
  let nudgeTimer = 0;
  // The opacity to restore while a nudge is in flight, or null when none is.
  let nudging = null;
  function repaint() {
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(nudge, 150);
  }
  function nudge() {
    nudgeTimer = 0;
    // A nudge already in flight has invalidated the page, and it will restore
    // the value it captured. Starting another would capture "0.999" instead.
    if (nudging !== null) return;
    const style = document.documentElement.style;
    const previous = style.opacity;
    nudging = previous;
    style.opacity = "0.999";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (previous === "") style.removeProperty("opacity");
      else style.opacity = previous;
      nudging = null;
    }));
  }
  addEventListener("resize", repaint);

  // A document in a frame cannot be pinch-zoomed by the browser on its own, so
  // left alone a pinch magnifies the whole application around it. CSS zoom on
  // the document's root makes the text larger and lets it reflow to the frame
  // instead. The MutationObserver watches document.body only, so this style
  // change on documentElement does not trigger a republish. The PDF frame
  // zooms itself and is left alone.
  if (!document.documentElement.hasAttribute("data-librepaper-zoom")) {
    let zoom = 1;
    let pending = 1;
    let pendingFrame = null;
    const clamp = (v) => Math.min(3, Math.max(0.5, v));
    watchPinch(document, {
      onchange(factor) {
        pending = factor;
        if (pendingFrame !== null) return;
        pendingFrame = requestAnimationFrame(() => {
          pendingFrame = null;
          document.documentElement.style.zoom = String(clamp(zoom * pending));
        });
      },
      onend(factor) {
        if (pendingFrame !== null) {
          cancelAnimationFrame(pendingFrame);
          pendingFrame = null;
        }
        zoom = clamp(zoom * factor);
        if (Math.abs(zoom - 1) < 0.02) {
          zoom = 1;
          document.documentElement.style.removeProperty("zoom");
        } else {
          document.documentElement.style.zoom = String(zoom);
        }
      },
    });
  }

  // A single pending timer for selection capture, whichever event armed it
  // last: a drag fires mouseup once but selectionchange dozens of times, and
  // without a shared, re-armed timer each of those would queue its own call.
  let selectionTimer = null;
  function scheduleSelection(delay) {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(captureSelection, delay);
  }

  // A link in the document never navigates the preview. It opens in a new
  // tab, or from the desktop app in the system browser or a new window.
  // Followed in place it would replace the preview with the page it points
  // to, and the frame has no way back. A link to a place in the same
  // document still scrolls.
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    const link = event.target instanceof Element ? event.target.closest("a[href], area[href]") : null;
    if (!link) return;
    let url;
    try {
      url = new URL(link.getAttribute("href"), document.baseURI);
    } catch {
      return;
    }
    if (url.protocol === "javascript:") {
      event.preventDefault();
      return;
    }
    if (url.hash && url.origin + url.pathname + url.search === location.origin + location.pathname + location.search) {
      wentAt = performance.now();
      return;
    }
    event.preventDefault();
    window.open(url.href, "_blank", "noopener");
  }, { capture: true });

  // A click that is not on a mark clears the ring; mark clicks are handled by mark.onclick.
  // A single click does nothing else, so reading or focusing the preview leaves the source alone.
  document.addEventListener("click", (event) => {
    if (selectedId && !(event.target instanceof Element && event.target.closest("mark[data-librepaper]"))) {
      select("");
      post({ type: "unfocus" });
    }
  });

  // A double-click in the document, reported as an offset into the published text, so
  // the editor can put its caret in the same place. Only the position is sent;
  // a double-click that lands on nothing textual says nothing.
  // The offset into the published text of the point under the pointer, or null
  // when the point is not on text this frame published.
  function textOffsetAt(x, y) {
    if (!table || !table.nodes.length) return null;
    const caret = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
    const node = caret?.offsetNode;
    if (!node || node.nodeType !== Node.TEXT_NODE) return null;
    const index = table.index.get(node);
    if (index === undefined) return null;
    return table.starts[index] + (caret.offset || 0);
  }

  document.addEventListener("dblclick", (event) => {
    const pdf = globalThis.librepaperViewer?.pointFromClient?.(event.clientX, event.clientY) || null;
    const offset = textOffsetAt(event.clientX, event.clientY);
    if (offset === null) {
      if (pdf) post({ type: "pdf-caret", pdf });
      return;
    }
    post({ type: "caret", offset, pdf });
  });

  // A plain click, reported so the source caret can follow it without the
  // keyboard leaving the document. Only a click that did not drag, with the
  // primary button and no modifier, counts; a double click reports through
  // dblclick instead; and a click on a link, a control or a comment mark is
  // left to what it already does.
  const INTERACTIVE = "a[href],area[href],button,input,select,textarea,label,summary,option,[contenteditable],"
    + "[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab],[role=switch],mark[data-librepaper]";
  const DRAG_TOLERANCE = 4;
  let pressedAt = null;
  document.addEventListener("pointerdown", (event) => {
    cancelAnimationFrame(locateSettle);
    locateSettle = 0;
    pressedAt = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  }, { capture: true });
  document.addEventListener("click", (event) => {
    const start = pressedAt;
    pressedAt = null;
    if (!start || event.button !== 0 || event.detail !== 1 || event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_TOLERANCE) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(INTERACTIVE)) return;
    const pdf = globalThis.librepaperViewer?.pointFromClient?.(event.clientX, event.clientY) || null;
    const offset = textOffsetAt(event.clientX, event.clientY);
    if (offset === null && !pdf) return;
    post({ type: "click", offset, pdf });
  });

  // The keys that act on a selection have to be heard here: the selection is
  // in this frame, and a keystroke aimed at it never reaches the page around
  // it. Only two, and both are about the gesture already under way -- "c" for
  // the passage in hand, Escape for the mode the sidebar armed -- so neither
  // takes a key away from a document that wants one.
  document.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const editable = target && ((target instanceof HTMLElement && target.isContentEditable) || target.closest("input,textarea,select,[contenteditable]"));
    // Only Mod+Alt chords travel to the Reader. Those are the workspace's own
    // shortcuts, and no document or browser default wants them; copy, paste
    // and the rest stay with the frame. The frame does not preventDefault,
    // since it cannot know whether the Reader will claim the chord.
    if ((event.ctrlKey || event.metaKey) && event.altKey) {
      // Pressing the modifiers themselves names no chord yet.
      if (editable || ["Control", "Meta", "Alt", "Shift"].includes(event.key)) return;
      post({
        type: "shortcut", key: event.key, code: event.code,
        ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey,
      });
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (editable) return;
    if (event.key === "Escape") {
      post({ type: "disarm" });
      return;
    }
    if (event.key !== "c" && event.key !== "C") return;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) return;
    event.preventDefault();
    post({ type: "annotate" });
  });

  // A selection is only reported once the gesture that made it is over. Mid
  // drag the passage is still growing, and a bar that follows it is a target
  // that moves under the pointer and lands somewhere else the moment the
  // button comes up -- so while the pointer is down nothing is reported, and
  // the bar from the last selection goes away as soon as the new one starts.
  //
  // `selectionchange` still speaks for the keyboard, which has no drag: a
  // selection extended with shift and the arrows reports as it grows. Android
  // can apply the final range just after a long-press or selection-handle
  // gesture ends, though. The second timer is deliberately armed on the next
  // task, after the browser has had that chance; a subsequent selectionchange
  // replaces it with the ordinary debounce. Neither path cancels the native
  // gesture, so Android keeps its Copy toolbar.
  let dragging = false;
  let touchDragging = false;
  let finalSelectionTimer = null;
  function beginDrag() {
    dragging = true;
    clearTimeout(selectionTimer);
    clearTimeout(finalSelectionTimer);
    post({ type: "selection", selector: null });
  }
  function beginTouchDrag() {
    touchDragging = true;
    beginDrag();
  }
  function endDrag(delay) {
    dragging = false;
    scheduleSelection(delay);
  }
  function endTouchDrag() {
    if (!touchDragging) return;
    endDrag(120);
    clearTimeout(finalSelectionTimer);
    finalSelectionTimer = setTimeout(() => {
      touchDragging = false;
      scheduleSelection(120);
    }, 0);
  }
  const touchPointer = (event) => event.pointerType === "touch";

  // Compatibility mouse events follow a touch Pointer Event in some Android
  // engines. Keep them from replacing the touch debounce with mouseup's
  // immediate capture, while preserving ordinary mouse selection unchanged.
  document.addEventListener("mousedown", () => {
    if (!touchDragging) beginDrag();
  });
  document.addEventListener("mouseup", () => {
    if (!touchDragging) endDrag(0);
  });
  // Pointer Events identify the touch that Android turns into a long press or
  // a draggable selection handle. Keep Touch Events as a fallback for older
  // engines, including their cancellation path when the browser takes over.
  if (typeof PointerEvent === "function") {
    document.addEventListener("pointerdown", (event) => {
      if (touchPointer(event)) beginTouchDrag();
    }, { passive: true });
    document.addEventListener("pointerup", (event) => {
      if (touchPointer(event)) endTouchDrag();
    }, { passive: true });
    document.addEventListener("pointercancel", (event) => {
      if (touchPointer(event)) endTouchDrag();
    }, { passive: true });
  } else {
    document.addEventListener("touchstart", beginTouchDrag, { passive: true });
    document.addEventListener("touchend", endTouchDrag, { passive: true });
    document.addEventListener("touchcancel", endTouchDrag, { passive: true });
  }

  document.addEventListener("selectionchange", () => {
    if (!dragging) scheduleSelection(80);
  });

  // Report scroll position changes so the Reader can hide its top bar on
  // phones when the user scrolls down and reveal it when they scroll up. The
  // document preview is a cross-origin iframe, so its scroll events never
  // reach the Reader; this listener sees all inner element scrolls.
  const scrollOffsets = new WeakMap();
  // The reader's place as last measured while the frame was visible. On a
  // phone the frame is hidden by the time the reader asks for it, when there is
  // no layout to probe, so the answer comes from here.
  // It is measured in the animation frame that flushes scroll values (see
  // onScroll), never on a timer: a timer lags the last scroll by its delay, and
  // a switch away from the frame inside that delay would find the answer one
  // scroll behind.
  let lastReading = { start: null, pdf: null };
  // When the reader last arrived from the source, and when they last followed a
  // link or a comment to another place. A preview they only looked at leaves the
  // source where it is. This goes by what the reader did and not by scrollY,
  // which the browser also moves when it draws blocks above the view.
  let arrivedAt = null;
  let wentAt = -Infinity;
  function measureReading() {
    if (!(innerHeight > 0 && innerWidth > 0)) return;
    lastReading = {
      start: readingPosition(),
      pdf: globalThis.librepaperViewer?.pointFromClient?.(Math.round(innerWidth / 2), readingY()) || null,
    };
  }

  let scrollRAFHandle = null;
  let pendingScrollDelta = 0;
  let pendingScrollTop = 0;
  let pendingScrollBottom = Infinity;
  let pendingProgress;
  function onScroll(event) {
    const target = event.target;
    let top = null;
    let bottom = Infinity;
    if (target === document) {
      const el = document.scrollingElement || document.documentElement;
      top = el.scrollTop;
      bottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    } else if (target instanceof Element) {
      top = target.scrollTop;
      bottom = target.scrollHeight - target.clientHeight - target.scrollTop;
    }
    if (top === null) return;

    const key = target === document ? document : target;
    const manual = target === document && (pointerHeld || performance.now() - readerScrolledAt < 400);
    const previous = scrollOffsets.get(key) ?? (manual ? 0 : top);
    scrollOffsets.set(key, top);
    const delta = top - previous;
    if (delta === 0) return;
    if (pointerHeld) readerScrolledAt = performance.now();

    pendingProgress = manual && top + bottom > 0 ? Math.max(0, Math.min(1, top / (top + bottom))) : undefined;
    pendingScrollDelta += delta;
    pendingScrollTop = top;
    pendingScrollBottom = bottom;
    if (scrollRAFHandle === null) {
      scrollRAFHandle = requestAnimationFrame(() => {
        scrollRAFHandle = null;
        measureReading();
        const headings = pendingProgress > 0 && pendingProgress < 1
          ? surroundingHeadings(document.scrollingElement || document.documentElement, document.body)
          : [];
        post({
          type: "scroll",
          delta: Math.round(pendingScrollDelta),
          top: Math.round(pendingScrollTop),
          bottom: Math.round(pendingScrollBottom),
          ...(pendingProgress === undefined ? {} : { progress: pendingProgress, headings }),
        });
        pendingScrollDelta = 0;
        pendingProgress = undefined;
      });
    }
  }
  document.addEventListener("scroll", onScroll, { capture: true, passive: true });

  // Gestures that move the page are the reader's, whether or not they end up
  // scrolling anything (a wheel at the bottom of the page still counts).
  for (const type of ["wheel", "touchmove"]) {
    document.addEventListener(type, () => {
      cancelAnimationFrame(locateSettle);
      locateSettle = 0;
      readerScrolledAt = performance.now();
    }, { passive: true });
  }
  addEventListener("pointerdown", () => { pointerHeld = true; }, { capture: true, passive: true });
  for (const type of ["pointerup", "pointercancel"]) {
    addEventListener(type, () => { pointerHeld = false; }, { capture: true, passive: true });
  }
  // Keys that scroll the page, unless they are typed into a field.
  const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"]);
  document.addEventListener("keydown", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const editable = target && ((target instanceof HTMLElement && target.isContentEditable) || target.closest("input,textarea,select,[contenteditable]"));
    if (editable) return;
    if (SCROLL_KEYS.has(event.key) || event.key === " ") {
      cancelAnimationFrame(locateSettle);
      locateSettle = 0;
      readerScrolledAt = performance.now();
    }
  });

  // The agent is injected before </body>, so the markup has parsed by the time
  // it runs -- but a document that builds itself in JavaScript has not. Its own
  // scripts run on DOMContentLoaded and load, and whatever they add arrives
  // after this snapshot would have been taken. Anchoring against a text the
  // document has since outgrown puts every highlight in the wrong place, so the
  // text is published when the document has settled, and again whenever it
  // changes. Painting adds no text, so a repaint never triggers a round trip --
  // and now that painting runs inside `quietly`, the observer never even sees
  // it happen.
  let published = null;

  function publish(force = false) {
    scan();
    const current = text();
    if (!force && current === published) return;
    published = current;
    post({ type: "ready", text: current });
    // Measured a frame later, once the new layout has settled, through the same
    // rAF path the scroll batch uses.
    requestAnimationFrame(measureReading);
  }

  let pending = null;
  const republish = () => {
    clearTimeout(pending);
    // A DOM change can leave visible text equal while still destroying
    // highlights. Signal the shell to repaint remembered annotations.
    pending = setTimeout(() => publish(true), 250);
  };

  // A PDF page that is built lazily swaps its hidden text for the real text
  // layer as it scrolls near. The text is the same, so the reader has nothing
  // new to hear: a full republish on every scroll would be a `ready` and a
  // repaint each time. Only this frame's own state is refreshed: the node table
  // is rescanned and the remembered highlights are painted again, since the
  // swap dropped any that sat on that page.
  let lazyPending = null;
  const lazyBuilt = () => {
    clearTimeout(lazyPending);
    lazyPending = setTimeout(() => {
      scan();
      // The swap dropped marks on the page, so the painted key no longer holds.
      paintedKey = null;
      if (lastRanges && lastRanges.length) highlight(lastRanges);
    }, 250);
  };
  const withinPage = (node) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return Boolean(element?.closest?.(".page[data-page]"));
  };
  const onMutations = (records) => {
    // Any change the observer sees was not made by painting, so it may have
    // unwrapped marks: the next highlight must paint again.
    paintedKey = null;
    if (records.every((record) => withinPage(record.target))) lazyBuilt();
    else republish();
  };

  function watch() {
    publish();
    // The first bundle runs in the child frame's load handler. The
    // parent's iframe load handler, and therefore Svelte's authenticated
    // frame binding, can settle just afterward. Repeat once on the next task;
    // later bundles remain mutation-driven.
    setTimeout(() => publish(true), 0);
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  if (document.readyState === "complete") watch();
  else addEventListener("load", watch, { once: true });
})();
