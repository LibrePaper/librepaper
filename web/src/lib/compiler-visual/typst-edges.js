import { typstTokenAt } from "../prosemirror-v2/typst.js";
import { mathPositions } from "./math.js";

// The result of a call stays locked. The insertion point after the closing
// parenthesis belongs to the surrounding markup, not to the generated text.
export function typstEdges(doc, runs, project) {
  const edges = new Map();
  const file = project.active ?? project.main;
  if (file !== project.main || !/\.typ$/i.test(file)) return edges;
  const source = project.texts[file];
  const position = mathPositions(project);
  const seen = new Map();
  for (const p of doc.querySelectorAll("body > p")) {
    let node = p.lastChild;
    while (node?.nodeName === "SPAN") node = node.lastChild;
    const last = runs.get(node)?.at(-1);
    let start, end;
    if (!p.textContent && !p.children.length) {
      // A standalone call returning empty text leaves a stamped, empty p.
      const span = position(p);
      if (!span) continue;
      start = span.from - 1;
      end = span.to;
    } else if (last?.file === file && last.end === node.length) {
      // Typst's transformed text span excludes the leading hash. An inline
      // call returning nothing has only the preceding literal as its anchor.
      if (last.origin === "transformed") {
        start = last.from - 1;
        end = last.to;
      } else if (last.editable) start = last.to;
      else continue;
    } else continue;
    if (source[start] !== "#" || !/^#[\p{ID_Start}_][\p{ID_Continue}-]*\(/u.test(source.slice(start))) continue;
    const token = typstTokenAt(source, start, source.length);
    if (token?.kind !== "opaque" || source[token.to - 1] !== ")" ||
        (end != null && end !== token.to) || !/^[ \t]*(?:[\r\n]|$)/.test(source.slice(token.to))) continue;
    if (seen.has(start)) edges.delete(seen.get(start));
    else {
      seen.set(start, p);
      edges.set(p, token.to);
    }
  }
  return edges;
}
