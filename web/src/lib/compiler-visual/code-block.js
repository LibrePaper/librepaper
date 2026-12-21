import { parseQuarto } from "../engines/quarto.js";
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

function quartoSibling(element, last) {
  for (let parent = element; parent && parent !== element.ownerDocument.body; parent = parent.parentElement) {
    const next = last ? parent.previousElementSibling : parent.nextElementSibling;
    if (next) return next;
  }
  return null;
}

function quartoEdgeElement(element, last) {
  if (element?.matches("p,h1,h2,h3,h4,h5,h6")) return element;
  if (!element?.matches("section")) return null;
  const children = [...element.children].filter(child => child.matches("p,h1,h2,h3,h4,h5,h6"));
  return last ? children.at(-1) ?? null : children[0] ?? null;
}

function quartoEdge(element, last, file, runs) {
  element = quartoEdgeElement(element, last);
  if (!element) return null;
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  let node = walker.nextNode();
  if (last && node) while (walker.nextNode()) node = walker.currentNode;
  const run = runs.get(node)?.at(last ? -1 : 0);
  if (!run?.editable || run.origin !== "literal" || run.file !== file ||
      (last ? run.end !== node.length : run.start !== 0)) return null;
  return last ? run.to : run.from;
}

function quartoFence(block, file, source, runs) {
  if (block.closest(".cell-output,.cell-outputs,.lp-cell-output,.lp-inline-output")) return null;
  const outer = block.closest(".cell") ?? block.closest(".code-copy-outer-scaffold") ??
    block.closest("div.sourceCode") ?? block;
  if (outer !== block && outer.querySelectorAll("pre").length !== 1) return null;

  // Only a single fence filling the gap between two verified siblings
  // can authorize a source overlay without block-level compiler locations.
  const lo = quartoEdge(quartoSibling(outer, true), true, file, runs);
  const hi = quartoEdge(quartoSibling(outer, false), false, file, runs);
  if (lo == null || hi == null || lo >= hi) return null;
  const gap = source.slice(lo, hi);
  const match = /^([ \t]*(?:\r?\n[ \t]*){2,})((`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?\r?\n\3)[ \t]*(?:\r?\n[ \t]*){2,}(?: {0,3}#{1,6}[ \t]+)?$/.exec(gap);
  if (!match) return null;
  const raw = match[2];
  if (!verifiedQuartoCode(block, raw, file)) return null;
  const from = lo + match[1].length;
  return { from, to: from + raw.length };
}

export function verifiedQuartoCode(block, raw, file) {
  const output = block.textContent;
  if (!fenced(raw, false, output)) {
    const [cell, extra] = parseQuarto(raw, { path: file }).cells;
    if (!cell || extra || cell.sourceStart !== 0 || cell.sourceEnd !== raw.length ||
        (output !== cell.code && output !== cell.code + "\n")) return false;
  }
  return true;
}

// Associate adjacent executable scaffolds with a contiguous parsed cell group.
// Both boundaries must be verified prose edges (or actual file boundaries).
function quartoExecutableGroups(blocks, file, source, runs) {
  const candidates = blocks.filter(block => block.closest(".code-copy-outer-scaffold") === block.parentElement &&
    !block.closest(".cell-output,.cell-outputs,.lp-cell-output,.lp-inline-output"));
  const groups = [];
  for (let i = 0; i < candidates.length;) {
    let end = i + 1;
    while (end < candidates.length && candidates[end - 1].parentElement.nextElementSibling === candidates[end].parentElement) end++;
    groups.push(candidates.slice(i, end));
    i = end;
  }
  const result = new Map();
  for (const group of groups) {
    const left = quartoSibling(group[0].parentElement, true);
    const right = quartoSibling(group.at(-1).parentElement, false);
    const lo = left ? quartoEdge(left, true, file, runs) : 0;
    const hi = right ? quartoEdge(right, false, file, runs) : source.length;
    if (lo == null || hi == null || lo > hi) continue;
    const parsed = parseQuarto(source.slice(lo, hi), { path: file }).cells;
    if (parsed.length !== group.length) continue;
    if (!/^[ \t\r\n]*(?:#{1,6}[ \t]+)?$/.test(source.slice(lo + parsed.at(-1).sourceEnd, hi))) continue;
    let valid = true;
    for (let i = 0; i < group.length; i++) {
      const cell = parsed[i];
      const raw = source.slice(lo + cell.sourceStart, lo + cell.sourceEnd).replace(/\r?\n$/, "");
      if (!verifiedQuartoCode(group[i], raw, file) ||
          (i && !/^[ \t\r\n]*$/.test(source.slice(lo + parsed[i - 1].sourceEnd, lo + cell.sourceStart)))) valid = false;
      if (i === 0 && !/^[ \t\r\n]*$/.test(source.slice(lo, lo + cell.sourceStart))) valid = false;
      result.set(group[i], { from: lo + cell.sourceStart, to: lo + cell.sourceStart + raw.length });
    }
    if (!valid) for (const block of group) result.delete(block);
  }
  return result;
}

export function codeBlockTargets(doc, project, runs, locateHtml = htmlElements(project.texts[project.active || project.main])) {
  const targets = new Map();
  const file = project.active || project.main;
  const source = project.texts[file];
  const quarto = /\.qmd$/i.test(file);
  if ((!quarto && file !== project.main) || typeof source !== "string") return targets;
  const html = /\.html?$/i.test(file);
  const typst = /\.typ$/i.test(file);
  const markdown = /\.(?:md|markdown)$/i.test(file);
  const latex = /\.tex$/i.test(file);
  const org = /\.org$/i.test(file);
  if (!org && !html && !typst && !markdown && !latex && !quarto) return targets;

  const blocks = [...doc.querySelectorAll("pre")];
  if (!blocks.length) return targets;
  const stamp = mathPositions(project);
  const pending = new Map();
  for (const block of blocks) {
    if (html || latex || org || quarto) {
      const location = org ? orgSourceBlock(block, file, source, runs)
        : html ? htmlBlock(block, locateHtml)
          : quarto ? quartoFence(block, file, source, runs) : latexVerbatim(block, file, source, runs);
      if (location) pending.set(block, location);
      continue;
    }
    const child = block.firstElementChild;
    const location = stamp(block.hasAttribute("data-sourcepos") ? block :
      child?.localName === "code" && child === block.lastElementChild ? child : block);
    if (!location) continue;
    if (fenced(source.slice(location.from, location.to), typst, block.textContent)) pending.set(block, location);
  }
  if (quarto) {
    for (const [block, location] of quartoExecutableGroups(blocks, file, source, runs)) {
      if (!pending.has(block)) pending.set(block, location);
    }
  }
  for (const [block, location] of pending) {
    if ("duplicate" in location && location.duplicate) continue;
    const { from, to } = location;
    targets.set(block, { file, from, to, raw: source.slice(from, to), sourceObject: "code-block" });
  }
  return targets;
}
