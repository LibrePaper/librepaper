// Markdown and Quarto checks for the source editor. They flag a fenced code
// block that never closes, a fenced div that never closes, and YAML that does
// not parse (front matter and the `#|` options of Quarto cells). A false alarm
// is worse than a missed mistake, so a line with a template placeholder is
// never reported: templates write `{{ x }}` where YAML is expected.

import { yamlLanguage } from "@codemirror/lang-yaml";

/** @typedef {import("@lezer/common").SyntaxNode} SyntaxNode */
/** @typedef {{ code: string, from: number, to: number, name?: string }} SourceProblem */

// Nodes whose lines are not Markdown syntax: a `:::` line inside one is content.
const NOT_MARKDOWN = new Set([
  "FencedCode", "CodeBlock", "InlineCode", "Comment", "CommentBlock", "HTMLBlock",
  "DisplayMath", "Frontmatter", "FrontmatterContent",
]);

// Quarto option lines: `#|`, and the same marker in other comment syntaxes.
const OPTION_LINE = /^\s*(#\||\/\/\||--\||%%\|)/;
// Template syntax where YAML is expected. A line with it is never reported.
const TEMPLATE = /\{\{|\{%|<%/;
// A fence line: quote markers, indentation, then colons and whatever follows.
const DIV_LINE = /^[ \t>]*(:{3,})([\s\S]*)$/;

/** The start of the line that holds `pos`. */
function lineStartOf(text, pos) {
  return pos > 0 ? text.lastIndexOf("\n", pos - 1) + 1 : 0;
}

/**
 * Whether a line opens a fence of `ch`, at least `len` long, that could close
 * the block. A closing fence has no info string, so an info string (a letter,
 * or `{` and a letter) marks a new block that the author forgot to close.
 * @param {string} line
 * @param {string} ch
 * @param {number} len
 */
function opensFence(line, ch, len) {
  let i = /^(?:[ \t]*>)*/.exec(line)[0].length;
  const start = i;
  while (line[i] === " ") i++;
  // Four or more spaces make an indented code line, not a fence.
  if (i - start > 3) return false;
  const run = i;
  while (line[i] === ch) i++;
  if (i - run < len) return false;
  while (line[i] === " " || line[i] === "\t") i++;
  return /^(?:[A-Za-z]|\{[A-Za-z])/.test(line.slice(i));
}

/**
 * The opening fence of a block that never closes. A block with one fence mark
 * ran to the end of its container. A block that closes, but holds a line that
 * opens another block, was paired with the next block's close.
 * @param {SyntaxNode} block
 * @param {string} text
 * @returns {SourceProblem | null}
 */
function unclosedFence(block, text) {
  const marks = block.getChildren("CodeMark");
  const open = marks[0];
  if (!open) return null;
  const report = { code: "unclosed-fence", from: open.from, to: open.to };
  if (marks.length < 2) return report;
  const close = lineStartOf(text, marks[marks.length - 1].from);
  const first = text.indexOf("\n", open.to);
  if (first < 0 || first >= close) return null;
  const ch = text[open.from];
  const len = open.to - open.from;
  for (const line of text.slice(first + 1, close).split("\n")) {
    if (opensFence(line, ch, len)) return report;
  }
  return null;
}

/**
 * The first YAML error line of a block of text, as the trimmed range of that
 * line. The error node is often empty, so the whole line is reported. A blank
 * line is skipped backwards, never before `floor`.
 * @param {string} text
 * @param {number} pos the error position
 * @param {number} floor the start of the YAML
 * @returns {SourceProblem | null}
 */
function yamlProblemAt(text, pos, floor) {
  let start = lineStartOf(text, pos);
  while (start >= floor) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end);
    if (line.trim()) {
      if (TEMPLATE.test(line)) return null;
      const lead = line.length - line.trimStart().length;
      return { code: "invalid-yaml", from: start + lead, to: start + line.trimEnd().length };
    }
    if (start === 0) break;
    start = lineStartOf(text, start - 1);
  }
  return null;
}

/**
 * The first YAML error among a Quarto cell's option lines: the run of `#|`
 * lines at the top of the cell, joined into one YAML text.
 * @param {SyntaxNode} block a FencedCode whose info starts with `{`
 * @param {string} text
 * @returns {SourceProblem | null}
 */
function cellProblem(block, text) {
  const marks = block.getChildren("CodeMark");
  const open = marks[0];
  if (!open) return null;
  const first = text.indexOf("\n", open.to);
  if (first < 0) return null;
  // The options end at the closing fence, or at the end of an unclosed block.
  const limit = marks.length > 1 ? lineStartOf(text, marks[marks.length - 1].from) : block.to;
  const options = [];
  for (let pos = first + 1; pos < limit;) {
    let end = text.indexOf("\n", pos);
    if (end < 0) end = text.length;
    const line = text.slice(pos, end);
    const match = OPTION_LINE.exec(line);
    if (!match) break;
    const markerFrom = pos + match[0].length - match[1].length;
    const valueFrom = pos + match[0].length + (line[match[0].length] === " " ? 1 : 0);
    options.push({ from: markerFrom, to: pos + line.trimEnd().length, value: text.slice(valueFrom, end) });
    pos = end + 1;
  }
  if (!options.length) return null;
  let error = -1;
  yamlLanguage.parser.parse(options.map((option) => option.value).join("\n")).iterate({
    enter(node) {
      if (error >= 0) return false;
      if (node.type.isError) error = node.from;
    },
  });
  if (error < 0) return null;
  // Map the error back to its option line: each line is followed by one newline.
  let index = 0, offset = 0;
  while (index < options.length - 1 && error > offset + options[index].value.length) {
    offset += options[index].value.length + 1;
    index++;
  }
  const option = options[index];
  if (TEMPLATE.test(text.slice(option.from, option.to))) return null;
  return { code: "invalid-yaml", from: option.from, to: option.to };
}

/**
 * The first fenced div still open at the end of the file, on its colons. A
 * `:::` line with something after the colons opens a div; one without closes
 * the innermost open div. Lines in skipped nodes are content.
 * @param {string} text
 * @param {Uint8Array} skip 1 at each offset that starts a skipped line
 * @returns {SourceProblem | null}
 */
function unclosedDiv(text, skip) {
  const open = [];
  const end = text.length;
  for (let pos = 0; pos <= end;) {
    let eol = text.indexOf("\n", pos);
    if (eol < 0) eol = end;
    if (!skip[pos]) {
      const line = text.slice(pos, eol);
      const match = DIV_LINE.exec(line);
      if (match) {
        const colons = match[1].length;
        const from = pos + line.length - match[2].length - colons;
        if (match[2].trim()) open.push({ from, to: from + colons });
        else open.pop();
      }
    }
    pos = eol + 1;
  }
  const innermost = open[open.length - 1];
  return innermost ? { code: "unclosed-div", from: innermost.from, to: innermost.to } : null;
}

/**
 * The Markdown and Quarto problems of a file: unclosed fences, unclosed fenced
 * divs and invalid YAML. Only the first fence problem is reported, since the
 * blocks after it are paired wrongly; divs and cell options after it are dropped.
 * @param {import("@lezer/common").Tree} tree the complete tree of the file
 * @param {string} text
 * @returns {SourceProblem[]}
 */
export function markdownProblems(tree, text) {
  if (!tree || typeof text !== "string") return [];
  const skip = new Uint8Array(text.length + 1);
  const fences = [];
  let frontMatter = null;
  let frontError = -1;
  // The YAML of the front matter is a mounted tree, so iterate enters it.
  tree.iterate({
    enter(ref) {
      if (NOT_MARKDOWN.has(ref.name)) skip.fill(1, ref.from, ref.to);
      if (ref.name === "FencedCode") fences.push(ref.node);
      else if (ref.name === "FrontmatterContent") frontMatter = { from: ref.from, to: ref.to };
      else if (ref.type.isError && frontMatter && frontError < 0 && ref.from >= frontMatter.from && ref.from <= frontMatter.to) {
        frontError = ref.from;
      }
    },
  });

  const problems = [];
  if (frontMatter && frontError >= 0) {
    const problem = yamlProblemAt(text, frontError, frontMatter.from);
    if (problem) problems.push(problem);
  }
  for (const block of fences) {
    const info = block.getChild("CodeInfo");
    if (!info || !text.slice(info.from, info.to).startsWith("{")) continue;
    const problem = cellProblem(block, text);
    if (problem) problems.push(problem);
  }

  let fence = null;
  for (const block of fences) {
    fence = unclosedFence(block, text);
    if (fence) break;
  }
  if (fence) {
    // Everything after a mispaired fence is read as the wrong block, so only
    // what comes before it is kept.
    const kept = problems.filter((problem) => problem.from < fence.from);
    kept.push(fence);
    return kept.sort((a, b) => a.from - b.from);
  }
  const div = unclosedDiv(text, skip);
  if (div) problems.push(div);
  return problems.sort((a, b) => a.from - b.from);
}
