// The house stylesheet's text, bundled with the app. It is the only copy:
// the wasm renderers no longer embed it, so every page that shows it takes it
// from here.
import headings from "../styles/document-headings.css?raw";
import content from "../styles/document-content.css?raw";
import css from "../styles/document.css?raw";
import latexml from "../styles/document-latexml.css?raw";
import typography from "../styles/document-typography.css?raw";
import surface from "./document-surface-css.js";

export default `
:root { ${surface} }
@media not print {
  .lp-dark { --lp-code-tint: 6%; ${surface} }
}
${headings}
${content}
${css}
${latexml}
${typography}
`;
