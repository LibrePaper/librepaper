import "./editor-source-controls.css";
import headings from "../styles/document-headings.css?raw";
import content from "../styles/document-content.css?raw";
import latexml from "../styles/document-latexml.css?raw";
import "../styles/document-typography.css";
import surface from "./document-surface-css.js";

const styledDocuments = new WeakSet();

/** @param {Document} document */
export function installEditorDocumentCss(document) {
  if (styledDocuments.has(document)) return;
  const style = document.createElement("style");
  style.textContent = `
    .pm-content.pmv2-content {
      --lp-paper: var(--color-shell, Canvas);
      --lp-ink: var(--pm-ink, var(--color-text, CanvasText));
      --lp-accent: var(--pm-accent, var(--color-brand, LinkText));
      ${surface}
      @media not print {
        [data-mode="dark"] & { --lp-code-tint: 6%; }
      }
      ${content}
      ${latexml}
      figure img[hidden] { display: none; }
      .pmv2-figure-missing { display: block; padding: 1rem; background: color-mix(in srgb, var(--color-text, CanvasText) 5%, transparent); color: var(--color-text-secondary, GrayText); text-align: center; }
      .pmv2-figure-missing[hidden] { display: none; }
    }
    .pm-paper .pm-content.pmv2-content, .pm-content.pmv2-content {
      :is(h1,h2,h3,h4,h5,h6) { padding: 0; }
      ${headings}
    }
  `;
  document.head.append(style);
  styledDocuments.add(document);
}
