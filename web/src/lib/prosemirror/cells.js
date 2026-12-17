import { quartoVisibleTextFields, replaceQuartoVisibleText } from "./quarto-caption.js";

const cellName = "quarto_cell";
const emptyAttrs = {
  raw: { default: "" },
  language: { default: "" },
  info: { default: "" },
  headerOptions: { default: "" },
  optionSource: { default: "" },
  body: { default: "" },
  headerOptionsFrom: { default: 0 },
  headerOptionsTo: { default: 0 },
  optionsFrom: { default: 0 },
  optionsTo: { default: 0 },
  bodyFrom: { default: 0 },
  bodyTo: { default: 0 },
  format: { default: "quarto" },
  cellIndex: { default: 0 },
  startLine: { default: 1 },
  label: { default: "" },
};

/** @type {import("prosemirror-model").NodeSpec} */
export const quartoCellNodeSpec = {
  group: "block",
  content: "paragraph*",
  atom: true,
  selectable: true,
  attrs: emptyAttrs,
  toDOM(node) { return /** @type {import("prosemirror-model").DOMOutputSpec} */ (["div", { class: "pm-quarto-cell", "data-language": node.attrs.language }]); },
};

function lines(raw) {
  const result = [];
  let from = 0;
  while (from < raw.length) {
    const newline = raw.indexOf("\n", from);
    const to = newline < 0 ? raw.length : newline + 1;
    result.push({ from, to, text: raw.slice(from, to) });
    from = to;
  }
  return result;
}

const optionLine = line => /^[ \t]*(?:#\||\/\/\||%%\|)(?:[ \t].*)?(?:\r?\n)?$/.test(line);

/** Parse a closed executable Quarto fence while retaining every source byte. */
export function parseQuartoCell(raw, { cellIndex = 0, startLine = 1 } = {}) {
  if (typeof raw !== "string") return null;
  const rows = lines(raw);
  if (rows.length < 2) return null;
  const open = rows[0];
  const match = /^( {0,3})(`{3,}|~{3,})[ \t]*\{([A-Za-z][A-Za-z0-9_-]*)([^{}]*)(\})[ \t]*(?:\r?\n)$/.exec(open.text);
  if (!match) return null;
  const fence = match[2];
  let closeIndex = -1;
  for (let index = 1; index < rows.length; index++) {
    const line = rows[index].text.replace(/\r?\n$/, "");
    if (new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \t]*$`).test(line)) {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex < 0 || rows.slice(closeIndex + 1).some(row => row.text.trim())) return null;

  const language = match[3];
  const headerOptions = match[4];
  const infoStart = match[1].length + fence.length + open.text.slice(match[1].length + fence.length).search(/\{/);
  const languageEnd = infoStart + 1 + language.length;
  const headerOptionsFrom = languageEnd;
  const headerOptionsTo = headerOptionsFrom + headerOptions.length;
  let optionsTo = open.to;
  let optionCount = 0;
  while (1 + optionCount < closeIndex && optionLine(rows[1 + optionCount].text)) {
    optionsTo = rows[1 + optionCount].to;
    optionCount++;
  }
  const optionSource = raw.slice(open.to, optionsTo);
  const bodyFrom = optionsTo;
  const bodyTo = rows[closeIndex].from;
  const body = raw.slice(bodyFrom, bodyTo);
  const label = /(?:^|[, \t])label\s*=\s*["']?([^,"' \t}]+)/.exec(headerOptions)?.[1] ||
    /^\s*#\|\s*label\s*:\s*["']?([^\r\n"']+)/m.exec(optionSource)?.[1]?.trim() || "";
  const textFields = quartoVisibleTextFields(raw);
  return {
    type: cellName,
    attrs: {
      raw,
      language,
      info: language + headerOptions,
      headerOptions,
      optionSource,
      body,
      headerOptionsFrom,
      headerOptionsTo,
      optionsFrom: open.to,
      optionsTo,
      bodyFrom,
      bodyTo,
      format: "quarto",
      cellIndex,
      startLine,
      label,
    },
    content: textFields.map(field => ({ type: "paragraph", attrs: { raw: field.value, format: "quarto", ...(field.kind === "fig-alt" ? { layoutLabel: "fig-alt" } : {}) }, content: field.value ? [{ type: "text", text: field.value }] : [] })),
  };
}

/** Rebuild the original fence, replacing only fields changed by the user. */
export function renderQuartoCell(value) {
  const attrs = value?.attrs || value || {};
  const raw = String(attrs.raw ?? "");
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const optionSource = String(attrs.optionSource ?? "");
  const headerOptions = String(attrs.headerOptions ?? "");
  const body = String(attrs.body ?? "");
  const textFields = quartoVisibleTextFields(raw);
  const children = value?.content?.content ?? value?.content ?? [];
  const textValues = children.map(child => child.textContent ?? (child.content || []).map(item => item.text || "").join(""));
  const parsed = parseQuartoCell(raw, { cellIndex: attrs.cellIndex, startLine: attrs.startLine });
  if (!parsed || parsed.attrs.headerOptionsFrom !== attrs.headerOptionsFrom || parsed.attrs.headerOptionsTo !== attrs.headerOptionsTo ||
      parsed.attrs.optionsFrom !== attrs.optionsFrom || parsed.attrs.optionsTo !== attrs.optionsTo ||
      parsed.attrs.bodyFrom !== attrs.bodyFrom || parsed.attrs.bodyTo !== attrs.bodyTo ||
      raw.slice(attrs.headerOptionsFrom, attrs.headerOptionsTo) !== parsed.attrs.headerOptions ||
      raw.slice(attrs.optionsFrom, attrs.optionsTo) !== parsed.attrs.optionSource || raw.slice(attrs.bodyFrom, attrs.bodyTo) !== parsed.attrs.body) return raw;
  const separatedOptions = optionSource && !/(?:\r?\n)$/.test(optionSource) ? optionSource + newline : optionSource;
  const separatedBody = body && !/(?:\r?\n)$/.test(body) ? body + newline : body;
  const edits = [
    [attrs.headerOptionsFrom, attrs.headerOptionsTo, headerOptions],
    [attrs.optionsFrom, attrs.optionsTo, separatedOptions],
    [attrs.bodyFrom, attrs.bodyTo, separatedBody],
  ].filter(([from, to, insert]) => Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= to && to <= raw.length && typeof insert === "string")
    .sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  let output = raw;
  for (const [from, to, insert] of edits) {
    output = output.slice(0, from) + insert + output.slice(to);
  }
  if (textFields.length && textValues.length === textFields.length && textFields.some((field, index) => textValues[index] !== field.value)) {
    const nextFields = quartoVisibleTextFields(output);
    if (nextFields.length === textFields.length && nextFields.every((field, index) => field.kind === textFields[index].kind)) {
      const values = nextFields.map((field, index) => textValues[index] !== textFields[index].value ? textValues[index] : field.value);
      output = replaceQuartoVisibleText(output, nextFields, values) ?? output;
    }
  }
  return output;
}

/** A guarded native splice for an already-owned cell body range. */
export function replaceQuartoCellBody(source, { from, to, expected = null }, body) {
  if (typeof source !== "string" || typeof body !== "string" || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from > to || to > source.length) return null;
  if (expected != null && source.slice(from, to) !== expected) return null;
  const separator = source.includes("\r\n") ? "\r\n" : "\n";
  const safeBody = body && !/(?:\r?\n)$/.test(body) ? body + separator : body;
  return { from, to, insert: safeBody, expected: source.slice(from, to) };
}

/** Exact native range for a cell block, when its source start is already mapped. */
export function quartoCellSourceRange(value, from) {
  const raw = value?.attrs?.raw ?? value?.raw;
  if (typeof raw !== "string" || !Number.isInteger(from) || from < 0) return null;
  return { from, to: from + raw.length, expected: raw };
}
