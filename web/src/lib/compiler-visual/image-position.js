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

export function imagePositions(project, position, locateHtml = htmlElements(project.texts[project.active || project.main])) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const authored = /\.html?$/i.test(file) && typeof source === "string";
  const markdown = /\.(?:md|markdown)$/i.test(file) && file === project.main && typeof source === "string";
  let locateAuthored;
  return element => {
    if (element.localName !== "img" || element.namespaceURI !== htmlNamespace) return false;
    if (authored) {
      locateAuthored ??= authoredPositions(source, file, locateHtml);
      return locateAuthored(element);
    }
    if (!markdown) return false;
    const jump = position(element);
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
