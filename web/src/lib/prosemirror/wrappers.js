const markType = mark => mark.type.name ?? mark.type;
const orderedMarks = marks => marks.map((mark, index) => ({ mark, order: mark.attrs?.sourceOrder ?? index }))
  .sort((a, b) => a.order - b.order);
function wrapperToken(mark, format, closing, planner = false) {
  const written = closing ? mark.attrs?.sourceClose : mark.attrs?.sourceOpen;
  if (written) return written;
  const strong = markType(mark) === "strong";
  if (format === "latex") return closing ? "}" : strong ? "\\textbf{" : "\\emph{";
  return planner && format !== "typst" ? strong ? "**" : "*" : strong ? "*" : "_";
}

/** Original wrapper identity/order, shared by JSON serialization and PM mapping. */
export function textWrappers(node, format) {
  return orderedMarks(node.marks || []).map(({ mark, order }) => ({
    type: markType(mark), open: wrapperToken(mark, format, false), close: wrapperToken(mark, format, true),
    id: mark.attrs?.sourceId ?? null, order,
  }));
}
export const sameTextWrapper = (a, b) => a.id != null || b.id != null
  ? a.id != null && a.id === b.id
  : a.type === b.type && a.open === b.open && a.close === b.close;

// Adapters can override the empty behavior of a particular wrapper.
const formatting = new Set(["strong", "em", "em_nested", "link", "kbd", "code", "underline", "strike", "smallcaps",
    "overline", "highlight", "subscript", "superscript", "roman", "normal", "sans", "slanted", "upright", "medium", "latex_declaration_group"]);
export const formattingKind = mark => formatting.has(mark.type.name);
export const formattingMark = mark => formattingKind(mark) || mark.attrs.emptyPolicy === "remove";
export const removesEmptyWrapper = mark => formattingMark(mark) && mark.attrs.emptyPolicy !== "keep";

// Keep the planner's Markdown defaults distinct from the parser's defaults.
export const markOpen = (mark, format) => wrapperToken(mark, format, false, true);
export const markClose = (mark, format) => wrapperToken(mark, format, true, true);
export const nativeOrder = marks => orderedMarks(marks).map(({ mark }) => mark);
export function wrapUncoveredText(insert, marks, covered, format) {
  const uncovered = nativeOrder(marks).filter(mark => !covered.some(existing => markType(existing) === markType(mark)));
  return uncovered.length
    ? uncovered.map(mark => markOpen(mark, format)).join("") + insert + [...uncovered].reverse().map(mark => markClose(mark, format)).join("")
    : insert;
}
