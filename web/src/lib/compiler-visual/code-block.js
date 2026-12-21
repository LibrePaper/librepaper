import { orgSourceBlock } from "./org-objects.js";
import { mathPositions } from "./math.js";

import { htmlElements } from "./html-elements.js";

function htmlBlock(block, locate) {
  const node = locate(block);
  const loc = node?.sourceCodeLocation;
  if (!loc?.startTag || !loc.endTag || node.attrs.length !== block.attributes.length ||
      !node.attrs.every(attr => block.getAttribute(attr.name) === attr.value)) return null;
  return { from: loc.startTag.startOffset, to: loc.endTag.endOffset };
}

function fenced(raw, typst, output) {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const open = /^(\x60{3,}|~{3,})(.*)$/.exec(lines[0]);
  if (!open || (typst && open[1][0] !== "\x60") || lines.length < 2) return false;
  const close = /^(\x60+|~+)[ \t]*$/.exec(lines.at(-1));
  if (!close || close[1][0] !== open[1][0] ||
      (typst ? close[1].length !== open[1].length : close[1].length < open[1].length)) return false;
  const body = lines.slice(1, -1).join("\n");
  return output === body || output === body + "\n";
}

// Oxide emits no location on a verbatim node. Restrict the fallback to one
// plain verbatim environment between two independently verified paragraphs.
function latexVerbatim(block, file, source, runs) {
  if (!block.classList.contains("ltx_verbatim")) return null;
  const wrapper = block.parentElement;
  if (!wrapper?.matches(".ltx_para") || wrapper.childElementCount !== 1 ||
      wrapper.textContent.trim() !== block.textContent.trim()) return null;

  function edge(element, last) {
    if (!element?.matches(".ltx_para") || element.childElementCount !== 1) return null;
    const paragraph = element.firstElementChild;
    if (!paragraph.matches("p.ltx_p")) return null;
    const node = last ? paragraph.lastChild : paragraph.firstChild;
    const run = runs.get(node)?.at(last ? -1 : 0);
    if (node?.nodeType !== 3 || !run?.editable || run.origin !== "literal" || run.file !== file ||
        (last ? run.end !== node.textContent.length : run.start !== 0)) return null;
    return last ? run.to : run.from;
  }

  const lo = edge(wrapper.previousElementSibling, true);
  const hi = edge(wrapper.nextElementSibling, false);
  if (lo == null || hi == null || lo >= hi) return null;
  const gap = source.slice(lo, hi);
  const match = /^([ \t]*(?:\r?\n[ \t]*){2,})(\\begin\{verbatim\}[ \t]*\r?\n((?:[^\r\n]*\r?\n)*?)\\end\{verbatim\})[ \t]*(?:\r?\n[ \t]*){2,}$/.exec(gap);
  if (!match || match[3].replace(/\r\n/g, "\n") !== block.textContent) return null;
  const from = lo + match[1].length;
  return { from, to: from + match[2].length };
}

export function codeBlockTargets(doc, project, runs, locateHtml = htmlElements(project.texts[project.active || project.main])) {
  const targets = new Map();
  const file = project.active || project.main;
  const source = project.texts[file];
  if (file !== project.main || typeof source !== "string") return targets;
  const html = /\.html?$/i.test(file);
  const typst = /\.typ$/i.test(file);
  const markdown = /\.(?:md|markdown)$/i.test(file);
  const latex = /\.tex$/i.test(file);
  const org = /\.org$/i.test(file);
  if (!org && !html && !typst && !markdown && !latex) return targets;

  const blocks = [...doc.querySelectorAll("pre")];
  if (!blocks.length) return targets;
  const stamp = mathPositions(project);
  const pending = new Map();
  for (const block of blocks) {
    if (html || latex || org) {
      const location = org ? orgSourceBlock(block, file, source, runs)
        : html ? htmlBlock(block, locateHtml) : latexVerbatim(block, file, source, runs);
      if (location) pending.set(block, location);
      continue;
    }
    const child = block.firstElementChild;
    const location = stamp(block.hasAttribute("data-sourcepos") ? block :
      child?.localName === "code" && child === block.lastElementChild ? child : block);
    if (!location) continue;
    if (fenced(source.slice(location.from, location.to), typst, block.textContent)) pending.set(block, location);
  }
  for (const [block, location] of pending) {
    if ("duplicate" in location && location.duplicate) continue;
    const { from, to } = location;
    targets.set(block, { file, from, to, raw: source.slice(from, to), sourceObject: "code-block" });
  }
  return targets;
}
