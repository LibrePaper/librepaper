// Syntax at the end of a source line that breaks the printed line too. A LaTeX "%" right after a word joins two words instead.
const markdownBreak = /(?:^|[^\\])(?:\\\\)*\\\s*$| {2,}\r?\n$/;
const lineBreaks = { latex: /(?:\\\\\*?(?:\[[^\]\r\n]*\])?|\\(?:newline|linebreak|par)(?![A-Za-z@]))\s*(?:%.*)?\s*$/,
  typst: /(?:^|[^\\])(?:\\\\)*\\\s*$/, markdown: markdownBreak, quarto: markdownBreak, org: /\\[ \t]*\r?\n$/ };
/** Is this prose the next source line of the same native paragraph? */
export function continuesLine({ source, format }, previous, block) {
  if (previous?.kind !== "prose" || block.kind !== "prose" || previous.to !== block.from || previous.caption || block.caption ||
      previous.role !== block.role || block.role === "table-caption" || previous.marker !== block.marker || /[|%]/.test(block.marker || "")) return false;
  const line = source.slice(previous.from, previous.to);
  return line.endsWith("\n") && /\S/.test(source.slice(block.from, block.to)) && !lineBreaks[format].test(line) &&
    !(format === "latex" && /^\S+%/.test(source.slice(previous.inline.at(-1).to - 1, previous.to)));
}
