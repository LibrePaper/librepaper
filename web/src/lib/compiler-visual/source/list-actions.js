import { compileSourceEdits } from "../../source-edits.js";
import { siblingBreak } from "../html-structure.js";
import { planList } from "./lists.js";
import { parseDocument } from "./parse.js";

function edit(source, from, to, insert) {
  return { from, to, insert, expected: source.slice(from, to) };
}

function atCaret(source, changes, head) {
  const compiled = compileSourceEdits(source, changes);
  if (!compiled) return null;
  return { ...compiled, caret: { anchor: head, head } };
}

// Only a blank paragraph already owned by the editor can become a blank item.
export function emptyList(source, format, at, kind) {
  const bullet = kind === "bullet";
  if (!bullet && kind !== "ordered") return null;
  if (format === "html") {
    if (at < 3 || source.slice(at - 3, at + 4) !== "<p></p>") return null;
    const tag = bullet ? "ul" : "ol";
    const br = siblingBreak(source, at - 3), lead = "<" + tag + ">" + (br && br + "  ") + "<li>";
    return atCaret(source, [edit(source, at - 3, at + 4, lead + "</li>" + br + "</" + tag + ">")],
      at - 3 + lead.length);
  }
  if (!["latex", "quarto", "markdown", "typst", "org"].includes(format) ||
      (at && source[at - 1] !== "\n") || (at < source.length && source[at] !== "\n")) return null;
  const env = bullet ? "itemize" : "enumerate";
  const prefix = format === "latex" ? "\\begin{" + env + "}\n\\item " :
    bullet ? "- " : format === "typst" ? "+ " : "1. ";
  const suffix = format === "latex" ? "\n\\end{" + env + "}" : "";
  return atCaret(source, [edit(source, at, at, prefix + suffix)], at + prefix.length);
}

// For a switch between list kinds, reuse the native planner's reversible
// unwrap proof and replace only the markers it owns in one transaction.
export function listFormat(snapshot, range, kind) {
  if (range && range.anchor === range.head && snapshot.format === "quarto" &&
      snapshot.blocks.some(b => b.kind === "prose" && b.from === range.head && b.to === b.from)) {
    return emptyList(snapshot.source, snapshot.format, range.head, kind);
  }
  const direct = planList(snapshot, range, kind);
  if (direct) return direct;
  const plain = planList(snapshot, range, kind === "ordered" ? "bullet" : "ordered");
  if (!plain || plain.changes.some(change => change.insert.trim())) return null;
  const next = planList(parseDocument(plain.source, snapshot.format), plain.caret, kind);
  if (!next || next.changes.length !== plain.changes.length) return null;
  const changes = plain.changes.map((change, index) => ({ ...change, insert: next.changes[index].insert }));
  return { ...next, changes };
}

// Require a projected list item and a matching native marker. Only move
// single-line leaves, never strand a child or absorb continuation text.
export function listDepth(source, format, range, lift) {
  if (!range || range.anchor !== range.head) return null;
  const at = range.head;
  const start = source.lastIndexOf("\n", at - 1) + 1;
  const end = source.indexOf("\n", at);
  const line = source.slice(start, end < 0 ? source.length : end);
  // There is no previous item before a list at byte zero. Treating the
  // current line as `prior` made Tab indent the first item into nowhere.
  const prior = start === 0 ? "" : source.slice(source.lastIndexOf("\n", start - 2) + 1, start - 1);
  const next = end < 0 ? "" : source.slice(end + 1).split("\n", 1)[0];
  if (format === "latex") {
    if (!/^\\item /.test(line) || at < start + 6 || end < 0 || /\\(?:begin|end|item)\b/.test(line.slice(6))) return null;
    if (lift) {
      const env = /^\\begin\{(itemize|enumerate)\}$/.exec(prior)?.[1];
      const open = start - prior.length - 1;
      if (!env || next !== "\\end{" + env + "}" || !/\\item [^\n]*\n$/.test(source.slice(0, open))) return null;
      return atCaret(source, [edit(source, open, start, ""), edit(source, end, end + 1 + next.length, "")],
        at - prior.length - 1);
    }
    if (!/^\\item /.test(prior) || !/^\\(?:end\{(?:itemize|enumerate)\}|item )/.test(next)) return null;
    const env = /\\begin\{(itemize|enumerate)\}\n(?:\\item [^\n]*\n)+$/.exec(source.slice(0, start))?.[1];
    if (!env) return null;
    const open = "\\begin{" + env + "}\n";
    return atCaret(source, [edit(source, start, start, open), edit(source, end, end, "\n\\end{" + env + "}")], at + open.length);
  }
  if (!["markdown", "quarto", "typst", "org"].includes(format)) return null;
  // A star at column zero is an Org headline, not an item marker.
  const marker = format === "org" ? /^( *)(?:[-+]|\d+[.)]) / : /^( *)(?:[-+*]|\d+[.)]) /;
  const current = marker.exec(line), previous = marker.exec(prior);
  if (!current || !previous || at < start + current[0].length) return null;
  const width = current[1].length;
  if (lift) {
    if (!width) return null;
    const parent = source.slice(0, start - 1).split("\n").reverse()
      .map(s => marker.exec(s)).find(m => !m || m[1].length < width);
    if (!parent) return null;
    const indentDelta = width - parent[1].length;
    const changes = [edit(source, start, start + indentDelta, "")];
    let numberDelta = 0;
    const currentOrdered = /^( *)\d+([.)]) /.exec(line);
    if (currentOrdered && (format === "markdown" || format === "quarto")) {
      const parentNumber = /\d+/.exec(parent[0]);
      if (parentNumber) {
        const restored = Number(parentNumber[0]) + 1;
        const numberAt = start + currentOrdered[1].length;
        const digits = /^\d+/.exec(line.slice(currentOrdered[1].length))[0];
        changes.push(edit(source, numberAt, numberAt + digits.length, String(restored)));
        numberDelta = String(restored).length - digits.length;
      }
    }
    return atCaret(source, continuationEdits(source, start, end, width, -indentDelta, changes), at - indentDelta + numberDelta);
  }
  if (width !== previous[1].length) return null;
  const indent = " ".repeat(previous[0].length - width);
  const changes = [edit(source, start, start, indent)];
  const currentOrdered = /^( *)(\d+)([.)]) /.exec(line);
  let caretDelta = indent.length;
  if (currentOrdered && (format === "markdown" || format === "quarto") && currentOrdered[2] !== "1") {
    const numberAt = start + currentOrdered[1].length;
    changes.push(edit(source, numberAt, numberAt + currentOrdered[2].length, "1"));
    caretDelta += 1 - currentOrdered[2].length;
  }
  return atCaret(source, continuationEdits(source, start, end, width, indent.length, changes), at + caretDelta);
}

// Move the complete visual item, including non-marker continuation lines and
// nested children. Stop at the next marker at this item's indentation.
function continuationEdits(source, start, end, width, delta, changes) {
  for (let lineStart = end < 0 ? source.length : end + 1;
       lineStart < source.length;) {
    const lineEnd = source.indexOf("\n", lineStart);
    const finish = lineEnd < 0 ? source.length : lineEnd;
    const text = source.slice(lineStart, finish);
    if (!text.trim()) {
      if (lineEnd < 0) break;
      lineStart = lineEnd + 1;
      continue;
    }
    if (markerIndent(text) <= width) break;
    if (delta > 0) changes.push(edit(source, lineStart, lineStart, " ".repeat(delta)));
    else {
      const remove = Math.min(-delta, (/^ */.exec(text)?.[0].length ?? 0));
      if (remove) changes.push(edit(source, lineStart, lineStart + remove, ""));
    }
    if (lineEnd < 0) break;
    lineStart = lineEnd + 1;
  }
  return changes;
}

function markerIndent(line) {
  return (/^ */.exec(line)?.[0].length ?? 0);
}
