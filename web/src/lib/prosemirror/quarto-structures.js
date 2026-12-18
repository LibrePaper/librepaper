import { fingerprint, joinBlocks, nativeNewline } from "../prosemirror-shared/native.js";
import { nativeDivBodyBounds } from "./markdown-native-div.js";
import { emptyDivParagraph, fillEmptyDiv, isEmptyDiv } from "./empty-div.js";
import { isPlainLabel, videosAsObjects } from "./quarto-plain-div.js";

const DIV_LABELS = /^(?:thm|lem|cor|prp|def|exm|exr|rem|cnj|proof|sol|alg|fig|tbl)-[\w:.-]+$/i;
const DIV_CLASSES = new Set([
  "panel-tabset", "columns", "column", "content-hidden", "content-visible",
  "column-margin", "column-body", "column-body-outset", "column-page",
  "column-page-inset", "column-screen", "column-screen-inset", "column-screen-inset-shaded", "notes",
  "incremental", "nonincremental", "fragment", "proof", "callout-note", "callout-tip",
  "callout-important", "callout-warning", "callout-caution",
  "landscape", "r-fit-text", "r-stack",
  "column-body-outset-left", "column-body-outset-right",
  "column-page-left", "column-page-right", "column-page-inset-left", "column-page-inset-right",
  "column-screen-left", "column-screen-right", "column-screen-inset-left", "column-screen-inset-right",
]);
const DIV_ATTRIBUTES = new Set(["layout-ncol", "layout-nrow", "layout-align", "layout-valign", "layout"]);
// The tokenizer also yields broken tokens such as `title="x`, so a card checks each one.
const CARD_TOKEN = /^(?:\.[A-Za-z_-][\w-]*|#[A-Za-z][\w:.-]*|[A-Za-z][\w-]*=(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s"'=]+))$/;
const REVEAL_FRAGMENT_EFFECTS = new Set(["fade-out", "highlight-red", "fade-up"]);

function rows(raw) {
  const out = [];
  let start = 0;
  while (start < raw.length) {
    const at = raw.indexOf("\n", start);
    const end = at < 0 ? raw.length : at + 1;
    out.push({ start, end, text: raw.slice(start, end).replace(/\r?\n$/, "") });
    start = end;
  }
  return out;
}

function markdownOpening(line) {
  const match = /^([ \t]*)(:{3,})[ \t]+(\{[^{}\r\n]*\}|[A-Za-z][\w-]*)[ \t]*$/.exec(line);
  return match ? { fence: match[2], info: match[3] } : null;
}

/** Parse Pandoc-style Markdown fenced divs, including nested fenced divs. */
export function parseMarkdownDiv(raw, parseBody) {
  const lines = rows(raw);
  const first = lines.findIndex(line => line.text.trim());
  const last = lines.findLastIndex(line => line.text.trim());
  if (first < 0 || last <= first) return null;
  const head = markdownOpening(lines[first].text);
  if (!head) return null;
  let nested = 0, close = -1;
  for (let i = first + 1; i <= last; i++) {
    const opening = markdownOpening(lines[i].text);
    if (opening) { nested++; continue; }
    const fence = /^[ \t]*(:{3,})[ \t]*$/.exec(lines[i].text)?.[1];
    if (!fence) continue;
    if (nested) nested--;
    else if (fence.length >= head.fence.length) { close = i; break; }
  }
  if (close !== last) return null;
  const bodyStart = lines[first].end;
  const bodyEnd = lines[close].start;
  const body = raw.slice(bodyStart, bodyEnd);
  const bounds = nativeDivBodyBounds(body);
  const inner = body.slice(bounds.start, bounds.end);
  if (!inner.trim()) return null;
  const info = head.info.replace(/^\{\s*|\s*\}$/g, "");
  const title = info.split(/\s+/).map(part => part.replace(/^[.#]/, "")).filter(Boolean).join(" ");
  const value = {
    type: "container",
    attrs: {
      raw, format: "markdown", environment: "markdown-div", title,
      bodyStart, bodyEnd,
      leading: raw.match(/^\s*/)?.[0] || "",
      trailing: raw.match(/\s*$/)?.[0] || "",
    },
    content: parseBody(inner),
  };
  value.attrs.original = fingerprint(value);
  return value;
}

export function serializeMarkdownDiv(value, renderBlock) {
  const raw = value.attrs?.raw;
  const parsed = raw && parseMarkdownDiv(raw, () => []);
  if (!parsed || value.attrs.environment !== "markdown-div") return raw || "";
  if (value.attrs.original === fingerprint(value)) return raw;
  const linesList = rows(raw);
  const first = linesList.findIndex(line => line.text.trim());
  const last = linesList.findLastIndex(line => line.text.trim());
  const bodyStart = linesList[first].end;
  const bodyEnd = linesList[last].start;
  const originalBody = raw.slice(bodyStart, bodyEnd);
  const { leading, trailing } = nativeDivBodyBounds(originalBody);
  const rendered = value.content?.length
    ? joinBlocks((child, format) => renderBlock(child, format), value.content, "markdown", nativeNewline(raw)).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "")
    : "";
  return raw.slice(0, bodyStart) + leading + rendered + trailing + raw.slice(bodyEnd);
}

function opening(line) {
  const match = /^([ \t]*)(:{3,})[ \t]+\{([^{}\r\n]*)\}[ \t]*$/.exec(line);
  if (!match) return null;
  const attrs = match[3];
  /** @type {string[]} */
  const tokens = attrs.match(/(?:[\w-]+=)?(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|[^\s]+/g) || [];
  if (tokens.join(" ") !== attrs.trim()) return null;
  const classes = tokens.filter(token => token.startsWith(".")).map(token => token.slice(1));
  const ids = tokens.filter(token => token.startsWith("#")).map(token => token.slice(1));
  const conditional = classes.length === 1 && ids.length === 0 &&
    ["content-hidden", "content-visible"].includes(classes[0]) &&
    tokens.every(token => token === `.${classes[0]}` || /^(?:when|unless)-(?:format|profile|meta)=(?:"[\w.,-]+"|'[\w.,-]+')$/.test(token));
  const knownClass = classes.length === 1 && DIV_CLASSES.has(classes[0]);
  const fragmentEffect = classes.length === 2 && ids.length === 0 && classes.includes("fragment") &&
    classes.some(name => REVEAL_FRAGMENT_EFFECTS.has(name)) && tokens.every(token => classes.some(name => token === `.${name}`));
  const layoutValues = new Map();
  const layout = classes.length === 0 && ids.length === 0 && tokens.length > 0 && tokens.every(token => {
    const match = /^([\w-]+)=(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s]+))$/.exec(token);
    if (!match || !DIV_ATTRIBUTES.has(match[1]) || layoutValues.has(match[1])) return false;
    layoutValues.set(match[1], match[2] ?? match[3] ?? match[4]);
    return true;
  }) && validLayoutValues(layoutValues);
  const labeled = ids.length === 1 && DIV_LABELS.test(ids[0]) && tokens.every(token =>
    token === `#${ids[0]}` || /^[\w-]+(?:=(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+))?$/.test(token));
  const card = classes.includes("card") && ids.length <= 1 && tokens.every(token => CARD_TOKEN.test(token));
  const plain = !labeled && isPlainLabel(tokens);
  if (!conditional && !knownClass && !fragmentEffect && !labeled && !layout && !card && !plain) return null;
  const prefix = ids[0]?.split("-")[0].toLowerCase();
  const kind = card ? "card" : fragmentEffect ? "fragment" : conditional ? classes[0] : prefix === "fig" ? "figure" : prefix === "tbl" ? "table" :
    labeled ? "theorem" : layout ? "layout" : plain ? "div" : classes[0];
  const columns = /(?:^|\s)layout-ncol=(?:"([1-8])"|'([1-8])'|([1-8]))(?:\s|$)/.exec(attrs);
  return {
    fence: match[2], kind, label: ids[0] || "", attrs,
    layoutNcol: Number(columns?.[1] || columns?.[2] || columns?.[3]) || null,
    layoutNrow: Number(layoutValues.get("layout-nrow")) || null,
    layoutArray: layoutValues.has("layout") ? parseLayoutArray(layoutValues.get("layout")) : null,
    title: card ? cardTitle(tokens) : "",
  };
}

// The display title of a card: the decoded title attribute, or "" when absent, empty or repeated.
function cardTitle(tokens) {
  const found = tokens.map(token => /^title=(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'=]+))$/.exec(token)).filter(Boolean);
  if (found.length !== 1) return "";
  const [, double, single, bare] = found[0];
  if (bare !== undefined) return bare;
  return (double ?? single).replace(/\\(["'\\])/g, "$1");
}

function parseLayoutArray(value) {
  if (!/^\[\s*\[\s*\d+(?:\s*,\s*\d+){0,3}\s*\](?:\s*,\s*\[\s*\d+(?:\s*,\s*\d+){0,3}\s*\]){0,3}\s*\]$/.test(value)) return null;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 4 ||
        parsed.some(row => !Array.isArray(row) || row.length < 1 || row.some(n => !Number.isInteger(n) || n < 1 || n > 12))) return null;
    const columns = Math.max(...parsed.map(row => row.length));
    if (parsed.some(row => row.some(width => width !== 1)) ||
        parsed.some((row, index) => row.length !== columns && !(index === parsed.length - 1 && row.length === 1))) return null;
    return parsed;
  } catch { return null; }
}

// Weighted widths and negative spacing are native compiler layout instructions.
// Accept them for editable prose; the simple equal-cell preview keeps its own subset.
function percentageLayoutArray(value) {
  try {
    const array = JSON.parse(value);
    return Array.isArray(array) && array.length > 0 && array.length <= 4 &&
      array.every(row => Array.isArray(row) && row.length > 0 && row.length <= 4 &&
        row.every(width => typeof width === "number" && Number.isFinite(width) && width !== 0) &&
        row.some(width => width > 0) && row.reduce((sum, width) => sum + Math.abs(width), 0) === 100);
  } catch { return false; }
}

function validLayoutValues(values) {
  const ncol = values.get("layout-ncol");
  const nrow = values.get("layout-nrow");
  const align = values.get("layout-align");
  const array = values.get("layout");
  const valign = values.get("layout-valign");
  if (ncol !== undefined && !/^[1-8]$/.test(ncol)) return false;
  if (nrow !== undefined && !/^[1-8]$/.test(nrow)) return false;
  if (align !== undefined && !/^(?:left|center|right|default)$/.test(align)) return false;
  if (valign !== undefined && !/^(?:top|center|bottom)$/.test(valign)) return false;
  if (array !== undefined && !parseLayoutArray(array) && !percentageLayoutArray(array)) return false;
  return true;
}


export function isQuartoDivOpening(line) {
  return /^[ \t]*:{3,}[ \t]+\{[^{}\r\n]*\}[ \t]*$/.test(line);
}

/** Parse only known, standalone Quarto conditional/theorem divs. Unknown divs stay raw. */
export function parseQuartoDiv(raw, parseBody) {
  const lines = rows(raw);
  const first = lines.findIndex(line => line.text.trim());
  if (first < 0 || first >= lines.length - 1) return null;
  const head = opening(lines[first].text);
  if (!head) return null;
  const fences = [head.fence.length];
  let last = -1;
  for (let i = first + 1; i < lines.length; i++) {
    const nested = /^[ \t]*(:{3,})[ \t]+\{/.exec(lines[i].text);
    const close = /^[ \t]*(:{3,})[ \t]*$/.exec(lines[i].text);
    if (nested) fences.push(nested[1].length);
    else if (close && close[1].length >= fences.at(-1)) {
      fences.pop();
      if (!fences.length) { last = i; break; }
    }
  }
  if (last < 0 || lines.slice(last + 1).some(line => line.text.trim())) return null;
  const bodyStart = lines[first].end;
  const bodyEnd = lines[last].start;
  const body = raw.slice(bodyStart, bodyEnd);
  const bounds = nativeDivBodyBounds(body);
  const inner = body.slice(bounds.start, bounds.end);
  if (!inner.trim() && !isEmptyDiv(`quarto-${head.kind}`, body)) return null;
  const parsed = inner ? parseBody(inner) : [emptyDivParagraph(body)];
  const content = head.kind === "div" ? videosAsObjects(parsed) : parsed;
  const value = {
    type: "container",
    attrs: {
      raw,
      format: "quarto",
      environment: `quarto-${head.kind}`,
      label: head.label,
      layoutNcol: head.layoutNcol,
      layoutNrow: head.layoutNrow,
      layoutArray: head.layoutArray,
      title: head.kind === "card" ? head.title : head.kind === "theorem" ? head.label : head.kind,
      bodyStart,
      bodyEnd,
      leading: raw.match(/^\s*/)?.[0] || "",
      trailing: raw.match(/\s*$/)?.[0] || "",
    },
    content,
  };
  value.attrs.original = fingerprint(value);
  return value;
}

export function serializeQuartoDiv(value, renderBlock) {
  const raw = value.attrs?.raw;
  const parsed = raw && parseQuartoDiv(raw, () => []);
  if (!parsed || parsed.attrs.environment !== value.attrs.environment || parsed.attrs.label !== value.attrs.label) return raw || "";
  if (value.attrs.original === fingerprint(value)) return raw;
  const linesList = rows(raw);
  const first = linesList.findIndex(line => line.text.trim());
  const last = linesList.findLastIndex(line => line.text.trim());
  const bodyStart = linesList[first].end;
  const bodyEnd = linesList[last].start;
  const originalBody = raw.slice(bodyStart, bodyEnd);
  if (!originalBody.trim()) return raw.slice(0, bodyStart) + fillEmptyDiv(originalBody, value.content || [], renderBlock, nativeNewline(raw)) + raw.slice(bodyEnd);
  const { leading, trailing } = nativeDivBodyBounds(originalBody);
  const rendered = value.content?.length
    ? joinBlocks((child, format) => renderBlock(child, format), value.content, "quarto", nativeNewline(raw)).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "")
    : "";
  return raw.slice(0, bodyStart) + leading + rendered + trailing + raw.slice(bodyEnd);
}
