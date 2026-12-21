import { authoredBody } from "./html-elements.js";

const encoder = new TextEncoder();

function childAtPath(body, path) {
  let node = body;
  for (const index of path ?? []) {
    if (!Number.isInteger(index) || index < 0 || !node?.childNodes?.[index]) return null;
    node = node.childNodes[index];
  }
  return node;
}

function sourceLines(text) {
  const lines = new Map();
  let start = 0, line = 1;
  for (const value of text.split("\n")) {
    const end = start + encoder.encode(value).length;
    lines.set(start, { line: line++, text: value, end });
    start = end + 1;
  }
  return lines;
}

function hasClass(node, name) {
  return node.attrs?.some(attr => attr.name === "class" && attr.value.split(/\s+/).includes(name));
}

/** Annotate only unambiguous full-line literal LaTeX paragraphs. */
export function annotateLatexPreview(page, texts) {
  const html = page?.html;
  const map = page?.map;
  if (typeof html !== "string" || !Array.isArray(map?.nodes) || !map.nodes.length || !Array.isArray(map.files) || !Array.isArray(page.sources) || !texts) return html;
  const body = authoredBody(html);
  if (!body) return html;
  const lineCache = new Map();
  const edits = [];
  for (const row of map.nodes) {
    const textNode = row?.root === "body" && Array.isArray(row.path) ? childAtPath(body, row.path) : null;
    const parent = textNode?.parentNode;
    if (textNode?.nodeName !== "#text" || parent?.tagName !== "p" || !hasClass(parent, "ltx_p") ||
        parent.childNodes?.length !== 1 || textNode.value !== row.text ||
        parent.attrs?.some(attr => attr.name === "data-sourcepos") || !Array.isArray(row.runs) || row.runs.length !== 1) continue;
    const run = row.runs[0];
    if (run?.origin !== "literal" || run.invocation != null || !run.source || !Array.isArray(run.source.range) ||
        !Array.isArray(run.output) || run.output[0] !== 0) continue;
    const file = map.files[run.source.file];
    if (typeof file !== "string" || typeof texts[file] !== "string") continue;
    const tag = page.sources.indexOf(file);
    if (tag < 0) continue;
    if (!lineCache.has(file)) lineCache.set(file, sourceLines(texts[file]));
    const [from, to] = run.source.range;
    const record = lineCache.get(file).get(from);
    if (!record || record.end !== to || record.text !== row.text || run.output[1] !== to - from) continue;
    const location = parent.sourceCodeLocation?.startTag;
    if (!location) continue;
    const at = location.endOffset - 1;
    const position = `${tag}:${record.line}:1-${tag}:${record.line}:${[...record.text].length + 1}`;
    edits.push({ at, value: ` data-sourcepos="${position}"` });
  }
  edits.sort((left, right) => left.at - right.at);
  let output = "", cursor = 0;
  for (const edit of edits) {
    output += html.slice(cursor, edit.at) + edit.value;
    cursor = edit.at;
  }
  return output + html.slice(cursor);
}
