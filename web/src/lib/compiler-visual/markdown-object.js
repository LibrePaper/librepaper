import { parseDocument } from "../prosemirror-v2/parse.js";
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

// Resolve only the source gap bracketed by independently verified adjacent
// DOM text. Generated content or a discontinuity gives no editable envelope.
export function adjacentLiterals(element, file, source, runs, allowPadding = false) {
  const left = element.previousSibling, right = element.nextSibling;
  const before = runs.get(left)?.at(-1), after = runs.get(right)?.[0];
  function exact(node, run) {
    return node?.nodeType === 3 && run?.editable && run.file === file &&
      source.slice(run.from, run.to) === node.data.slice(run.start, run.end);
  }
  if (!exact(left, before) || !exact(right, after) || before.to >= after.from) return null;
  const suffix = left.data.slice(before.end), prefix = right.data.slice(0, after.start);
  if ((suffix || prefix) && (!allowPadding || !/^[ \t]*$/.test(suffix + prefix) ||
      source.slice(before.to, before.to + suffix.length) !== suffix ||
      source.slice(after.from - prefix.length, after.from) !== prefix)) return null;
  const from = before.to + suffix.length, to = after.from - prefix.length;
  return from < to ? { from, to } : null;
}

export function markdownObjects(doc, runs, project, position) {
  const targets = new Map();
  const file = project.active || project.main;
  const source = project.texts[file];
  const quarto = /\.qmd$/i.test(file);
  if ((!quarto && file !== project.main) || !/\.(md|markdown|qmd)$/i.test(file) || typeof source !== "string") return targets;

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
  let fields;
  function quartoLink(link) {
    if (link.matches(".anchorjs-link,[role=doc-noteref]") ||
        link.closest(".citation,.references,.cell-output,.lp-cell-output,.lp-inline-output")) return null;
    const walker = doc.createTreeWalker(link, 4);
    let from = Infinity, to = -1;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const entries = runs.get(node);
      if (entries?.length !== 1 || !exact(node, entries[0]) ||
          entries[0].start !== 0 || entries[0].end !== node.length || entries[0].from < to) return null;
      from = Math.min(from, entries[0].from);
      to = entries[0].to;
    }
    if (to <= from) return null;
    fields ??= parseDocument(source, "quarto").fields;
    const field = fields.find(f => f.from <= from && f.to > from);
    return field?.extents?.find(e => "link" in e && e.link && e.bodyFrom <= from && e.bodyTo >= to);
  }
  for (const link of doc.querySelectorAll(quarto ? "a[href]" : "a[data-sourcepos][href]")) {
    if (quarto && link.matches(".quarto-xref")) {
      // Q2 generates the label. Only expose the authored token when both
      // neighbouring literals and the link destination agree on its extent.
      const gap = adjacentLiterals(link, file, source, runs, true);
      const href = link.getAttribute("href");
      if (gap && /^#[^\s#]+$/.test(href) && source.slice(gap.from, gap.to) === "@" + href.slice(1))
        add(link, "xref", gap.from, gap.to);
      continue;
    }
    const stamp = quarto ? quartoLink(link) : position(link);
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
    const gap = adjacentLiterals(citation, file, source, runs, quarto);
    if (!gap) continue;
    const keys = citation.getAttribute("data-cites").trim().split(/\s+/).filter(Boolean);
    const range = citationEnvelope(source, gap.from, gap.to, keys);
    if (range) add(citation, "citation", range.from, range.to);
  }
  return targets;
}
