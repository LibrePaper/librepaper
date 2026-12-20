// Standard LaTeX sectioning commands from outermost to innermost.
export const latexSectionCommands = Object.freeze([
  "part", "chapter", "section", "subsection", "subsubsection", "paragraph", "subparagraph",
]);

/** One-based depth in the full hierarchy, or zero for an unknown command. */
export function latexSectionDepth(command) {
  return latexSectionCommands.indexOf(command) + 1;
}
