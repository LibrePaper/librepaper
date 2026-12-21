import { mathPositions } from "./math.js";
import { typstCallRange } from "./typst-edges.js";
import { groupEnd } from "../prosemirror-v2/typst.js";
import { TooDeep } from "../prosemirror-v2/typsttable.js";

export function typstImageTargets(doc, project) {
  const targets = new Map();
  const file = project.main;
  if ((project.active ?? file) !== file || !/\.typ$/i.test(file)) return targets;
  const source = project.texts[file];
  if (typeof source !== "string") return targets;
  const position = mathPositions(project);
  const images = [...doc.querySelectorAll("img[data-sourcepos]")];
  const spans = new Map([...doc.querySelectorAll("figure[data-sourcepos],img[data-sourcepos]")]
    .map(element => [element, position(element)]));
  for (const image of images) {
    const span = spans.get(image);
    if (!span || typeof span !== "object" || span.duplicate || !source.startsWith("image(", span.from)) continue;
    const figure = image.closest("figure");
    const owner = figure ? spans.get(figure) : span;
    if (!owner || typeof owner !== "object" || owner.duplicate || owner.from > span.from || owner.to < span.to) continue;
    if (figure) {
      // A direct image argument and two independent compiler spans identify
      // the source owner, even if the caption remains separately editable.
      const prefix = source.slice(owner.from, span.from);
      if (!/^figure\(\s*$/.test(prefix) || !/^\s*[,)]/.test(source.slice(span.to, owner.to)) ||
          figure.querySelectorAll("img").length !== 1) continue;
    }
    try {
      if (groupEnd(source, span.from + "image".length, span.to, new Map()) !== span.to) continue;
      const range = typstCallRange({ file, from: owner.from, to: owner.to }, project);
      if (range.from !== owner.from - 1) continue;
      targets.set(image, range);
      if (figure) targets.set(figure, range);
    } catch (error) {
      if (!(error instanceof TooDeep)) throw error;
    }
  }
  return targets;
}
