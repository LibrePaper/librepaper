/** Original wrapper identity/order, shared by JSON serialization and PM mapping. */
export function textWrappers(node, format) {
  return (node.marks || []).map((mark, index) => {
    const type = mark.type.name ?? mark.type;
    return {
      type,
      open: mark.attrs?.sourceOpen || (format === "latex" ? type === "strong" ? "\\textbf{" : "\\emph{" : type === "strong" ? "*" : "_"),
      close: mark.attrs?.sourceClose || (format === "latex" ? "}" : type === "strong" ? "*" : "_"),
      id: mark.attrs?.sourceId ?? null,
      order: mark.attrs?.sourceOrder ?? index,
    };
  }).sort((a, b) => a.order - b.order);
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
