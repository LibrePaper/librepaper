import { adjacentLiterals } from "./markdown-object.js";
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

export function imagePositions(project, position, locateHtml = htmlElements(project.texts[project.active || project.main]), runs = new Map()) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const authored = /\.html?$/i.test(file) && typeof source === "string";
  const markdown = /\.(?:md|markdown)$/i.test(file) && file === project.main && typeof source === "string";
  const quarto = /\.qmd$/i.test(file) && typeof source === "string";
  let locateAuthored;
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
      if (!gap) return false;
      const raw = source.slice(gap.from, gap.to);
      const trimmed = raw.trim();
      const from = gap.from + raw.length - raw.trimStart().length;
      const to = from + trimmed.length;
      // Restrict the unstamped path to a literal inline image with the
      // same alt text and destination. Rewritten URLs need element origins.
      const literal = /^!\[([^\[\]\r\n]*)\]\(([^\s()<>"']+)\)$/.exec(trimmed);
      if (!literal || literal[1] !== element.getAttribute("alt") ||
          literal[2] !== element.getAttribute("src")) return false;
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
