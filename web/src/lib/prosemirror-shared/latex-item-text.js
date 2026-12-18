import { applySourceChanges, fingerprint, pairCommittedChildren, refreshOriginal } from "./native.js";

// LaTeX looks past spaces, comments and one line ending after \item for an
// optional label. `{}` stops that search and prints nothing, so a bracket after
// it stays text. The list parser keeps the `{}` in the item's marker.
export const latexItemLabelOpen = /^[ \t]*(?:\r?\n[ \t]*)?\[/;
const guardedLists = new Set(["itemize", "enumerate"]);

/**
 * Length of the layout after \item or its label: its line ending or one space.
 * Further blanks go to the paragraph's hidden leading space, where a split or
 * deletion can show them. An empty item keeps its line ending, so text goes on
 * the \item line.
 */
export function latexItemSeparator(rest) {
  const blank = /^\s*/.exec(rest)[0];
  const body = rest.slice(blank.length);
  if (!body || /^\\item\b/.test(body)) return /^[ \t]/.test(blank) ? 1 : 0;
  return /^(?:\{\}|\\begin\b)/.test(body) ? blank.length : /^(?:\s*\n|[ \t]?)/.exec(blank)[0].length;
}

/**
 * The parser hides the blanks before an item's text. Show those that the
 * committed view shows, as after a split before a space, so that positions
 * still line up and text typed at the caret goes in front of them. Every owner
 * of `raw` gets a matching `original`: deleting the space must not look like the
 * unedited source. Returns whether a space was shown.
 */
export function exposeCommittedItemSpaces(node, live) {
  if (node.type !== live.type.name) return false;
  let changed = false;
  if (node.type === "list_item") {
    const index = node.attrs.hasLabel ? 1 : 0;
    const paragraph = node.content?.[index], shown = live.maybeChild(index)?.firstChild;
    const blank = shown?.isText && !shown.marks.length ? /^[ \t]*/.exec(shown.text)[0] : "";
    const leading = paragraph?.attrs?.leading || "";
    if (blank && paragraph.type === "paragraph" && /^[ \t]+$/.test(leading) && leading.endsWith(blank)) {
      const [first, ...rest] = paragraph.content || [];
      paragraph.attrs.leading = leading.slice(0, -blank.length);
      paragraph.content = first?.type === "text" && !first.marks?.length
        ? [{ ...first, text: blank + first.text }, ...rest]
        : [{ type: "text", text: blank }, ...(first ? [first, ...rest] : [])];
      paragraph.attrs.original = fingerprint(paragraph);
      changed = true;
    }
  }
  if (!["doc", "container", "bullet_list", "ordered_list", "list_item"].includes(node.type)) return false;
  pairCommittedChildren(node, live, (child, shown) => { if (exposeCommittedItemSpaces(child, shown)) changed = true; });
  if (changed) refreshOriginal(node);
  return changed;
}

/**
 * The source needed between `before` and `text` so that a leading `[` in `text`
 * cannot become an \item label: "" when nothing is needed, or null when the
 * list is one whose parser would show the guard as text.
 */
export function latexItemGuard(before, text) {
  const blank = /^\s*(?=\[)/.exec(text);
  if (!blank) return "";
  const item = /\\item((?:\s|%[^\n]*\n)*)$/.exec(before);
  if (!item || /\\$/.test(before.slice(0, item.index)) ||
      /(?<!\\)%/.test(before.slice(before.lastIndexOf("\n", item.index) + 1, item.index))) return "";
  const gap = item[1].replace(/%[^\n]*\n/g, "") + blank[0];
  if (!latexItemLabelOpen.test(`${gap}[`)) return "";
  const open = [];
  const prefix = before.slice(0, item.index).replace(/(?<!\\)%[^\n]*/g, "");
  for (const [, kind, name] of prefix.matchAll(/\\(begin|end)\{([^{}]+)\}/g)) {
    if (kind === "begin") open.push(name);
    else open.pop();
  }
  return guardedLists.has(open.at(-1)) ? "{}" : null;
}

/** Guard text splices that leave `[` first in a LaTeX item; null declines the edit. */
export function guardLatexItems(source, format, changes) {
  const result = format === "latex" ? applySourceChanges(source, changes) : null;
  if (result == null) return changes;
  let shift = 0;
  for (const change of [...changes].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const at = change.from + shift;
    const guard = latexItemGuard(result.slice(0, at), result.slice(at));
    if (guard == null) return null;
    if (guard) {
      return guardLatexItems(source, format, changes.map(item => item === change ? { ...item, insert: guard + item.insert } : item));
    }
    shift += change.insert.length - change.expected.length;
  }
  return changes;
}
