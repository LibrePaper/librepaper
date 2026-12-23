import { escapeParagraphStart } from "./prosemirror-shared/native.js";
import { escapeInlineText } from "./prosemirror-shared/escapes.js";
import { alternativeStyleDelimiter, styleDelimiter } from "./prosemirror-shared/styles.js";

const marks = ["strong", "em", "subscript", "superscript"];
const htmlMarks = { strong: "strong", em: "em", subscript: "sub", superscript: "sup" };
const formats = new Set(["markdown", "quarto", "latex", "typst", "html"]);
const kinds = new Set(["p", "heading", "bullet", "ordered", "quote", "code", "row"]);
const markdown = format => format === "markdown" || format === "quarto";

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function safeHref(href, format) {
  if (typeof href !== "string" || !/^(?:https?:\/\/|mailto:|#)/i.test(href) ||
      !/^[A-Za-z0-9:/?#@!$&'*+,;=._~%\[\]-]+$/.test(href)) return null;
  // A LaTeX argument is tokenized before hyperref can interpret the URL.
  if (format === "latex" && /[%&$#_~]/.test(href)) return null;
  return href;
}

function linkText(text, href, format) {
  if (format === "html") return `<a href="${escapeHtml(href)}">${text}</a>`;
  if (format === "typst") return `#link("${href}")[${text}]`;
  if (format === "latex") return `\\href{${href}}{${text}}`;
  return `[${text}](<${href}>)`;
}

function markText(text, mark, format, previous = "", following = "") {
  if (format === "html") {
    const tag = htmlMarks[mark];
    return `<${tag}>${text}</${tag}>`;
  }
  const parts = markdown(format) ? /^(\s*)([\s\S]*?)(\s*)$/.exec(text) : null;
  // "_" cannot emphasize inside a word.
  const intraword = parts && (!parts[1] && wordChar.test(previous) || !parts[3] && wordChar.test(following));
  const [open, close] =
    (format === "typst" || markdown(format) && mark === "em" && !intraword
      ? alternativeStyleDelimiter(format, mark)
      : null) ?? styleDelimiter(format, mark);
  if (!parts) return open + text + close;
  const [, leading, content, trailing] = parts;
  return content ? leading + open + content + close + trailing : text;
}

// Source that would join onto its neighbour: a Typst call takes a following
// argument, field or ";", and LaTeX reads "[" after "\\" or "\item" as an option.
const typstContinuation = /^(?:[(\[;]|\.[\p{L}_])/u;
const latexOption = text => /^[[*]/.test(text) ? `{}${text}` : text;
const wordChar = /[\p{L}\p{N}]/u;

/** Guard the two seams of source inserted between `before` and `after`. */
export function clipboardSeams(format, insert, { before = "", after = "" } = {}) {
  if (format === "latex" && /(?:\\\\|\\item)[ \t\r\n]*$/.test(before)) return latexOption(insert);
  if (format === "typst" && /#(?:emph|strong|super|sub|link)\b[^\n]*\]$/.test(insert) && !insert.endsWith("\\]") &&
      typstContinuation.test(after)) return `${insert};`;
  return insert;
}

function inline(runs, format, before = "", after = "") {
  const segments = runs.filter(run => run.text.length).map(run => {
    const text = run.text.replace(/\r\n?|\n/g, " ");
    let escaped = format === "html" ? escapeHtml(text) : escapeInlineText(text, format);
    // "@" after a word is an e-mail address, anywhere else a citation.
    if (markdown(format)) escaped = escaped.replace(/[&!]|(?<![\p{L}\p{N}._+])@/gu, "\\$&");
    if (format === "typst") escaped = escaped.replace(/[<>]/g, "\\$&");
    const href = safeHref(run.href, format);
    const wrappers = marks.filter(mark => run.marks?.includes(mark));
    if (href) wrappers.unshift(href);
    return { escaped, wrappers };
  });
  // `previous` and `following` are the characters around this stretch.
  function render(from, to, depth, previous, following) {
    let result = "", called = false;
    const push = (text, call) => {
      if (called && typstContinuation.test(text)) result += ";";
      result += text;
      called = call;
    };
    for (let at = from; at < to;) {
      const wrapper = segments[at].wrappers[depth];
      if (!wrapper) {
        push(segments[at++].escaped, false);
        continue;
      }
      let end = at + 1;
      while (end < to && segments[end].wrappers[depth] === wrapper) end++;
      const left = result.at(-1) ?? previous, right = segments[end]?.escaped[0] ?? following;
      const text = render(at, end, depth + 1, left, right);
      push(marks.includes(wrapper) ? markText(text, wrapper, format, left, right) : linkText(text, wrapper, format),
        format === "typst");
      at = end;
    }
    if (called && to === segments.length && !depth && typstContinuation.test(after)) result += ";";
    return result;
  }
  return render(0, segments.length, 0, before.at(-1) ?? "", after[0] ?? "");
}

function paragraphText(runs, format, before = "", after = "") {
  const lines = [[]];
  for (const run of runs) {
    const parts = run.text.split(/\r\n?|\n/);
    parts.forEach((text, index) => {
      if (index) lines.push([]);
      lines.at(-1).push({ ...run, text });
    });
  }
  const separator = {
    markdown: "\\\n",
    quarto: "\\\n",
    latex: "\\\\\n",
    typst: " \\\n",
    html: "<br>",
  }[format];
  return lines.map((line, index) => {
    const text = inline(line, format, index ? "" : before, index === lines.length - 1 ? after : "");
    const escaped = escapeParagraphStart(markdown(format) ? text.trimStart() : text, format);
    return index && format === "latex" ? latexOption(escaped) : escaped;
  }).join(separator);
}

function codeBlock(runs, format) {
  const text = runs.map(run => run.text).join("").replace(/\r\n?/g, "\n");
  if (format === "html") return `<pre><code>${escapeHtml(text)}</code></pre>`;
  if (format === "latex") {
    // Keep the payload inside a fixed verbatim environment.
    if (text.includes("\\end{verbatim}")) return null;
    return `\\begin{verbatim}\n${text}\n\\end{verbatim}`;
  }
  let longest = 2;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

function tableBlock(blocks, format) {
  if (blocks.some(block => !block.cells?.length)) return null;
  const rows = blocks.map(block => block.cells.map(runs => inline(runs, format)));
  let width = 0;
  let cells = 0;
  for (const row of rows) {
    width = Math.max(width, row.length);
    cells += row.length;
  }
  // Do not let a single wide row amplify sparse input into a large allocation.
  if (width * rows.length - cells > 10_000) return null;
  const padded = rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? ""));
  if (format === "html") {
    const body = padded.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join("")}</tr>`).join("\n");
    return `<table>\n<tbody>\n${body}\n</tbody>\n</table>`;
  }
  if (format === "typst") {
    const body = padded.map(row => row.map(cell => `[${cell}]`).join(", ")).join(",\n");
    return `#table(columns: ${width},\n${body},\n)`;
  }
  if (format === "latex") {
    const body = padded.map((row, index) => index ? latexOption(row.join(" & ")) : row.join(" & ")).join(" \\\\\n");
    return `\\begin{tabular}{${"l".repeat(width)}}\n${body}\n\\end{tabular}`;
  }
  const [first, ...rest] = padded;
  return [first, Array(width).fill("---"), ...rest].map(row => `| ${row.join(" | ")} |`).join("\n");
}

function listBlock(blocks, format) {
  const lines = [];
  const stack = [];
  const listTag = kind => kind === "ordered"
    ? (format === "html" ? "ol" : "enumerate")
    : (format === "html" ? "ul" : "itemize");
  const closeItem = () => {
    if (format === "html") lines.push("</li>");
  };
  const closeList = () => {
    closeItem();
    const tag = listTag(stack.pop());
    lines.push(format === "html" ? `</${tag}>` : `\\end{${tag}}`);
  };
  const wrapped = format === "html" || format === "latex";
  for (const block of blocks) {
    const level = Math.max(1, Math.min(stack.length + 1, Math.trunc(block.level) || 1));
    const item = inline(block.runs, format);
    if (wrapped) {
      while (stack.length > level) closeList();
      if (stack.length === level) {
        if (stack.at(-1) === block.kind) closeItem();
        else closeList();
      }
      if (stack.length < level) {
        const tag = listTag(block.kind);
        stack.push(block.kind);
        lines.push(format === "html" ? `<${tag}>` : `\\begin{${tag}}`);
      }
      lines.push(format === "html" ? `<li>${item}` : `\\item ${latexOption(item)}`);
    } else {
      const prefix = block.kind === "bullet" ? "- " : format === "typst" ? "+ " : "1. ";
      stack.length = level;
      lines.push(" ".repeat((level - 1) * (format === "typst" ? 2 : 4)) +
        prefix + escapeParagraphStart(item, format));
    }
  }
  if (wrapped) while (stack.length) closeList();
  return lines.join("\n").replaceAll("\n</li>", "</li>");
}

function proseBlock(block, format) {
  if (block.kind === "p") {
    const paragraph = paragraphText(block.runs, format);
    return format === "html" ? `<p>${paragraph}</p>` : paragraph;
  }
  const text = inline(block.runs, format);
  if (block.kind === "heading") {
    const level = Math.max(1, Math.min(6, Math.trunc(block.level) || 1));
    if (format === "html") return `<h${level}>${text}</h${level}>`;
    if (format === "latex") {
      const command = ["section", "subsection", "subsubsection", "paragraph", "subparagraph"][Math.min(level, 5) - 1];
      return `\\${command}{${text}}`;
    }
    return `${(format === "typst" ? "=" : "#").repeat(level)} ${text}`;
  }
  if (format === "html") return `<blockquote><p>${text}</p></blockquote>`;
  if (format === "latex") return `\\begin{quote}\n${text}\n\\end{quote}`;
  if (format === "typst") return `#quote(block: true)[${text}]`;
  return `> ${escapeParagraphStart(text, format)}`;
}

/**
 * Serialize supported clipboard blocks as source suitable for the insertion context.
 * `before` and `after` are the source around the insertion point.
 */
export function clipboardSource(format, blocks, { whole = false, before = "", after = "" } = {}) {
  if (!formats.has(format) || !blocks?.length || blocks.some(block => !kinds.has(block.kind))) return null;
  if (!whole) {
    if (blocks.length !== 1 || blocks[0].kind === "row" || blocks[0].kind === "code") return null;
    if (blocks[0].kind === "p" && blocks[0].runs.some(run => /[\r\n]/.test(run.text))) {
      return clipboardSeams(format, paragraphText(blocks[0].runs, format, before, after), { before });
    }
    const text = inline(blocks[0].runs, format, before, after);
    return clipboardSeams(format, escapeParagraphStart(text, format), { before });
  }
  const result = [];
  for (let at = 0; at < blocks.length;) {
    const block = blocks[at++];
    let part;
    if (block.kind === "row" || block.kind === "bullet" || block.kind === "ordered") {
      const from = at - 1;
      while (at < blocks.length) {
        const next = blocks[at];
        const sameGroup = block.kind === "row"
          ? next.kind === "row" && block.table === next.table
          : next.kind === "bullet" || next.kind === "ordered";
        if (!sameGroup) break;
        at++;
      }
      const group = blocks.slice(from, at);
      part = block.kind === "row" ? tableBlock(group, format) : listBlock(group, format);
    } else {
      part = block.kind === "code" ? codeBlock(block.runs, format) : proseBlock(block, format);
    }
    if (part == null) return null;
    result.push(part);
  }
  return result.join("\n\n");
}
