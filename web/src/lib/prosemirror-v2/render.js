import katex from "katex";
import DOMPurify from "dompurify";
import { m } from "../paraglide/messages.js";
import { projectComments } from "../prosemirror-shared/comments.js";
import "katex/dist/katex.min.css";
import katexCss from "katex/dist/katex.min.css?inline";
import "./render.css";
import { resolvedText } from "./resolved.js";
import { typstRenderable } from "./typst-blocks.js";
import { latexRenderable } from "./latex-blocks.js";

const renders = new WeakMap();
// Keep KaTeX descendants outside the editable DOM traversal when the browser moves the caret.
let inlineSheet;
// One LaTeX line separator: \\, \\* or \\[2pt].
const lineBreak = /^\s*\\\\\s*\*?\s*(?:\[[^[\]]*\])?\s*$/;

/** Recognize one complete native formula; keep all other objects as source. */
export function mathObject({ source, format, inline }) {
  if (typeof source !== "string" || !["latex", "typst", "markdown", "quarto", "org"].includes(format)) return null;
  const raw = source.trim();
  let expression = null;
  if (format === "typst") {
    if (raw.length > 2 && raw.startsWith("$") && raw.endsWith("$") && !raw.startsWith("$$")) {
      const body = raw.slice(1, -1);
      if (!/(^|[^\\])\$/.test(body)) expression = body;
    }
  } else {
    const pair = inline ? [["\\(", "\\)"], ["$", "$"]] : [["\\[", "\\]"], ["$$", "$$"]];
    for (const [open, close] of pair) {
      if (raw.startsWith(open) && raw.endsWith(close) && raw.length > open.length + close.length) {
        expression = raw.slice(open.length, -close.length);
        // Two adjacent formula objects are not one rendering owner.
        if (open.includes("$") && /(^|[^\\])\$/.test(expression)) expression = null;
        break;
      }
    }
    if (expression == null && (format === "latex" || format === "org") && !inline) {
      const environment = /^\\begin\{(equation\*?|align\*?|gather\*?|displaymath)\}([\s\S]*)\\end\{\1\}$/.exec(raw);
      if (environment) {
        const body = environment[2].replace(/\\label\s*\{[^{}]*\}/g, "");
        expression = /^(?:equation\*?|displaymath)$/.test(environment[1]) ? body
          : `\\begin{${environment[1]}}${body}\\end{${environment[1]}}`;
      }
    }
  }
  return expression?.trim() ? { expression, inline: Boolean(inline), native: source } : null;
}

/**
 * Render only presentation, never native source or owner identity.
 * @param {HTMLElement} dom Dedicated object-content element; its listeners stay with the caller.
 * @param {{source: string, format: string, inline: boolean, presentation?: string | null, displayText?: string | null, count?: number | null}} object
 * @param {{renderTypst?: (source: string, options: {inline: boolean, signal: AbortSignal}) => string | null | Promise<string | null>, renderTypstBlock?: (source: string, options: {signal: AbortSignal}) => string | null | Promise<string | null>, renderLatexBlock?: (source: string, options: {signal: AbortSignal}) => string | null | Promise<string | null>, macros?: Record<string, string>, resolved?: import("./resolved.js").Resolved | null}} options
 * @returns {() => void} Invalidate pending work without clearing a newer render.
 */
export function renderObject(dom, object, { renderTypst, renderTypstBlock, renderLatexBlock, macros, resolved = null } = {}) {
  renders.get(dom)?.();
  const controller = new AbortController();
  let active = true;
  const cleanup = () => {
    active = false;
    controller.abort();
    if (renders.get(dom) === cleanup) renders.delete(dom);
  };
  renders.set(dom, cleanup);
  dom.classList.toggle("pmv2-break", object.format === "latex" && object.inline && lineBreak.test(object.source));
  const label = object.presentation === "preamble" ? m.folds_preamble()
    : object.presentation === "org-include" ? m.folds_include()
    : object.presentation === "org-bibliography" ? m.insert_bibliography()
    : object.presentation === "front-matter" ? m.markdown_widgets_frontmatter_keys({ count: object.count ?? 0 }) : null;
  const makeTitle = object.presentation === "make-title";
  const logo = object.format === "latex" && object.inline
    ? /^\\(LaTeX|TeX)(?:\{\})?$/.exec(object.source.trim())?.[1] : null;
  const editSource = m.pm_edit_source();
  const orgSource = object.presentation === "org-source";
  const codeBlock = !object.inline && (orgSource || (object.format === "latex"
    ? /^\\begin\{(?:verbatim\*?|lstlisting|minted)\}/.test(object.source.trimStart())
    : /^(?:>\s*)*(?:`{3,}|~{3,})/.test(object.source.trimStart())));
  dom.classList.toggle("pmv2-code-block", codeBlock);
  dom.classList.toggle("pmv2-source-pill", Boolean(label));
  dom.classList.toggle("pmv2-make-title", makeTitle);
  dom.classList.toggle("pmv2-latex-logo", Boolean(logo));
  dom.classList.toggle("pmv2-source-chip", object.presentation === "source-chip");
  dom.classList.toggle("pmv2-latex-tie", object.presentation === "tie");
  dom.classList.remove("pmv2-resolved");
  if (makeTitle) dom.title = editSource;
  else dom.removeAttribute("title");
  dom.setAttribute("aria-label", label ?? editSource);
  const fallback = () => {
    if (!active) return;
    // Native source stays discoverable through the title and accessible description.
    const plain = object.inline && !logo && !label && !makeTitle && object.presentation !== "org-source" ? resolvedText(object.source, object.format, resolved) : null;
    dom.textContent = makeTitle ? "✎" : (logo ?? label ?? plain ?? object.displayText ?? object.source);
    if (orgSource) {
      const code = dom.ownerDocument.createElement("code");
      code.textContent = dom.textContent;
      dom.replaceChildren(code);
    }
    if (logo) {
      // Use the same raised A and lowered E as the HTML preview.
      const letter = value => {
        const span = dom.ownerDocument.createElement("span");
        span.textContent = value;
        return span;
      };
      dom.replaceChildren(...(logo === "LaTeX" ? ["L", letter("a")] : []), "T", letter("e"), "X");
    }
    dom.classList.remove("pmv2-rendered-math", "pmv2-rendered-display", "pmv2-rendered-typst-block", "pmv2-rendered-latex-block");
    if (plain != null) {
      dom.classList.add("pmv2-resolved");
      dom.title = object.source;
      dom.setAttribute("aria-description", object.source);
    } else if (logo || makeTitle) dom.setAttribute("aria-description", logo ?? object.source);
    else dom.removeAttribute("aria-description");
  };
  // A block the compiler draws (a Typst call, an allow-listed LaTeX environment): the previous drawing stays until the new one lands.
  const drawBlock = (draw, className) => {
    if (!dom.classList.contains(className)) dom.textContent = object.source;
    Promise.resolve().then(() => active ? draw(object.source, { signal: controller.signal }) : null)
      .then(html => {
        if (!active) return;
        if (typeof html !== "string" || !html) { fallback(); return; }
        try {
          // foreignObject carries the text labels of LaTeXML's TikZ pictures; the HTML inside it is still sanitized.
          const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true, svg: true }, ADD_TAGS: ["foreignObject"], FORBID_TAGS: ["style", "link", "meta", "base"], HTML_INTEGRATION_POINTS: { "annotation-xml": true, foreignobject: true } });
          if (!clean.trim()) { fallback(); return; }
          const wrapper = dom.ownerDocument.createElement("div");
          wrapper.className = "pmv2-rendered-block";
          wrapper.innerHTML = clean;
          dom.replaceChildren(wrapper);
          dom.classList.add(className);
          dom.setAttribute("aria-description", object.source);
        } catch { fallback(); }
      }, fallback);
    return cleanup;
  };
  const blockable = !orgSource && object.presentation !== "code" && !object.inline;
  if (renderTypstBlock && typstRenderable(object) && blockable) return drawBlock(renderTypstBlock, "pmv2-rendered-typst-block");
  if (renderLatexBlock && object.format === "latex" && blockable && latexRenderable(object)) return drawBlock(renderLatexBlock, "pmv2-rendered-latex-block");
  const math = orgSource || object.presentation === "code" ? null : mathObject(object);
  if (!math) { fallback(); return cleanup; }
  // Retain the previous rendering while a native compiler request is pending.
  if (!dom.classList.contains("pmv2-rendered-math")) dom.textContent = object.source;
  const install = html => {
    if (!active) return;
    if (math.inline && object.format !== "typst" && dom.ownerDocument && typeof ShadowRoot !== "undefined" && "adoptedStyleSheets" in ShadowRoot.prototype) {
      if (!inlineSheet) {
        inlineSheet = new CSSStyleSheet();
        inlineSheet.replaceSync(katexCss + "\n.katex{font-size:1.05em}");
      }
      const host = dom.ownerDocument.createElement("span"), root = host.attachShadow({ mode: "open" });
      root.adoptedStyleSheets = [inlineSheet];
      root.innerHTML = html;
      dom.replaceChildren(host);
    } else dom.innerHTML = math.inline ? html : `<div class="pmv2-display-scroll">${html}</div>`;
    dom.classList.add("pmv2-rendered-math");
    dom.classList.toggle("pmv2-rendered-display", !math.inline);
    const spoken = math.expression.includes("%") && (object.format === "markdown" || object.format === "quarto") ? projectComments(math.expression, "latex").text : math.expression;
    dom.setAttribute("aria-description", spoken.replace(/\s+/g, " ").trim());
  };
  if (object.format !== "typst") {
    try {
      install(katex.renderToString(math.expression, { displayMode: !math.inline, throwOnError: true,
        strict: "ignore", trust: false, output: "htmlAndMathml", macros: { ...macros } }));
    } catch { fallback(); }
    return cleanup;
  }
  if (!renderTypst) { fallback(); return cleanup; }
  // The host owns compiler loading, project context, packages and caching.
  Promise.resolve().then(() => active ? renderTypst(object.source, { inline: math.inline, signal: controller.signal }) : null)
    .then(html => {
      if (!active) return;
      if (typeof html !== "string" || !html) { fallback(); return; }
      try {
        const template = dom.ownerDocument.createElement("template");
        template.innerHTML = DOMPurify.sanitize(html, { USE_PROFILES: { mathMl: true } });
        const nativeMath = template.content.querySelector("math");
        if (!nativeMath) { fallback(); return; }
        install(nativeMath.outerHTML);
      } catch { fallback(); }
    }, fallback);
  return cleanup;
}
