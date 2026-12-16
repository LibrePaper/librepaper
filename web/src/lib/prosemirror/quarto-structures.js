import { fingerprint, joinBlocks, nativeNewline } from "./native.js";

const DIV_LABELS = /^(?:thm|lem|cor|prp|def|exm|rem|cnj|proof|fig|tbl)-[\w:.-]+$/i;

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

function opening(line) {
  const match = /^([ \t]*)(:{3,})[ \t]+\{([^{}\r\n]*)\}[ \t]*$/.exec(line);
  if (!match) return null;
  const attrs = match[3];
  /** @type {string[]} */
  const tokens = attrs.match(/(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+)/g) || [];
  if (tokens.join(" ") !== attrs.trim()) return null;
  const classes = tokens.filter(token => token.startsWith(".")).map(token => token.slice(1));
  const ids = tokens.filter(token => token.startsWith("#")).map(token => token.slice(1));
  const conditional = classes.length === 1 && ids.length === 0 &&
    ["content-hidden", "content-visible"].includes(classes[0]) &&
    tokens.every(token => token === `.${classes[0]}` || /^(?:when|unless)-(?:format|profile)=(?:"[\w,-]+"|'[\w,-]+')$/.test(token));
  const labeled = ids.length === 1 && classes.length === 0 && DIV_LABELS.test(ids[0]) && tokens.length === 1;
  if (!conditional && !labeled) return null;
  const prefix = ids[0]?.split("-")[0].toLowerCase();
  const kind = conditional ? classes[0] : prefix === "fig" ? "figure" : prefix === "tbl" ? "table" : "theorem";
  return { fence: match[2], kind, label: ids[0] || "", attrs };
}


export function isQuartoDivOpening(line) {
  return /^[ \t]*:{3,}[ \t]+\{[^{}\r\n]*\}[ \t]*$/.test(line);
}

/** Parse only known, standalone Quarto conditional/theorem divs. Unknown divs stay raw. */
export function parseQuartoDiv(raw, parseBody) {
  const lines = rows(raw);
  const first = lines.findIndex(line => line.text.trim());
  const last = lines.findLastIndex(line => line.text.trim());
  if (first < 0 || last <= first) return null;
  const head = opening(lines[first].text);
  if (!head || !new RegExp(`^[ \\t]*:{${head.fence.length},}[ \\t]*$`).test(lines[last].text)) return null;
  // Nested divs have distinct source ownership and remain atomic until nested mapping exists.
  for (let i = first + 1; i < last; i++) {
    if (/^[ \t]*:{3,}(?:[ \t]+\{|[ \t]*$)/.test(lines[i].text)) return null;
  }
  const bodyStart = lines[first].end;
  const bodyEnd = lines[last].start;
  const body = raw.slice(bodyStart, bodyEnd);
  const leading = body.match(/^\s*/)?.[0] || "";
  const trailing = body.match(/\s*$/)?.[0] || "";
  const inner = body.slice(leading.length, body.length - trailing.length || body.length);
  if (!inner.trim()) return null;
  const content = inner ? parseBody(inner) : [];
  const value = {
    type: "container",
    attrs: {
      raw,
      format: "quarto",
      environment: `quarto-${head.kind}`,
      label: head.label,
      title: head.kind === "theorem" ? head.label : head.kind,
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
  const leading = originalBody.match(/^\s*/)?.[0] || "";
  const trailing = originalBody.match(/\s*$/)?.[0] || "";
  const rendered = value.content?.length
    ? joinBlocks((child, format) => renderBlock(child, format), value.content, "quarto", nativeNewline(raw)).replace(/^(?:\r?\n)+|(?:\r?\n)+$/g, "")
    : "";
  return raw.slice(0, bodyStart) + leading + rendered + trailing + raw.slice(bodyEnd);
}
