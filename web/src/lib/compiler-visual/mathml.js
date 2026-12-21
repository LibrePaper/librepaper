import { parseFragment } from "parse5";
import { htmlElements } from "./html-elements.js";

const namespace = "http://www.w3.org/1998/Math/MathML";

// Walk the same body child path in both parsers. A missing or implied closing
// tag never authorizes replacing the rest of the document.
export function mathmlPositions(source, file, locate = htmlElements(source)) {
  return element => {
    if (element.localName !== "math") return false;
    const node = locate(element);
    const loc = node?.sourceCodeLocation;
    if (node?.namespaceURI !== namespace || node.tagName !== "math" || !loc?.startTag || !loc.endTag) return false;
    return { file, from: loc.startOffset, to: loc.endOffset, mathml: true };
  };
}

// Only allow presentation MathML in a Visual edit. Rendering still passes
// through the same inert parsing and sanitizer as all other drawings.
export function presentationMathML(text) {
  if (!text) return true;
  const root = parseFragment(text, { sourceCodeLocationInfo: true });
  const [math] = root.childNodes;
  const safe = n => n.nodeName === "#text" || n.namespaceURI === namespace &&
    !["annotation", "annotation-xml", "mglyph", "maction", "script", "style", "iframe", "object", "embed"].includes(n.tagName) &&
    n.attrs.every(a => !a.prefix && !/^(?:on|style$|href$|src$)/i.test(a.name)) &&
    n.childNodes.every(safe);
  return root.childNodes.length === 1 && "tagName" in math && math.tagName === "math" &&
    !!math.sourceCodeLocation?.endTag && safe(math);
}
