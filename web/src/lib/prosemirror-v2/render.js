import katex from "katex";
import DOMPurify from "dompurify";
import { projectComments } from "../prosemirror/comments.js";
import "katex/dist/katex.min.css";
import katexCss from "katex/dist/katex.min.css?inline";
import "./render.css";

const renders = new WeakMap();
// Keep KaTeX descendants outside the editable DOM traversal when the browser moves the caret.
let inlineSheet;
// One LaTeX line separator: \\, \\* or \\[2pt].
const lineBreak = /^\s*\\\\\s*\*?\s*(?:\[[^[\]]*\])?\s*$/;

/** Recognize one complete native formula; keep all other objects as source. */
export function mathObject({ source, format, inline }) {
  if (typeof source !== "string" || !["latex", "typst", "markdown", "quarto"].includes(format)) return null;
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
    if (expression == null && format === "latex" && !inline) {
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
 * @param {{source: string, format: string, inline: boolean}} object
 * @param {{renderTypst?: (source: string, options: {inline: boolean, signal: AbortSignal}) => string | null | Promise<string | null>}} options
 * @returns {() => void} Invalidate pending work without clearing a newer render.
 */
export function renderObject(dom, object, { renderTypst } = {}) {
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
  // Compact setup directives visually. The same button still owns the full source.
  const compactSource = !object.inline && (object.format === "latex"
    ? /^\\(?:documentclass|usepackage|maketitle)\b/.test(object.source.trim())
    : (object.format === "markdown" || object.format === "quarto") &&
      /^---\r?\n(?:(?:bibliography|bibliography-style):[^\r\n]*\r?\n)+---$/.test(object.source.trim()));
  dom.classList.toggle("pmv2-compact-source", compactSource);
  const fallback = () => {
    if (!active) return;
    dom.textContent = object.source;
    dom.classList.remove("pmv2-rendered-math", "pmv2-rendered-display");
    dom.removeAttribute("aria-description");
  };
  const math = mathObject(object);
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
    } else dom.innerHTML = html;
    dom.classList.add("pmv2-rendered-math");
    dom.classList.toggle("pmv2-rendered-display", !math.inline);
    const spoken = math.expression.includes("%") && (object.format === "markdown" || object.format === "quarto") ? projectComments(math.expression, "latex").text : math.expression;
    dom.setAttribute("aria-description", spoken.replace(/\s+/g, " ").trim());
  };
  if (object.format !== "typst") {
    try {
      install(katex.renderToString(math.expression, { displayMode: !math.inline, throwOnError: true,
        strict: "ignore", trust: false, output: "htmlAndMathml" }));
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
