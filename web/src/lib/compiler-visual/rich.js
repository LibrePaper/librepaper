import DOMPurify from "dompurify";
import katex from "katex";

const displayMath = ".ltx_equation,.ltx_equationgroup,math[display=block],span[data-math-style=display],.math.display,.katex-display,.typst-equation";

export function richKind(element) {
  if (element.matches("figure,.ltx_figure," + displayMath)) return "block";
  if (element.matches("table")) {
    if (element.matches("[role=presentation],[role=none]") || element.querySelector("table")) return "block";
    for (const cell of element.querySelectorAll("[rowspan],[colspan]")) {
      if (cell.rowSpan === 0 || cell.rowSpan > 1 || cell.colSpan > 1) return "block";
    }
  }
  return element.matches("svg,img,math,span[data-math-style=inline],.ltx_Math,.math.inline,.katex") ? "inline" : null;
}

let sheet;

function styles() {
  if (sheet) return sheet;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host { isolation:isolate; contain:layout paint style; max-width:100%; white-space:normal }
    :host([data-rich=inline]) { display:inline-block; vertical-align:baseline; overflow:auto }
    :host([data-rich=block]) { display:block; overflow:auto; margin:.75em 0; text-align:center }
    /* Size to the full equation, including ink outside the line box.
       Only an equation wider than the column needs a scroll axis. */
    :host([data-equation]) { display:flex; justify-content:safe center; overflow-y:hidden }
    :host([data-equation]) > * { flex:none }
    img,svg { max-width:100%; vertical-align:middle }
    figure,p { margin:.4em auto }
    figcaption,caption,[data-missing-image] { font-size:.9em; color:var(--color-text-secondary) }
    table { margin:auto; border-collapse:collapse; font-size:.92em }
    td,th { padding:.3em .65em; border:1px solid var(--color-border) }
    th { background:var(--color-raised) }
    .ltx_equation,.ltx_equationgroup { width:100%; font-size:1em }
    :is(.ltx_equation,.ltx_equationgroup) td { border:0; padding:.15em; white-space:nowrap }
    .ltx_align_right { text-align:right }
    .ltx_align_left { text-align:left }
    .ltx_align_center { text-align:center }
    .ltx_eqn_pad { width:50% }
    .ltx_font_bold { font-weight:bold }
    .ltx_font_italic { font-style:italic }
    .katex-html { display:none }
  `);
  return sheet;
}

const tags = `
  p div span br strong b em i u s sub sup code small img figure figcaption
  table caption colgroup col thead tbody tfoot tr td th
  math semantics mrow mi mn mo ms mspace mtext mfrac msqrt mroot msub msup msubsup
  munder mover munderover mmultiscripts mprescripts mtable mtr mtd mstyle mphantom
  mpadded menclose merror mfenced
  svg g defs symbol use path rect circle ellipse line polygon polyline text tspan
  title desc lineargradient radialgradient stop
`.trim().split(/\s+/);
const attrs = `
  class id alt src width height colspan rowspan display mathvariant displaystyle
  scriptlevel stretchy accent accentunder fence separator symmetric largeop movablelimits
  lspace rspace minsize maxsize linethickness columnalign rowalign columnspacing rowspacing
  viewbox preserveaspectratio d points transform x y dx dy x1 y1 x2 y2 r rx ry cx cy
  href xlink:href fill fill-rule fill-opacity stroke stroke-width stroke-opacity
  stroke-linecap stroke-linejoin stroke-dasharray opacity text-anchor font-size
  offset stop-color stop-opacity gradientunits gradienttransform
`.trim().split(/\s+/);
const raster = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+={0,2}$/i;
const color = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d.,% /+-]+\))$/i;
const local = /^#[\w.:-]+$/;
const imageLength = /^(?:\d+(?:\.\d+)?|\.\d+)(?:%|pt)$/;

function sanitized(html, host) {
  // Parse inside an inert template so even a rejected image cannot request
  // its URL while DOMPurify is inspecting the tree. Never reparse the result.
  const template = document.createElement("template");
  template.innerHTML = html;
  const wrapper = template.content.ownerDocument.createElement("div");
  wrapper.append(template.content);
  const imageDimensions = new WeakMap();
  for (const image of wrapper.querySelectorAll("img")) {
    // Q2 also emits relative dimensions directly on the image. Apply
    // them to the inline host's containing column just like CSS dimensions.
    const width = image.style.width || image.getAttribute("width") || "";
    const height = image.style.height || image.getAttribute("height") || "";
    if (imageLength.test(width)) imageDimensions.set(image, { width, height: "auto" });
    else if (imageLength.test(height)) imageDimensions.set(image, { width: "auto", height });
  }
  // Comrak emits TeX text. Keep generated MathML inside the same sanitizer.
  const formula = wrapper.firstElementChild;
  if (formula?.matches("span[data-math-style=inline],span[data-math-style=display]")) {
    const tex = formula.textContent;
    try {
      katex.render(tex, /** @type {HTMLSpanElement} */ (formula), {
        output: "mathml", displayMode: formula.getAttribute("data-math-style") === "display",
        trust: false, throwOnError: true, maxExpand: 1000, maxSize: 20,
      });
    } catch {
      formula.textContent = tex;
    }
  }
  DOMPurify.sanitize(wrapper, {
    IN_PLACE: true, ALLOWED_TAGS: tags, ALLOWED_ATTR: attrs,
    ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
    FORBID_CONTENTS: ["script", "style", "template", "iframe", "object", "foreignobject", "annotation", "annotation-xml"],
  });
  for (const el of wrapper.querySelectorAll("*")) {
    // SVG paint accepts CSS URL syntax including escaped identifiers. Only
    // allow colors. Local use references are needed for Typst glyphs.
    for (const name of ["fill", "stroke", "stop-color"]) {
      if (el.hasAttribute(name) && !color.test(el.getAttribute(name))) el.removeAttribute(name);
    }
    for (const name of ["href", "xlink:href"]) {
      if (el.localName !== "use" || !local.test(el.getAttribute(name))) el.removeAttribute(name);
    }
    if (el.localName !== "img") el.removeAttribute("src");
    else if (!raster.test(el.getAttribute("src"))) {
      const fallback = document.createElement("span");
      fallback.dataset.missingImage = "";
      fallback.textContent = el.getAttribute("alt") || "▧";
      el.replaceWith(fallback);
    } else {
      const dimensions = imageDimensions.get(el);
      if (!dimensions) continue;
      const { width, height } = dimensions;
      const image = /** @type {HTMLImageElement} */ (el);
      // An inline rich host shrink-wraps its contents. Size the host against
      // the text column so the percentage does not resolve against the image.
      if (width.endsWith("%") && host.dataset.rich === "inline" && image.parentElement === wrapper) {
        host.style.width = width;
        image.style.width = "100%";
      } else {
        image.style.width = width;
      }
      image.style.height = height;
    }
  }
  return wrapper;
}

export function richDOM(htmlString, kind) {
  const host = document.createElement(kind === "inline" ? "span" : "div");
  host.contentEditable = "false";
  host.dataset.rich = kind;
  const shadow = host.attachShadow({ mode: "open" });
  const wrapper = sanitized(htmlString, host);
  if (wrapper.firstElementChild?.matches("img") && wrapper.children.length === 1) host.dataset.image = "";
  if (kind === "block" && wrapper.querySelector(displayMath)) host.dataset.equation = "";
  shadow.adoptedStyleSheets = [styles()];
  shadow.append(...wrapper.childNodes);
  return host;
}
