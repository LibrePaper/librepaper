import { parse } from "parse5";
import { siblingBreak } from "./html-structure.js";

const marks = { bold: ["strong", "b"], italic: ["em", "i"], superscript: ["sup"], subscript: ["sub"] };
const explicit = node => node.sourceCodeLocation?.startTag && node.sourceCodeLocation.endTag;

// The caller has already checked the projected selection against the source.
// Use authored tag offsets so unrelated markup, quoting and attributes survive.
export function htmlFormat(source, { anchor, head }, name, visible = undefined) {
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
  const doc = parse(source, { sourceCodeLocationInfo: true });
  const parent = containing(doc);
  if (tags && !parent && visible != null && (name === "bold" || name === "italic"))
    return acrossStyles(doc, source, from, to, tags, visible, anchor < head);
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
    if (!source.slice(from, to).trim() || visible != null && source.slice(from, to) !== visible) return null;
    const opposite = { sup: "sub", sub: "sup" }[tags[0]];
    if (opposite && parent.tagName === opposite) {
      if (!explicit(parent)) return null;
      const { startTag, endTag } = parent.sourceCodeLocation;
      if (startTag.endOffset !== from || endTag.startOffset !== to) return null;
      rename(parent, tags[0]);
      return finish();
    }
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
  if (name === "indent" || name === "outdent") {
    const li = parent.tagName === "li" ? parent : parent.parentNode;
    const container = li.parentNode;
    if (li.tagName !== "li" || !explicit(li) || !explicit(container) ||
        !["ul", "ol"].includes(container.tagName) || li.childNodes.some(n => ["ul", "ol"].includes(n.tagName))) return null;
    const tag = container.tagName;
    if (name === "indent") {
      const previous = container.childNodes[container.childNodes.indexOf(li) - 1];
      if (previous?.tagName !== "li" || !explicit(previous)) return null;
      const closing = previous.sourceCodeLocation.endTag;
      edit(closing.startOffset, closing.endOffset, "<" + tag + ">");
      const end = li.sourceCodeLocation.endOffset;
      edit(end, end, "</" + tag + ">" + source.slice(closing.startOffset, closing.endOffset));
    } else {
      const holder = container.parentNode;
      if (holder.tagName !== "li" || !explicit(holder) || holder.parentNode.tagName !== tag ||
          container.childNodes.length !== 1 || container.attrs.length ||
          holder.childNodes.at(-1) !== container) return null;
      const { startTag, endTag } = container.sourceCodeLocation;
      edit(startTag.startOffset, startTag.endOffset, "</li>");
      edit(endTag.startOffset, holder.sourceCodeLocation.endOffset, "");
    }
    return finish();
  }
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
    const before = source.slice(startTag.endOffset, startOffset).trim();
    const after = source.slice(endOffset, endTag.startOffset).trim();
    // The only item takes the list's own lines away with it.
    const only = !before && !after;
    if (before) edit(startOffset, startOffset, "</" + container.tagName + ">");
    else edit(startTag.startOffset, only ? startOffset : startTag.endOffset, "");
    if (after) edit(endOffset, endOffset, "<" + container.tagName + ">");
    else edit(only ? endOffset : endTag.startOffset, endTag.endOffset, "");
    if (item === block) rename(item, style || "p");
  } else {
    if (!/^(p|h[1-6])$/.test(block.tagName) || block.tagName === style) return null;
    if (list) {
      const { startOffset, endOffset } = block.sourceCodeLocation;
      const br = siblingBreak(source, startOffset);
      edit(startOffset, startOffset, "<" + list + ">" + (br && br + "  "));
      edit(endOffset, endOffset, br + "</" + list + ">");
    }
    rename(block, list ? "li" : style);
  }
  return finish();
}

// Wrap a selection with literal endpoints and complete inline elements
// between them. Never cut through a tag or drop user-authored attributes.
function acrossStyles(root, source, from, to, tags, visible, forward) {
  function visit(node) {
    const children = node.childNodes ?? [];
    const parts = children.filter(n => {
      const loc = n.sourceCodeLocation;
      return !loc ? n.nodeName !== "head" : loc.startOffset < to && loc.endOffset > from;
    });
    if (parts.length === 1) return visit(parts[0]);
    if (parts[0]?.nodeName !== "#text" || parts.at(-1)?.nodeName !== "#text") return null;
    const changes = [];
    const add = (a, b, insert) => changes.push({ from: a, to: b, expected: source.slice(a, b), insert });
    const open = "<" + tags[0] + ">";
    add(from, from, open);
    let text = "", cursor = from;
    for (const part of parts) {
      const loc = part.sourceCodeLocation;
      if (!loc || Math.max(from, loc.startOffset) !== cursor) return null;
      cursor = Math.min(to, loc.endOffset);
      if (part.nodeName === "#text") {
        text += source.slice(Math.max(from, loc.startOffset), cursor);
        continue;
      }
      if (!explicit(part) || !/^(strong|b|em|i|sup|sub)$/.test(part.tagName) ||
          part.childNodes.some(child => child.nodeName !== "#text")) return null;
      text += source.slice(loc.startTag.endOffset, loc.endTag.startOffset);
      if (tags.includes(part.tagName)) {
        if (part.attrs.length) return null;
        add(loc.startOffset, loc.startTag.endOffset, "");
        add(loc.endTag.startOffset, loc.endOffset, "");
      }
    }
    if (text !== visible || cursor !== to) return null;
    const start = from + open.length;
    const end = to + changes.reduce((n, c) => n + c.insert.length - c.expected.length, 0);
    add(to, to, "</" + tags[0] + ">");
    return { changes, caret: forward ? { anchor: start, head: end } : { anchor: end, head: start } };
  }
  return visit(root);
}
