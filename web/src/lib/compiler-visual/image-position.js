import { adjacentLiterals } from "./markdown-object.js";
import { compilerImageSource } from "./image-assets.js";
import { htmlElements } from "./html-elements.js";
import { bracketEnd, markdownInlineAt } from "../prosemirror-v2/markdown-native.js";

const htmlNamespace = "http://www.w3.org/1999/xhtml";

function authoredPositions(source, file, locate) {
  return element => {
    const node = locate(element);
    const tag = node?.sourceCodeLocation?.startTag;
    if (!tag || node.attrs.find(attr => attr.name === "alt")?.value !==
        (element.getAttribute("alt") ?? undefined)) return false;
    const { startOffset: from, endOffset: to } = tag;
    if (!/^<img(?=[\t\n\f\r />])[\s\S]*>$/i.test(source.slice(from, to))) return false;
    return { file, from, to };
  };
}

function captionedImage(element, file, source, runs) {
  const figure = element.closest?.("figure");
  if (!figure || figure.querySelectorAll("img").length !== 1) return null;
  const caption = figure.querySelector(":scope > figcaption");
  if (!caption || caption.contains(element)) return null;
  const walker = figure.ownerDocument.createTreeWalker(caption, 4);
  const candidates = new Map();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const run of runs.get(node) ?? []) {
      if (!run.editable || run.file !== file || run.from >= run.to) continue;
      const label = source.slice(run.from, run.to);
      if (!label || label !== node.data.slice(run.start, run.end)) continue;
      const from = run.from - 2;
      const newline = source.indexOf("\n", run.to);
      const end = newline < 0 ? source.length : newline;
      const to = run.to + source.slice(run.to, end).trimEnd().length;
      const raw = source.slice(from, to);
      if (raw.includes("{{<")) continue;
      // The caption must own the complete literal label at the start of a
      // standalone image line. Generated counters can precede it in the DOM.
      if (from < 0 || !/^(?: {0,3})$/.test(source.slice(source.lastIndexOf("\n", from - 1) + 1, from))) continue;
      const literal = /^!\[([^\[\]\\`*_<>&\r\n]+)\]\(([^\s()<>"'\\]+)\)(?:\{[^\r\n]*\})?$/.exec(raw);
      if (!literal || literal[1] !== label || literal[2] !== compilerImageSource(element) ||
          markdownInlineAt(source, from, to)?.to !== to) continue;
      candidates.set(from, { file, from, to, sourceObject: "md-image", raw });
    }
  }
  return candidates.size === 1 ? candidates.values().next().value : null;
}

export function imagePositions(project, position, locateHtml = htmlElements(project.texts[project.active || project.main]), runs = new Map()) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const authored = /\.html?$/i.test(file) && typeof source === "string";
  const markdown = /\.(?:md|markdown)$/i.test(file) && file === project.main && typeof source === "string";
  const quarto = /\.qmd$/i.test(file) && typeof source === "string";
  let locateAuthored;
  const captionClaims = new Map();
  return element => {
    if (element.localName !== "img" || element.namespaceURI !== htmlNamespace) return false;
    if (authored) {
      locateAuthored ??= authoredPositions(source, file, locateHtml);
      return locateAuthored(element);
    }
    if (!markdown && !quarto) return false;
    let jump = position(element);
    if (quarto) {
      const gap = adjacentLiterals(element, file, source, runs, true);
      if (!gap) {
        const captioned = captionedImage(element, file, source, runs);
        if (!captioned) return false;
        const previous = captionClaims.get(captioned.from);
        if (previous) captioned.duplicate = previous.duplicate = true;
        captionClaims.set(captioned.from, captioned);
        return captioned;
      }
      const raw = source.slice(gap.from, gap.to);
      const trimmed = raw.trim();
      const from = gap.from + raw.length - raw.trimStart().length;
      const to = from + trimmed.length;
      // Restrict the unstamped path to a literal inline image with the
      // same alt text and destination. Rewritten URLs need element origins.
      const literal = /^!\[([^\[\]\r\n]*)\]\(([^\s()<>"']+)\)$/.exec(trimmed);
      if (!literal || literal[1] !== element.getAttribute("alt") ||
          literal[2] !== compilerImageSource(element)) return false;
      jump = { file, from, to, sourceObject: "md-image", raw: trimmed };
    }
    if (!jump || jump.file !== file) return false;
    const { from, to } = jump;
    if (!source.startsWith("![", from)) return false;
    const afterLabel = bracketEnd(source, from + 1, to);
    if (afterLabel == null || !["(", "["].includes(source[afterLabel]) ||
        source.slice(from, to).includes("{{<") ||
        markdownInlineAt(source, from, to)?.to !== to) return false;
    // Keep the original claim object so a later duplicate invalidates it too.
    Reflect.deleteProperty(jump, "math");
    return jump;
  };
}
