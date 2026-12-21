import { orgSyntax } from "../org-language/syntax.js";

function description(source, from, to) {
  // A collapsed caret at the end of a description resolves to the closing
  // bracket. Resolve from the preceding character so continued typing stays
  // owned by the link label.
  const probe = from === to && from > 0 ? from - 1 : from;
  let node = orgSyntax()?.parse(source).resolveInner(probe, 1);
  while (node && node.name !== "LinkDescription") node = node.parent;
  if (!node || node.to < to || node.parent?.name !== "Link") return null;
  return node;
}

// The semantic planner treats links as one opaque object. Permit local
// edits to plain labels only if the same label still owns the entire body.
export function orgLabelEdit(source, from, to, text) {
  const before = description(source, from, to);
  if (!before || before.firstChild) return null;
  const next = source.slice(0, from) + text + source.slice(to);
  const end = before.to + text.length - (to - from);
  const after = description(next, before.from, end);
  return after && !after.firstChild && after.from === before.from && after.to === end &&
    after.parent.from === before.parent.from && after.parent.to === before.parent.to + end - before.to ? text : null;
}

export function orgLinkRange(link, source, file, runs) {
  const walker = link.ownerDocument.createTreeWalker(link, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const run of runs.get(node) ?? []) {
      if (!run.editable || run.file !== file) continue;
      const body = description(source, run.from, run.to);
      if (body) return { from: body.parent.from, to: body.parent.to, bodyFrom: body.from, bodyTo: body.to };
    }
  }
  return null;
}

// A pre has no editable text runs. Only expose the overlay for one complete
// source block bounded by the literal edges of its neighboring paragraphs.
export function orgSourceBlock(block, file, source, runs) {
  function edge(element, last) {
    if (!element?.matches("p")) return null;
    const node = last ? element.lastChild : element.firstChild;
    const run = runs.get(node)?.at(last ? -1 : 0);
    if (!run?.editable || run.file !== file ||
        (last ? run.end !== node.length : run.start !== 0)) return null;
    return last ? run.to : run.from;
  }
  const lo = edge(block.previousElementSibling, true);
  const hi = edge(block.nextElementSibling, false);
  if (lo == null || hi == null || lo >= hi) return null;
  const gap = source.slice(lo, hi);
  const from = lo + gap.length - gap.trimStart().length;
  const to = lo + gap.trimEnd().length;
  let node = orgSyntax()?.parse(source).resolveInner(from, 1);
  while (node && node.name !== "Block") node = node.parent;
  const body = node?.getChild("VerbatimBody");
  const name = node?.getChild("BlockBegin")?.getChild("BlockName");
  if (!body || !name || !node.getChild("BlockEnd") ||
      source.slice(name.from, name.to).toLowerCase() !== "src" ||
      node.from < lo || node.to > hi || source.slice(node.from, node.to).trim() !== gap.trim()) return null;
  const normalize = value => value.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalize(source.slice(body.from, body.to)) === normalize(block.textContent) ? { from, to } : null;
}
