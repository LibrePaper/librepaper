// LaTeX checks for the source editor. They flag three mistakes a paper is
// likely to hold while it is being typed: an environment that is never ended,
// a brace that is never closed, and a formula that never closes. Anything else
// is left alone. A false alarm is worse than a missed mistake, so each check
// stays narrow.

/** @typedef {import("@lezer/common").SyntaxNode} SyntaxNode */
/** @typedef {"unclosed-environment" | "unclosed-brace" | "unclosed-math"} LatexCode */
/** @typedef {{ code: LatexCode, from: number, to: number, name?: string }} LatexProblem */
/** @typedef {{ code: LatexCode, from: number, to: number, end: number, name?: string }} Candidate */

const MAX_PROBLEMS = 5;

// Environments whose \end is checked. An unknown name is skipped, and so is
// everything inside it: a class can define an environment whose body is
// program code (R Journal `example`, knitr `CodeChunk`, `Sinput`), where `$`
// is an operator and braces are not LaTeX. Each name also has a starred form.
const KNOWN_ENVIRONMENTS = new Set(
  [
    "document", "abstract", "figure", "table", "itemize", "enumerate", "description", "quote",
    "quotation", "verse", "center", "flushleft", "flushright", "minipage", "titlepage", "appendix",
    "appendices", "landscape", "multicols", "theorem", "lemma", "proof", "proposition", "corollary",
    "definition", "remark", "equation", "eqnarray", "align", "alignat", "gather", "multline",
    "flalign", "subequations", "displaymath", "math", "array", "tabular", "tabularx", "longtable",
    "cases", "split", "aligned", "gathered", "matrix", "pmatrix", "bmatrix", "vmatrix",
    "thebibliography", "frame", "columns", "column", "block", "verbatim", "lstlisting", "comment",
    "wrapfigure", "subfigure", "subtable", "threeparttable", "tablenotes", "acknowledgments",
    "keywords", "widetext",
  ].flatMap((name) => [name, `${name}*`]),
);

// Commands that define things. The arguments that follow them are source for
// a definition, not text to check: `\code{data$x}` is code, and so is a
// definition that holds `\begin{...}` without its `\end{...}`.
const DEFINING_COMMANDS = new Set([
  "newcommand", "renewcommand", "providecommand", "def", "edef", "gdef", "let",
  "newenvironment", "renewenvironment", "DeclareMathOperator", "NewDocumentCommand",
  "NewDocumentEnvironment", "newcolumntype", "tikzset", "lstset", "newtcolorbox",
]);

// A file that is a package or a class is not a chapter, even without \begin{document}.
const PACKAGE_MARKER = /\\(?:ProvidesPackage|ProvidesClass|NeedsTeXFormat|ProvidesFile|makeatletter)\b/;

// Text between definition arguments that is only parameters (#1) or a star.
const PARAMETER_TEXT = /^[\s#\d*]*$/;

const ENVIRONMENTS = new Set(["Environment", "MathEnvironment", "InnerEnvironment", "VerbatimEnvironment"]);
const BEGIN_TAGS = new Set(["BeginEnv", "MathBeginEnv", "VerbBeginEnv", "ListingBeginEnv"]);

/** The \begin tag that opens an environment node, or null. @param {SyntaxNode} node */
function beginTag(node) {
  const first = node.firstChild;
  return first && BEGIN_TAGS.has(first.name) ? first : null;
}

/** The trimmed environment name inside a \begin tag. @param {SyntaxNode} tag @param {string} text */
function tagName(tag, text) {
  const name = tag.getChild("EnvName");
  return name ? text.slice(name.from, name.to).trim() : "";
}

/**
 * Whether the node's last child is one of `names` as a real token: not an
 * error, and not zero-length. A paragraph break inserts zero-length closers
 * for math, so a zero-length closer means the construct was never closed.
 * @param {SyntaxNode} node
 * @param {string[]} names
 */
function closedBy(node, names) {
  const last = node.lastChild;
  return Boolean(last) && names.includes(last.name) && !last.type.isError && last.to > last.from;
}

/**
 * What encloses a node: whether it sits inside a group or an optional
 * argument, and whether an environment around it has a name that is not known.
 * @param {SyntaxNode} node
 * @param {string} text
 */
function enclosing(node, text) {
  let inGroup = false;
  let unknown = false;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === "Group" || parent.name === "OptionalArgument") {
      inGroup = true;
    } else if (ENVIRONMENTS.has(parent.name)) {
      const begin = beginTag(parent);
      if (!begin || !KNOWN_ENVIRONMENTS.has(tagName(begin, text))) unknown = true;
    }
  }
  return { inGroup, unknown };
}

/** Whether a Command node is one of the defining commands. @param {SyntaxNode} node @param {string} text */
function isDefining(node, text) {
  const control = node.firstChild;
  return control?.name === "ControlSequence" && DEFINING_COMMANDS.has(text.slice(control.from + 1, control.to));
}

/**
 * Whether a sibling after a definition's arguments is still part of them:
 * parameter text, an option list, or a comment.
 * @param {SyntaxNode} node
 * @param {string} text
 * @param {boolean} inOptions
 */
function isParameterText(node, text, inOptions) {
  if (node.name === "Comment") return true;
  return node.name === "Text" && (inOptions || PARAMETER_TEXT.test(text.slice(node.from, node.to)));
}

/**
 * The source ranges of the arguments that follow a defining command. They are
 * sibling nodes, not children, so they are read from the command's next sibling
 * on. For \def and \let the macro name comes first and is a command of its own.
 * @param {SyntaxNode} node the defining Command node
 * @param {string} text
 * @returns {[number, number][]}
 */
function definitionArguments(node, text) {
  /** @type {[number, number][]} */
  const ranges = [];
  let sibling = node.nextSibling;
  if (sibling?.name === "Command") sibling = sibling.nextSibling;
  let inOptions = false;
  for (; sibling; sibling = sibling.nextSibling) {
    if (sibling.name === "Group") ranges.push([sibling.from, sibling.to]);
    else if (sibling.name === "OpenBracket") inOptions = true;
    else if (sibling.name === "CloseBracket") inOptions = false;
    else if (!isParameterText(sibling, text, inOptions)) break;
  }
  return ranges;
}

/**
 * The problems in a parsed LaTeX file, in source order. Found in one walk of
 * the tree: definitions are skipped, and a file that has \begin{document} is
 * checked from that point on. Each construct that is never closed is a
 * candidate. When a candidate holds another one, only the inner one is kept,
 * because that is where the mistake is.
 * @param {import("@lezer/common").Tree} tree
 * @param {string} text
 * @returns {LatexProblem[]}
 */
export function latexProblems(tree, text) {
  /** @type {Candidate[]} */
  const found = [];
  // Argument ranges of definitions. Nodes are visited in source order, so a
  // cursor over the ranges is enough.
  /** @type {[number, number][]} */
  const skips = [];
  let skipAt = 0;
  let documentStart = -1;
  let firstSection = Infinity;

  tree.iterate({
    enter(ref) {
      while (skipAt < skips.length && skips[skipAt][1] <= ref.from) skipAt++;
      if (skipAt < skips.length && skips[skipAt][0] <= ref.from) return false;
      const node = ref.node;
      switch (ref.name) {
        case "Command":
          if (isDefining(node, text)) skips.push(...definitionArguments(node, text));
          return undefined;
        case "SectionName":
          if (firstSection === Infinity) firstSection = ref.from;
          return undefined;
        case "Environment":
        case "MathEnvironment":
        case "InnerEnvironment":
        case "VerbatimEnvironment": {
          const begin = beginTag(node);
          if (!begin) return undefined;
          const envName = tagName(begin, text);
          if (documentStart < 0 && node.name === "Environment" && envName === "document") {
            documentStart = ref.from;
          }
          if (closedBy(node, ["EndEnv"])) return undefined;
          const place = enclosing(node, text);
          if (KNOWN_ENVIRONMENTS.has(envName) && !place.inGroup && !place.unknown) {
            found.push({
              code: "unclosed-environment",
              name: envName,
              from: ref.from,
              to: begin.getChild("CloseBrace")?.to ?? begin.to,
              end: ref.to,
            });
          }
          return undefined;
        }
        case "Group":
        case "MathGroup":
          if (!closedBy(node, ["CloseBrace"]) && !enclosing(node, text).unknown) {
            found.push({ code: "unclosed-brace", from: ref.from, to: ref.from + 1, end: ref.to });
          }
          return undefined;
        case "InlineMath":
        case "DisplayMath": {
          const place = enclosing(node, text);
          if (!closedBy(node, ["DollarClose", "ParenClose", "DisplayDollar", "BracketClose"]) &&
            !place.inGroup && !place.unknown) {
            found.push({ code: "unclosed-math", from: ref.from, to: node.firstChild?.to ?? ref.from + 1, end: ref.to });
          }
          return undefined;
        }
        default:
          return undefined;
      }
    },
  });

  // A file with no \begin{document} is a chapter, unless it is a package or a class.
  if (documentStart < 0) {
    const marker = text.search(PACKAGE_MARKER);
    if (marker >= 0 && marker < firstSection) return [];
  }

  // Only what starts at or after \begin{document} is checked. Candidates come in
  // source order, so a candidate that starts before the next one's end holds it.
  const checked = found.filter((candidate) => documentStart < 0 || candidate.from >= documentStart);
  const problems = [];
  checked.forEach((candidate, i) => {
    const next = checked[i + 1];
    if (next && next.from < candidate.end) return;
    problems.push(candidate);
  });

  return problems
    .sort((a, b) => a.from - b.from)
    .slice(0, MAX_PROBLEMS)
    .map(({ code, from, to, name }) => (name === undefined ? { code, from, to } : { code, from, to, name }));
}
