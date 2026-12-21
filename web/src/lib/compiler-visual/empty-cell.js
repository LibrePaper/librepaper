import { parse } from "parse5";
import { parseDocument } from "../prosemirror-v2/parse.js";
import { formatFor } from "./encode.js";

// A blank cell has no text provenance. Resolve it only on first input,
// using the source ranges of its siblings to identify one native row.
function nativeRows(source, format) {
  const rows = [];
  function visit(node) {
    if (format === "html" && node.tagName === "tr") {
      const cells = node.childNodes.filter(n => n.tagName === "td" || n.tagName === "th");
      rows.push(cells.map(cell => {
        const loc = cell.sourceCodeLocation;
        return loc?.endTag && { from: loc.startTag.endOffset, to: loc.endTag.startOffset };
      }));
    } else if (node.kind === "table") {
      for (const row of node.children) rows.push(row.children);
      return;
    }
    for (const child of node.children ?? node.childNodes ?? []) visit(child);
  }
  if (format === "html") visit(parse(source, { sourceCodeLocationInfo: true }));
  else visit({ children: parseDocument(source, format).blocks });
  return rows;
}

export function blankCellOffset(source, format, anchors, index) {
  if (!anchors.some(Boolean) || anchors[index]) return null;
  const matches = nativeRows(source, format).filter(row =>
    row.length === anchors.length && row.every((cell, i) => {
      if (!cell || cell.colspan > 1 || cell.rowspan > 1) return false;
      const anchor = anchors[i];
      if (anchor) return cell.from <= anchor.from && anchor.to <= cell.to;
      const raw = source.slice(cell.from, cell.to);
      return format === "typst" ? raw === "[]" : !raw.trim();
    }));
  if (matches.length !== 1) return null;
  const { from, to } = matches[0][index];
  if (format === "typst") return from + 1;
  if (format === "markdown" || format === "quarto") return from + Number(to - from > 1);
  // The tabular parser skips whitespace up to the ampersand. Keep the
  // separator padding on the right of the new value.
  if (format === "latex" && source[from] === "&" && source[from - 1] === " ") return from - 1;
  return from;
}

export function emptyCellRun(project, $pos, intervals) {
  if ($pos.depth < 3 || $pos.parent.content.size || $pos.node(-2).type.name !== "row") return null;
  const file = project.active || project.main;
  const anchors = [];
  let valid = true;
  $pos.node(-2).forEach((cell, offset) => {
    const start = $pos.start(-2) + offset;
    const anchor = intervals.find(r => r.file === file && r.lo > start &&
      r.hi < start + cell.nodeSize && r.lo < r.hi);
    if (cell.attrs.colspan !== 1 || cell.attrs.rowspan !== 1 || cell.childCount !== 1 ||
        !anchor && cell.firstChild.content.size) valid = false;
    anchors.push(anchor);
  });
  if (!valid) return null;
  const at = blankCellOffset(project.texts[file], formatFor(project, file), anchors, $pos.index(-2));
  if (at == null) return null;
  const run = { file, from: at, to: at, lo: $pos.pos, hi: $pos.pos, origin: "literal",
    marks: [$pos.doc.type.schema.mark("run", { id: 0 })] };
  intervals.push(run);
  intervals.sort((a, b) => a.lo - b.lo);
  return run;
}
