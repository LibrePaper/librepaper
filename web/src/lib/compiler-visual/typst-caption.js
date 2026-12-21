import { mathPositions } from "./math.js";
import { typstCallRange } from "./typst-edges.js";
import { TooDeep } from "../prosemirror-v2/typsttable.js";

export function typstCaptionTargets(doc, project, editable, images) {
  const targets = new Map();
  const file = project.main;
  const source = project.texts[file];
  if ((project.active ?? file) !== file || !/\.typ$/i.test(file) || typeof source !== "string") return targets;
  const position = mathPositions(project);
  // Collect all figure claims before accepting any. Repeated output can
  // carry the same call span even if just one occurrence has a table.
  const figures = [...doc.querySelectorAll("figure[data-sourcepos]")]
    .map(figure => [figure, position(figure)]);
  for (const [figure, span] of figures) {
    if (!span || span.duplicate || images.has(figure) ||
        !source.startsWith("#figure(", span.from - 1)) continue;
    const captions = [...figure.children].filter(child => child.localName === "figcaption");
    const [caption] = captions;
    if (captions.length !== 1 || !caption.textContent.trim() || editable.has(caption) ||
        ![...figure.children].some(child => child.localName === "table")) continue;
    try {
      const range = typstCallRange(span, project, true);
      if (range?.from !== span.from - 1) continue;
      const { from, to } = range;
      targets.set(caption, { file, from, to, raw: source.slice(from, to), sourceObject: "typst-figure" });
    } catch (error) {
      if (!(error instanceof TooDeep)) throw error;
    }
  }
  return targets;
}
