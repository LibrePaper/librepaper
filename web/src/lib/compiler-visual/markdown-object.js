import { bracketEnd, markdownCitationEnd, markdownInlineAt } from "../prosemirror-v2/markdown-native.js";

export function linkEnvelope(source, from, to) {
  if (source[from] !== "[" || source[from - 1] === "!") return null;
  const labelEnd = bracketEnd(source, from, to);
  if (!labelEnd || labelEnd <= from + 2) return null;
  // Comrak positions shortcut and collapsed references at the authored use.
  // The definition is a different source range with no emitted element.
  if (labelEnd !== to && (!["(", "["].includes(source[labelEnd]) ||
      markdownInlineAt(source, from, to)?.to !== to)) return null;
  return { from: from + 1, to: labelEnd - 1 };
}

export function citationEnvelope(source, from, to, keys) {
  if (!keys.length || from >= to || /[\r\n]/.test(source.slice(from, to))) return null;
  let start = from;
  while (start < to && /[ \t]/.test(source[start])) start++;
  let end = to;
  while (end > start && /[ \t]/.test(source[end - 1])) end--;
  const grouped = source[start] === "[" && source[end - 1] === "]";
  const first = grouped ? start + 1 : start, last = grouped ? end - 1 : end;
  const items = source.slice(first, last).split(";");
  if (items.length !== keys.length || (!grouped && items.length !== 1)) return null;
  let at = first;
  for (const [index, item] of items.entries()) {
    const padded = item.trimStart();
    const keyStart = at + item.length - padded.length + Number(padded.startsWith("-@"));
    const keyEnd = markdownCitationEnd(source, keyStart, at + item.length);
    if (keyEnd == null || source.slice(keyStart + 1, keyEnd) !== keys[index] ||
        !/^[ \t]*$/.test(source.slice(keyEnd, at + item.length))) return null;
    at += item.length + 1;
  }
  return { from: start, to: end };
}

export function markdownObjects(doc, runs, project, position) {
  const targets = new Map();
  const file = project.active || project.main;
  const source = project.texts[file];
  if (file !== project.main || !/\.(md|markdown)$/i.test(file) || typeof source !== "string") return targets;

  function exact(node, run) {
    return node?.nodeType === 3 && run?.editable && run.file === file &&
      source.slice(run.from, run.to) === node.data.slice(run.start, run.end);
  }
  const claims = new Map();
  function add(element, kind, from, to) {
    const key = `${from}:${to}`;
    const jump = { file, from, to, sourceObject: `md-${kind}`, raw: source.slice(from, to) };
    const previous = claims.get(key);
    if (previous) jump.duplicate = previous.duplicate = true;
    claims.set(key, jump);
    targets.set(element, jump);
  }
  for (const link of doc.querySelectorAll("a[data-sourcepos][href]")) {
    const stamp = position(link);
    if (!stamp) continue;
    const { from, to } = stamp;
    const label = linkEnvelope(source, from, to);
    if (!label) continue;
    const walker = doc.createTreeWalker(link, 4);
    let node, verified = false;
    while ((node = walker.nextNode())) {
      if ((runs.get(node) ?? []).some(run => exact(node, run) && run.from >= label.from && run.to <= label.to)) {
        verified = true;
        break;
      }
    }
    if (verified) add(link, "link", from, to);
  }
  for (const citation of doc.querySelectorAll("span.citation[data-cites]")) {
    // Citeproc creates this span after Comrak and gives it no location.
    // Both sides must be exact, adjacent text in this same DOM parent.
    const left = citation.previousSibling, right = citation.nextSibling;
    const before = runs.get(left)?.at(-1), after = runs.get(right)?.[0];
    if (!exact(left, before) || before.end !== left.length || !exact(right, after) || after.start !== 0) continue;
    const keys = citation.getAttribute("data-cites").trim().split(/\s+/).filter(Boolean);
    const range = citationEnvelope(source, before.to, after.from, keys);
    if (range) add(citation, "citation", range.from, range.to);
  }
  return targets;
}
