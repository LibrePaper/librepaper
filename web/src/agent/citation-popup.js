// A hover popup for citations in the document preview. Hovering a citation
// shows the bibliography entry it points at, so the author can check a
// reference without scrolling to the end of the paper.
//
// Markdown and Quarto citations are `span.citation[data-cites]` (optionally
// with a `#ref-` link per entry); LaTeX citations come from LaTeXML as
// `cite` elements holding `a.ltx_ref` links to `#bib...` items.

const LINK_SELECTOR = 'a[href^="#ref-"], a.ltx_ref[href^="#bib"]';
const CITATION_SELECTOR = ".citation[data-cites]";
const ANCHOR_SELECTOR = ".citation, cite";

// The ids of the bibliography entries a hovered element cites, or [].
export function citationEntryIds(target) {
  const link = target?.closest?.(LINK_SELECTOR);
  if (link && link.closest(ANCHOR_SELECTOR)) {
    const href = link.getAttribute("href") || "";
    try {
      return [decodeURIComponent(href.slice(1))];
    } catch {
      // A malformed escape: fall back to the raw id, which simply won't match.
      return [href.slice(1)];
    }
  }
  const span = target?.closest?.(CITATION_SELECTOR);
  if (span) {
    return (span.getAttribute("data-cites") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((key) => `ref-${key}`);
  }
  return [];
}

const STYLE = `
  [role="tooltip"] {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 2147483000;
    box-sizing: border-box;
    max-width: 28rem;
    padding: .6rem .8rem;
    border: 1px solid var(--lp-rule, #ccc);
    border-radius: 6px;
    background: var(--lp-paper, #fff);
    color: var(--lp-ink, #1a1a1a);
    box-shadow: 0 4px 16px rgb(0 0 0 / .15);
    font: .9rem/1.45 var(--lp-sans, system-ui, sans-serif);
    pointer-events: none;
  }
  [role="tooltip"][hidden] { display: none; }
  .entry + .entry { margin-top: .4rem; }
`;

// Installs the popup into `document`. `quietly` is the frame's helper that
// runs a DOM change the document observer should not see. Only mouse hovers
// open the popup: touch and pen have no hover to point at.
export function installCitationPopup({ document, window, quietly = (fn) => fn() }) {
  let host = null;
  let popup = null;
  let anchor = null;
  let timer = 0;

  quietly(() => {
    // The host sits on documentElement, outside body, so a live preview's
    // body replacement cannot wipe it. Its shadow root keeps the popup's
    // styles and text out of the document and out of scan().
    host = document.createElement("div");
    host.setAttribute("data-librepaper-citation-popup", "");
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    popup = document.createElement("div");
    popup.setAttribute("role", "tooltip");
    popup.hidden = true;
    root.append(style, popup);
    document.documentElement.appendChild(host);
  });

  function hide() {
    clearTimeout(timer);
    timer = 0;
    anchor = null;
    if (popup) {
      popup.hidden = true;
      popup.replaceChildren();
    }
  }

  // Fill the popup with copies of the entries and place it under the citation,
  // or above it when it would overflow the bottom of the viewport.
  function show(citation, entries) {
    const blocks = entries.map((entry) => {
      const block = document.createElement("div");
      block.className = "entry";
      for (const node of entry.childNodes) {
        const copy = node.cloneNode(true);
        if (copy.nodeType === 1) {
          copy.removeAttribute("id");
          copy.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
        }
        block.appendChild(copy);
      }
      return block;
    });
    popup.replaceChildren(...blocks);
    popup.style.top = "0px";
    popup.style.left = "0px";
    popup.hidden = false;

    const margin = 8;
    const gap = 6;
    const rect = citation.getBoundingClientRect();
    const box = popup.getBoundingClientRect();
    const width = window.innerWidth;
    const height = window.innerHeight;
    let top = rect.bottom + gap;
    if (top + box.height > height - margin && rect.top - gap - box.height >= margin) {
      top = rect.top - gap - box.height;
    }
    const left = Math.min(Math.max(rect.left, margin), Math.max(margin, width - margin - box.width));
    popup.style.top = `${Math.round(top)}px`;
    popup.style.left = `${Math.round(left)}px`;
  }

  document.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return;
    const citation = event.target?.closest?.(ANCHOR_SELECTOR);
    // In `[@smith; @jones]` each entry has its own link, and moving from one
    // to the next must switch the popup, so a link is the hovered thing when
    // there is one, and the whole citation only between or without links.
    const link = citation && event.target.closest(LINK_SELECTOR);
    const hovered = link && citation.contains(link) ? link : citation;
    if (hovered && hovered === anchor) return;
    hide();
    const ids = citationEntryIds(event.target);
    const entries = ids.map((id) => document.getElementById(id)).filter(Boolean);
    if (!hovered || entries.length === 0) return;
    anchor = hovered;
    timer = setTimeout(() => {
      timer = 0;
      if (anchor === hovered) show(hovered, entries);
    }, 250);
  }, { passive: true });

  document.addEventListener("pointerout", (event) => {
    if (!anchor) return;
    const next = event.relatedTarget;
    if (next && anchor.contains?.(next)) return;
    hide();
  }, { passive: true });

  document.addEventListener("scroll", hide, { capture: true, passive: true });
  document.addEventListener("pointerdown", hide, { passive: true });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
}
