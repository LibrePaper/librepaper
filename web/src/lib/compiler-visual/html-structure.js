import { parse } from "parse5";
import { compileSourceEdits } from "../source-edits.js";

// Only edit explicit, contiguous native blocks. A repaired tree, hidden
// markup or an entity in the edited text cannot prove a literal boundary.
function literal(node, source) {
  const loc = node?.sourceCodeLocation;
  if (!loc?.startTag || !loc.endTag) return null;
  const from = loc.startTag.endOffset, to = loc.endTag.startOffset;
  const [text] = node.childNodes;
  if (from === to && !text) return { from, to };
  if (node.childNodes.length !== 1 || text.nodeName !== "#text" ||
      text.sourceCodeLocation?.startOffset !== from || text.sourceCodeLocation?.endOffset !== to ||
      source.slice(from, to) !== text.value) return null;
  return { from, to };
}

const isList = node => node?.tagName === "ul" || node?.tagName === "ol";
const significant = node => node.nodeName !== "#text" || /[^ \r\n\t]/.test(node.value);
const siblings = node => node.parentNode.childNodes.filter(significant);
const location = node => node?.sourceCodeLocation;
const bare = node => !node.attrs.length && location(node)?.startTag && location(node).endTag;

// A new sibling of the element at `start` goes on a line of its own, with the
// same indentation, when that element does. Otherwise it stays on the line.
// Always "\n": compileSourceEdits refuses to insert a carriage return.
export function siblingBreak(source, start) {
  const indent = /(?:^|[\r\n])([ \t]*)$/.exec(source.slice(0, start))?.[1];
  return indent === undefined ? "" : "\n" + indent;
}

export function htmlStructure(project, file, offset, action) {
  const source = project.texts[file];
  if (file !== (project.active || project.main) || typeof source !== "string" ||
      !Number.isInteger(offset) || !["split", "join", "next"].includes(action)) return null;
  function find(node) {
    if (node.tagName === "p" || node.tagName === "li") {
      const span = literal(node, source);
      if (span && offset >= span.from && offset <= span.to) return { node, ...span };
      return null;
    }
    if (node.tagName && !["html", "body", "article", "main", "section", "div", "ul", "ol"].includes(node.tagName)) return null;
    for (const child of node.childNodes ?? []) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  }
  const found = find(parse(source, { sourceCodeLocationInfo: true }));
  if (!found) return null;
  const { node, from, to } = found;
  const item = node.tagName === "li", parent = node.parentNode;
  if (item !== isList(parent)) return null;
  const edit = (a, b, insert = "") => ({ from: a, to: b, expected: source.slice(a, b), insert });
  function finish(caret, ...changes) {
    const plan = compileSourceEdits(source, changes);
    return plan && { ...plan, caret };
  }
  if (action === "split" && (!item || from !== to)) {
    const insert = "</" + node.tagName + ">" + siblingBreak(source, location(node).startOffset) +
      "<" + node.tagName + ">";
    return finish(offset + insert.length, edit(offset, offset, insert));
  }
  if (action === "next" ? offset !== to : offset !== from) return null;
  const blocks = siblings(node);
  const index = blocks.indexOf(node);
  if (item) {
    if (action === "next" || !bare(node) || !bare(parent) ||
        blocks.some(block => block.tagName !== "li" || !location(block)?.endTag)) return null;
    // Preserve the original indentation outside the item. The second
    // Backspace can then remove just the inserted list boundary.
    const tag = parent.tagName;
    const start = index ? location(node).startOffset : location(parent).startOffset;
    const more = index + 1 < blocks.length;
    const end = more ? location(node).endOffset : location(parent).endOffset;
    const before = (index ? "</" + tag + ">" : "") + "<p>";
    const after = "</p>" + (more ? "<" + tag + ">" : "");
    const plan = finish(start + before.length, edit(start, from, before), edit(to, end, after));
    return plan && { ...plan, result: "paragraph" };
  }

  const left = action === "next" ? node : blocks[index - 1];
  const right = action === "next" ? blocks[index + 1] : node;
  if (!left || !right || !location(left)?.endTag || !location(right)?.startTag ||
      source.slice(location(left).endOffset, location(right).startOffset).trim()) return null;
  if (action === "join" && from === to && bare(node) && isList(left)) {
    const last = left.childNodes.filter(significant).at(-1);
    const previous = literal(last, source);
    if (!previous || last.tagName !== "li") return null;
    const next = blocks[index + 1];
    if (next?.tagName === left.tagName && bare(left) && bare(next) &&
        location(left).endOffset === location(node).startOffset && location(node).endOffset === location(next).startOffset) {
      // Take the line break before the list's closing tag along with it.
      const end = location(last).endOffset, close = location(left).endTag.startOffset;
      const plan = finish(previous.to, edit(source.slice(end, close).trim() ? close : end,
        location(next).startTag.endOffset));
      return plan && { ...plan, result: "mergeList" };
    }
    const plan = finish(previous.to, edit(location(left).endOffset, location(node).endOffset));
    return plan && { ...plan, result: "mergeList" };
  }
  if (right.tagName !== "p" || !bare(right)) return null;
  const a = literal(left, source), b = literal(right, source);
  if (!a || !b) return null;
  if (/^h[1-6]$/.test(left.tagName) && b.from === b.to)
    return finish(a.to, edit(location(left).endOffset, location(right).endOffset));
  if (left.tagName !== "p" || /&[#\w]*$/.test(source.slice(a.from, a.to))) return null;
  return finish(a.to, edit(a.to, b.from));
}
