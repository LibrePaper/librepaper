import { parse } from "parse5";

const marks = { bold: ["strong", "b"], italic: ["em", "i"], superscript: ["sup"], subscript: ["sub"] };
const explicit = node => node.sourceCodeLocation?.startTag && node.sourceCodeLocation.endTag;

// The caller has already checked the projected selection against the source.
// Use authored tag offsets so unrelated markup, quoting and attributes survive.
export function htmlFormat(source, { anchor, head }, name) {
  const from = Math.min(anchor, head), to = Math.max(anchor, head);
  const tags = marks[name];
  function containing(node) {
    const loc = node.sourceCodeLocation;
    if (loc && (loc.startOffset > from || loc.endOffset < to)) return null;
    // Inline marks must stay inside a single source text node. Block
    // commands only edit the outer tags, even when the range spans marks
    // or the paragraph has no text node yet.
    if (tags && node.nodeName === "#text") return node.parentNode;
    if (!tags && /^(p|h[1-6])$/.test(node.tagName))
      return explicit(node) && loc.startTag.endOffset <= from && loc.endTag.startOffset >= to ? node : null;
    for (const child of node.childNodes ?? []) {
      const found = containing(child);
      if (found) return found;
    }
    if (!tags && node.tagName === "li" && explicit(node) &&
        loc.startTag.endOffset <= from && loc.endTag.startOffset >= to) return node;
    return null;
  }
  const parent = containing(parse(source, { sourceCodeLocationInfo: true }));
  if (!parent) return null;
  const changes = [];
  let shift = 0;
  function edit(a, b, insert) {
    changes.push({ from: a, to: b, expected: source.slice(a, b), insert });
    if (b <= from) shift += insert.length - (b - a);
  }
  function rename(node, tag) {
    const { startTag, endTag } = node.sourceCodeLocation;
    for (const start of [startTag.startOffset + 1, endTag.startOffset + 2])
      edit(start, start + node.tagName.length, tag);
  }
  function finish() {
    return { changes, caret: { anchor: anchor + shift, head: head + shift } };
  }

  if (tags) {
    if (!source.slice(from, to).trim()) return null;
    let mark = parent;
    while (mark && !tags.includes(mark.tagName)) mark = mark.parentNode;
    if (!mark) {
      edit(from, from, "<" + tags[0] + ">");
      edit(to, to, "</" + tags[0] + ">");
    } else {
      if (!explicit(mark)) return null;
      const { startTag, endTag } = mark.sourceCodeLocation;
      if (startTag.endOffset === from && endTag.startOffset === to && mark.attrs.length)
        rename(mark, "span");
      else {
        // Split a bare mark around a partial selection without duplicating IDs.
        if (mark !== parent || mark.attrs.length) return null;
        if (startTag.endOffset === from) edit(startTag.startOffset, from, "");
        else edit(from, from, "</" + mark.tagName + ">");
        if (endTag.startOffset === to) edit(to, endTag.endOffset, "");
        else edit(to, to, "<" + mark.tagName + ">");
      }
    }
    return finish();
  }

  const list = name === "bullet" ? "ul" : name === "ordered" ? "ol" : null;
  const style = name === "paragraph" ? "p" : /^h[1-6]$/.test(name) ? name : null;
  if (!list && !style) return null;
  const block = parent;
  const item = block.tagName === "li" ? block : block.parentNode.tagName === "li" ? block.parentNode : null;
  if (item && (list || item === block)) {
    const container = item.parentNode;
    if (!explicit(item) || !explicit(container) || !/^(ul|ol)$/.test(container.tagName)) return null;
    if (list && list !== container.tagName) {
      rename(container, list);
      return finish();
    }
    // Lift one item, splitting a bare list on either side if needed.
    if (container.attrs.length) return null;
    if (item !== block) {
      if (item.attrs.length || item.childNodes.some(n => n !== block &&
        (n.nodeName !== "#text" || n.value.trim()))) return null;
      const { startTag, endTag } = item.sourceCodeLocation;
      edit(startTag.startOffset, startTag.endOffset, "");
      edit(endTag.startOffset, endTag.endOffset, "");
    } else if (item.childNodes.some(n =>
      n.tagName && !/^(a|span|strong|em|i|b|code|sub|sup|br|u|s|img)$/.test(n.tagName))) return null;
    const { startTag, endTag } = container.sourceCodeLocation;
    const { startOffset, endOffset } = item.sourceCodeLocation;
    if (source.slice(startTag.endOffset, startOffset).trim()) edit(startOffset, startOffset, "</" + container.tagName + ">");
    else edit(startTag.startOffset, startTag.endOffset, "");
    if (source.slice(endOffset, endTag.startOffset).trim()) edit(endOffset, endOffset, "<" + container.tagName + ">");
    else edit(endTag.startOffset, endTag.endOffset, "");
    if (item === block) rename(item, style || "p");
  } else {
    if (!/^(p|h[1-6])$/.test(block.tagName) || block.tagName === style) return null;
    if (list) {
      const { startOffset, endOffset } = block.sourceCodeLocation;
      edit(startOffset, startOffset, "<" + list + ">");
      edit(endOffset, endOffset, "</" + list + ">");
    }
    rename(block, list ? "li" : style);
  }
  return finish();
}
