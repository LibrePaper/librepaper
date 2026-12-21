import { parse } from "parse5";
import { bracketEnd, markdownInlineAt } from "../prosemirror-v2/markdown-native.js";

const htmlNamespace = "http://www.w3.org/1999/xhtml";

function authoredPositions(source, file) {
  const html = parse(source, { sourceCodeLocationInfo: true }).childNodes
    .find(node => "tagName" in node && node.tagName === "html");
  const body = html && "childNodes" in html && html.childNodes
    .find(node => "tagName" in node && node.tagName === "body");
  return element => {
    const path = [];
    for (let node = element; node !== element.ownerDocument.body; node = node.parentNode) {
      if (!node.parentNode) return false;
      path.push(node);
    }
    if (!body || !("tagName" in body)) return false;
    let node = body;
    for (const child of path.reverse()) {
      const next = node.childNodes[Array.prototype.indexOf.call(child.parentNode.childNodes, child)];
      if (!next || !("tagName" in next) || next.tagName !== child.localName ||
          next.namespaceURI !== child.namespaceURI) return false;
      node = next;
    }
    const tag = node?.sourceCodeLocation?.startTag;
    if (!tag || node.attrs.find(attr => attr.name === "alt")?.value !==
        (element.getAttribute("alt") ?? undefined)) return false;
    const { startOffset: from, endOffset: to } = tag;
    if (!/^<img(?=[\t\n\f\r />])[\s\S]*>$/i.test(source.slice(from, to))) return false;
    return { file, from, to };
  };
}

export function imagePositions(project, position) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const authored = /\.html?$/i.test(file) && typeof source === "string";
  const markdown = /\.(?:md|markdown)$/i.test(file) && file === project.main && typeof source === "string";
  let locateAuthored;
  return element => {
    if (element.localName !== "img" || element.namespaceURI !== htmlNamespace) return false;
    if (authored) {
      locateAuthored ??= authoredPositions(source, file);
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
