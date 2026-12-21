import { projectComments } from "../prosemirror-shared/comments.js";
import { authoredBody } from "./html-elements.js";

// A comment is hidden only when it falls between verified text runs.
// Never infer ownership from the spelling of a rendered paragraph.
export function hiddenComment(source, format, from, to) {
  if (from >= to) return null;
  if (format === "html") {
    if (!source.slice(from, to).includes("<!--")) return null;
    /** @type {(import("parse5").DefaultTreeAdapterTypes.ChildNode | null)[]} */
    const stack = [authoredBody(source)];
    while (stack.length) {
      const node = stack.pop();
      if (!node) continue;
      const loc = node.sourceCodeLocation;
      if (node.nodeName === "#comment" && loc && loc.startOffset >= from && loc.endOffset <= to)
        return { from: loc.startOffset, to: loc.endOffset };
      if ("childNodes" in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
    }
    return null;
  }
  const { spans } = projectComments(source, format);
  return spans.find(span => span.from >= from && span.to <= to) ?? null;
}
