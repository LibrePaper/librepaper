import { pairCommittedChildren, refreshOriginal } from "../prosemirror-shared/native.js";

const isUrl = node => (node.type.name ?? node.type) === "raw_inline" && /^https?:\/\//i.test(node.attrs.value);
const blanks = node => /^[ \t]*/.exec(node?.text ?? "")[0].length;

/** Source without escapes, as text where the live block shows text and as URL atoms where it shows those. */
function shownAs(child, live, at) {
  const shown = [], marks = child.marks?.length ? { marks: child.marks } : {};
  for (let rest = child.text ?? child.attrs.value; rest;) {
    if (at >= live.content.size) return null;
    const { node, offset } = live.childAfter(at);
    const text = node.isText ? node.text.slice(at - offset, at - offset + rest.length) : isUrl(node) ? node.attrs.value : "";
    if (!text || !rest.startsWith(text)) return null;
    shown.push(node.isText ? { type: "text", text, ...marks } : { type: "raw_inline", attrs: { value: text, format: "typst" }, ...marks });
    at += node.isText ? text.length : 1;
    rest = rest.slice(text.length);
  }
  return shown;
}

function exposeUrls(block, live) {
  const parsed = block.content || [], content = [];
  if (!parsed.some(isUrl) && !live.content.content.some(isUrl)) return false;
  // The parser hides the blanks before a table cell's text.
  let at = Math.max(0, blanks(live.firstChild) - blanks(parsed[0]));
  for (const child of parsed) {
    const shown = child.type === "text" || isUrl(child) ? shownAs(child, live, at) : [child];
    if (!shown) return false;
    for (const item of shown) {
      const last = content.at(-1);
      if (item.type === "text" && last?.type === "text" && !item.marks?.length && !last.marks?.length) {
        content[content.length - 1] = { ...last, text: last.text + item.text };
      } else content.push(item);
      at += item.type === "text" ? item.text.length : 1;
    }
  }
  if (JSON.stringify(content) === JSON.stringify(parsed)) return false;
  block.content = content;
  return true;
}

/**
 * The parser reads a bare Typst URL as one atom. A URL that was typed or pasted
 * is text in the committed view, so show it as text there and keep positions
 * lined up. Text added to a URL atom stays text beside it.
 */
export function exposeCommittedUrls(node, live) {
  if (node.type !== live.type.name) return false;
  let changed = false;
  if (live.inlineContent) changed = exposeUrls(node, live);
  else pairCommittedChildren(node, live, (child, shown) => { if (exposeCommittedUrls(child, shown)) changed = true; });
  if (!changed) return false;
  if (node.type === "table_cell") {
    node.attrs.visibleText = node.content[0].content.map(child => child.type === "text" ? child.text : "\ufffc").join("");
  }
  refreshOriginal(node);
  return true;
}
