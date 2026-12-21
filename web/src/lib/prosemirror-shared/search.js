import { Decoration, DecorationSet } from "prosemirror-view";
import { foldedSearchText, graphemeSelection } from "./caret-boundary.js";

/**
 * Every match in the visible text of one textblock, in document order. Block
 * objects are skipped, and a match inside an inline object covers that object once.
 * @param {import("prosemirror-model").Node} doc
 * @param {string} query
 */
function searchMatches(doc, query) {
  const needle = query.toLocaleLowerCase();
  /** @type {{from: number, to: number}[]} */
  const matches = [];
  if (!needle) return matches;
  doc.descendants((block, blockPos) => {
    if (!block.isTextblock) return true;
    const starts = [], ends = [];
    let text = "";
    block.forEach((child, offset) => {
      const pos = blockPos + 1 + offset, visible = child.isText ? child.text ?? "" : child.attrs.text ?? "";
      for (let at = 0; at < visible.length; at++) {
        starts.push(child.isText ? pos + at : pos);
        ends.push(child.isText ? pos + at + 1 : pos + child.nodeSize);
        text += visible[at];
      }
    });
    const folded = foldedSearchText(text.replace(/[\r\n]/g, " "));
    for (let at = folded.value.indexOf(needle); at >= 0; at = folded.value.indexOf(needle, at + needle.length)) {
      const last = at + needle.length;
      const from = starts[folded.starts ? folded.starts[at] : at], to = ends[(folded.ends ? folded.ends[last - 1] : last) - 1];
      if (!matches.length || from >= matches[matches.length - 1].to) matches.push({ from, to });
    }
    return false;
  });
  return matches;
}

/** @param {import("prosemirror-view").EditorView} view */
export function createSearch(view) {
  /** @type {{doc: import("prosemirror-model").Node, set: DecorationSet} | null} */
  let shown = null;
  // The browser hides the editor's selection while the search field has focus.
  view.setProps({ decorations: state => shown?.doc === state.doc ? shown.set : null });
  /** Select the next match. An empty query only removes the highlight. */
  return (query, direction = 1, restart = false) => {
    const { doc, selection, tr } = view.state, needle = String(query ?? "");
    const matches = searchMatches(doc, needle), total = matches.length;
    if (!total) {
      if (shown) { shown = null; view.updateState(view.state); }
      return needle ? { current: 0, total } : null;
    }
    const before = restart ? 0 : matches.filter(match => match.from < (direction < 0 ? selection.from : selection.to)).length;
    const index = (direction < 0 ? before - 1 + total : before) % total;
    const found = graphemeSelection(doc, matches[index].from, matches[index].to);
    shown = { doc, set: DecorationSet.create(doc, [Decoration.inline(found.from, found.to, { class: "pmv2-search-match" })]) };
    view.dispatch(tr.setSelection(found));
    // ProseMirror itself scrolls only while the editor has focus.
    view.dom.querySelector(".pmv2-search-match")?.scrollIntoView({ block: "nearest" });
    return { current: index + 1, total };
  };
}
