import { parseDocument } from "../prosemirror-v2/parse.js";

const figureSelector = ".ltx_figure";
const captionSelector = "figcaption,.ltx_caption";
const imageSelector = "img.ltx_graphics";

// The compiler proves the rendered caption's origin. The native parser
// proves that the source caption and a single image belong to one float.
export function latexFigures(project, runs) {
  const file = project.active ?? project.main;
  const source = project.texts[file];
  if (!/\.tex$/i.test(project.main) || typeof source !== "string") return () => false;

  const captions = new Map();
  for (const [node, entries] of runs) {
    const caption = node.parentElement?.closest(captionSelector);
    const figure = caption?.closest(figureSelector);
    if (!figure || node.parentElement.closest(figureSelector) !== figure) continue;
    for (const run of entries) {
      if (!run.editable || run.file !== file) continue;
      if (!captions.has(caption)) captions.set(caption, []);
      captions.get(caption).push(run);
    }
  }
  if (!captions.size) return () => false;

  const figures = [];
  function collect(blocks) {
    for (const block of blocks) {
      if (block.role === "figure" && block.image) figures.push(block);
      else if (block.children) collect(block.children);
    }
  }
  collect(parseDocument(source, "latex").blocks);

  const claims = new Map(), duplicates = new Set();
  for (const [caption, entries] of captions) {
    const owners = new Set(entries.map(run => figures.find(block => {
      const field = block.children[0];
      return field.from <= run.from && run.from < run.to && run.to <= field.to;
    })));
    const [owner] = owners;
    if (owners.size !== 1 || !owner) continue;
    if (claims.has(owner)) duplicates.add(owner);
    else claims.set(owner, caption.closest(figureSelector));
  }

  const targets = new Map();
  for (const [owner, figure] of claims) {
    const images = [...figure.querySelectorAll(imageSelector)]
      .filter(image => image.closest(figureSelector) === figure);
    if (duplicates.has(owner) || images.length !== 1) continue;
    const [image] = images;
    // Conflicting captions can point to distinct native figures from the
    // same rendering. Once a target is ambiguous it stays ambiguous.
    targets.set(image, targets.has(image) ? false : { file, from: owner.from, to: owner.to });
  }
  return element => targets.get(element) || false;
}
