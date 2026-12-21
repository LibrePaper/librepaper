import DOMPurify from "dompurify";

// A peer can supply arbitrary HTML. Parse in an inert template so even
// discarded images cannot load. Keep only document structure and MathML,
// with no URL, styling, navigation or source-position attributes.
function sanitizedStructure(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const wrapper = template.content.ownerDocument.createElement("div");
  wrapper.append(template.content);
  DOMPurify.sanitize(wrapper, {
    IN_PLACE: true,
    ALLOWED_TAGS: `
      main article header footer section aside nav h1 h2 h3 h4 h5 h6
      div p span br hr pre code blockquote strong b em i small u s del ins sub sup
      ul ol li dl dt dd figure figcaption table caption colgroup col thead tbody tfoot tr th td
      math semantics mrow mi mn mo ms mspace mtext mfrac msqrt mroot msub msup msubsup
      munder mover munderover mmultiscripts mprescripts mtable mtr mtd mstyle mphantom
      mpadded menclose merror mfenced
    `.trim().split(/\s+/),
    ALLOWED_ATTR: ["colspan", "rowspan", "start", "display", "mathvariant", "displaystyle"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  return wrapper;
}

export function sharedPreviewHtml(html) {
  const wrapper = sanitizedStructure(html);
  if (!wrapper.textContent.trim()) return null;
  return `<!doctype html><html><head></head><body>${wrapper.innerHTML}</body></html>`;
}

export function embeddedProjectHtml(html) {
  const wrapper = sanitizedStructure(html);
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}"></head><body>${wrapper.innerHTML}</body></html>`;
}
