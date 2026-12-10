// Git conflict blocks in a file's text:
//
//   <<<<<<< label
//   current side
//   ||||||| label        (optional, diff3 style)
//   base side
//   =======
//   incoming side
//   >>>>>>> label
//
// Offsets are character offsets into the text. Line endings (LF or CRLF)
// stay inside the sections, so resolving a block never rewrites them.

const isMarker = (line, mark) =>
  line.startsWith(mark) && (line.length === mark.length || line[mark.length] === " " || line[mark.length] === "\t");

/**
 * @typedef {{
 *   from: number, to: number,
 *   current: string, base: string | null, incoming: string,
 *   currentFrom: number, currentTo: number, incomingFrom: number, incomingTo: number,
 *   startLineEnd: number, endLineFrom: number,
 * }} ConflictBlock
 * `from`..`to` covers the whole block including its last marker line and that
 * line's terminator. `current`/`incoming` ranges cover only the section text.
 */

/** @param {string} text @returns {ConflictBlock[]} */
export function parseConflicts(text) {
  const blocks = [];
  let pos = 0;
  /** @type {null | Record<string, any>} */
  let b = null;
  while (pos < text.length) {
    let end = text.indexOf("\n", pos);
    const next = end < 0 ? text.length : end + 1;
    const line = text.slice(pos, end < 0 ? text.length : end).replace(/\r$/, "");
    if (!b) {
      if (isMarker(line, "<<<<<<<")) b = { from: pos, startLineEnd: next, stage: "current", currentFrom: next, baseFrom: -1, sep: -1, sepEnd: -1 };
    } else if (b.stage === "current" && isMarker(line, "|||||||")) {
      b.currentTo = pos;
      b.baseFrom = next;
      b.stage = "base";
    } else if ((b.stage === "current" || b.stage === "base") && line === "=======") {
      if (b.stage === "current") b.currentTo = pos;
      else b.baseTo = pos;
      b.incomingFrom = next;
      b.stage = "incoming";
    } else if (b.stage === "incoming" && isMarker(line, ">>>>>>>")) {
      blocks.push({
        from: b.from,
        to: next,
        current: text.slice(b.currentFrom, b.currentTo),
        base: b.baseFrom >= 0 ? text.slice(b.baseFrom, b.baseTo) : null,
        incoming: text.slice(b.incomingFrom, pos),
        currentFrom: b.currentFrom,
        currentTo: b.currentTo,
        incomingFrom: b.incomingFrom,
        incomingTo: pos,
        startLineEnd: b.startLineEnd,
        endLineFrom: pos,
      });
      b = null;
    }
    pos = next;
  }
  return blocks;
}

/**
 * The text a block becomes when a side is chosen.
 * @param {{ current: string, incoming: string }} block
 * @param {"current" | "incoming" | "both"} choice
 */
export function resolveBlock(block, choice) {
  if (choice === "current") return block.current;
  if (choice === "incoming") return block.incoming;
  return block.current + block.incoming;
}
