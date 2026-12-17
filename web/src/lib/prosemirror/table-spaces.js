/**
 * The parser trims cell padding. Re-expose only spaces present in the
 * committed view, so typing the next letter still maps to the same cell.
 */
export function exposeCommittedTableSpaces(node, live) {
  if (!live || node.type !== live.type.name) return;
  if (node.type === "table_cell") {
    const paragraph = node.content?.[0];
    if (!paragraph || !live.firstChild) return;
    const parsed = (paragraph.content || []).map(child => child.text || "").join("");
    const visible = live.firstChild.textContent;
    if (visible === parsed || !visible.trim()) return;
    const left = /^[ \t]*/.exec(visible)[0], right = /[ \t]*$/.exec(visible)[0];
    if (left + parsed + right !== visible) return;
    const { leading, trailing } = paragraph.attrs;
    if (!leading.endsWith(left) || !trailing.startsWith(right)) return;
    paragraph.attrs.leading = leading.slice(0, leading.length - left.length);
    paragraph.attrs.trailing = trailing.slice(right.length);
    if (left) paragraph.content.unshift({ type: "text", text: left });
    if (right) paragraph.content.push({ type: "text", text: right });
    return;
  }
  if (!["doc", "container", "table", "table_row"].includes(node.type) || node.content?.length !== live.childCount) return;
  node.content?.forEach((child, i) => exposeCommittedTableSpaces(child, live.child(i)));
}
