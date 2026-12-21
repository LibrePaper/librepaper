import { parse } from "parse5";

export function authoredBody(source) {
  const html = parse(source, { sourceCodeLocationInfo: true }).childNodes
    .find(node => "tagName" in node && node.tagName === "html");
  if (!html || !("tagName" in html)) return null;
  const body = html.childNodes.find(node => "tagName" in node && node.tagName === "body");
  return body && "tagName" in body ? body : null;
}

// Follow the same child-node path through both inert trees. Parser repairs
// or a namespace mismatch can invalidate the association.
export function htmlElements(source) {
  /** @type {ReturnType<typeof authoredBody>} */
  let body = null;
  let parsed = false;
  return (/** @type {Element} */ element) => {
    const path = [];
    const domBody = element.ownerDocument.body;
    for (let node = element; node !== domBody; node = node.parentElement) {
      const parent = node.parentElement;
      if (!parent) return null;
      path.push({ node, index: Array.prototype.indexOf.call(parent.childNodes, node) });
    }
    if (!parsed) {
      body = authoredBody(source);
      parsed = true;
    }
    if (!body || body.namespaceURI !== domBody.namespaceURI) return null;
    let node = body;
    for (const { node: child, index } of path.reverse()) {
      const next = node.childNodes[index];
      if (!next || !("tagName" in next) || next.tagName !== child.localName ||
          next.namespaceURI !== child.namespaceURI) return null;
      node = next;
    }
    return node;
  };
}
