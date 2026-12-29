// Org checks for the source editor. A `#+begin_NAME` line with no `#+end_NAME`
// line after it makes the rest of the section read as the block, so the first
// such block is reported. Other node kinds (drawers, dynamic blocks) are left
// alone: their shape while typing is not known to be a mistake.

/** @typedef {import("@lezer/common").SyntaxNode} SyntaxNode */
/** @typedef {{ code: string, from: number, to: number, name?: string }} SourceProblem */

const BEGIN_WORD = /^\s*(#\+begin_\S*)/i;

/**
 * The range to report for an unclosed block: its `#+begin_` word when the
 * BlockBegin covers the whole line, otherwise the BlockBegin itself.
 * @param {string} text
 * @param {SyntaxNode} begin the BlockBegin node
 * @returns {SourceProblem}
 */
function beginProblem(text, begin) {
  const nameNode = begin.getChild("BlockName");
  let name = nameNode ? text.slice(nameNode.from, nameNode.to).toLowerCase() : "";
  const lineStart = begin.from > 0 ? text.lastIndexOf("\n", begin.from - 1) + 1 : 0;
  let lineEnd = text.indexOf("\n", begin.to);
  if (lineEnd < 0) lineEnd = text.length;
  let from = begin.from;
  let to = begin.to;
  const wholeLine = !text.slice(lineStart, begin.from).trim() && !text.slice(begin.to, lineEnd).trim();
  const word = wholeLine ? BEGIN_WORD.exec(text.slice(begin.from, lineEnd)) : null;
  if (word) {
    to = begin.from + word[0].length;
    from = to - word[1].length;
    name = word[1].slice("#+begin_".length).toLowerCase();
  }
  return { code: "unclosed-block", from, to, name };
}

/**
 * The first block of the tree that has no end line.
 * @param {import("@lezer/common").Tree} tree the complete tree of the file
 * @param {string} text
 * @returns {SourceProblem[]}
 */
export function orgProblems(tree, text) {
  if (!tree || typeof text !== "string") return [];
  let found = null;
  tree.iterate({
    enter(ref) {
      if (found) return false;
      if (ref.name !== "Block") return;
      const node = ref.node;
      if (node.getChild("BlockEnd")) return;
      const begin = node.getChild("BlockBegin");
      if (begin) found = beginProblem(text, begin);
      return false;
    },
  });
  return found ? [found] : [];
}
