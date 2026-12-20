import { isMarkdownFamily } from "./formats.js";

// Native spellings shared by parsing and guarded mark insertion.
const definitions = {
  latex: { strong: ["\\textbf{", "}"], em: ["\\emph{", "}"], superscript: ["\\textsuperscript{", "}"], subscript: ["\\textsubscript{", "}"] },
  typst: { strong: ["*", "*"], em: ["_", "_"], superscript: ["#super[", "]"], subscript: ["#sub[", "]"] },
  org: { strong: ["*", "*"], em: ["/", "/"], underline: ["_", "_"], strike: ["+", "+"] },
  markdown: { strong: ["**", "**"], em: ["*", "*"], superscript: ["^", "^"], subscript: ["~", "~"] },
};
export const styleMarks = ["strong", "em", "superscript", "subscript", "underline", "strike"];
/** The styles around a field or object, outermost first. Its other extents, which have no mark, are links and calls. */
export const styleExtents = item => (item.extents || []).filter(extent => extent.mark);
export const scriptMark = mark => mark === "superscript" || mark === "subscript";
export const styleDelimiter = (format, mark) => definitions[isMarkdownFamily(format) ? "markdown" : format]?.[mark] ?? null;
// Keep opening delimiters distinct across marks within a format. LaTeX
// accepts authored \textit here, while planners generate \emph.
const alternativeDelimiters = {
  latex: { em: ["\\textit{", "}"] },
  typst: { strong: ["#strong[", "]"], em: ["#emph[", "]"] },
  markdown: { strong: ["__", "__"], em: ["_", "_"] },
};

export const alternativeStyleDelimiter = (format, mark) =>
  alternativeDelimiters[isMarkdownFamily(format) ? "markdown" : format]?.[mark] ?? null;

export function styleMark(format, open) {
  return styleMarks.find(mark => styleDelimiter(format, mark)?.[0] === open) ??
    styleMarks.find(mark => {
      const pair = alternativeStyleDelimiter(format, mark);
      return pair && pair[0] === open;
    }) ?? null;
}
