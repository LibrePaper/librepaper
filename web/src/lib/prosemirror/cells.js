import { EditorState as CMEditorState } from "@codemirror/state";
import { NodeSelection } from "prosemirror-state";
import { EditorView as CMEditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import DOMPurify from "dompurify";
import { captureEditorContext, createFrameAction } from "./frame-controls.js";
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

/** Match saved outputs by the same real cell parse and matching used by the Reader. */
export async function quartoCellOutputs(source, results, { path = "main.qmd", files = null } = {}) {
  if (!results || typeof source !== "string") return new Map();
  try {
    const { parseQuarto, quartoSidecarSync } = await import("../engines/quarto.js");
    const sidecar = quartoSidecarSync(source, { path, results, files });
    const cells = parseQuarto(source, { path }).cells.filter(cell => cell.path === path);
    const byLine = new Map();
    for (const entry of sidecar.outputs || []) {
      if (entry.path && entry.path !== path) continue;
      byLine.set(entry.line, { html: entry.html, stale: Boolean(entry.stale), path: entry.path || path });
    }
    const outputs = new Map();
    cells.forEach((cell, index) => {
      const entry = byLine.get(cell.startLine + 1);
      if (entry) outputs.set(index, entry);
    });
    return outputs;
  } catch { return new Map(); }
}

function safeOutput(html) {
  return DOMPurify.sanitize(String(html ?? ""), {
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button"],
    FORBID_ATTR: ["onerror", "onclick", "onload"],
  });
}

function bodyEditor(parent, node, view, getPos, readonly) {
  let syncing = false;
  const cm = new CMEditorView({
    parent,
    state: CMEditorState.create({
      doc: node.attrs.body,
      extensions: [
        lineNumbers(),
        CMEditorView.lineWrapping,
        CMEditorState.lineSeparator.of(node.attrs.body.includes("\r\n") ? "\r\n" : "\n"),
        CMEditorView.editable.of(!readonly),
        keymap.of([indentWithTab, ...defaultKeymap]),
        CMEditorView.updateListener.of(update => {
          if (syncing || !update.docChanged || readonly) return;
          const pos = getPos();
          if (typeof pos !== "number") return;
          const current = view.state.doc.nodeAt(pos);
          if (!current || current.type.name !== cellName) return;
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, body: update.state.sliceDoc() })
            .setMeta("quartoCellEdit", { pos, field: "body" }));
        }),
      ],
    }),
  });
  return {
    view: cm,
    sync(next) {
      if (next === cm.state.sliceDoc()) return;
      syncing = true;
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: next } });
      syncing = false;
    },
    destroy() { cm.destroy(); },
  };
}

/** ProseMirror NodeView with an embedded CodeMirror body and separate editable options. @param {any} options */
export function quartoCellNodeView({ node, view, getPos, labels = {}, results = () => null, source = () => "", path = () => "main.qmd", project = () => null, editable = true, openSource = () => {}, registerRefresh = (_refresh) => () => {} }) {
  const hasCaption = node.childCount > 0;
  const dom = document.createElement("div");
  dom.className = "pm-quarto-cell-frame";
  dom.setAttribute("data-language", node.attrs.language);
  const frame = document.createElement("section");
  frame.className = "pm-quarto-cell";
  frame.contentEditable = "false";
  dom.append(frame);

  const meta = document.createElement("header");
  meta.className = "pm-quarto-cell-meta";
  const language = document.createElement("span");
  language.className = "pm-quarto-cell-language";
  language.textContent = node.attrs.language;
  language.setAttribute("aria-label", labels.language || node.attrs.language);
  meta.append(language);

  const headerOptions = document.createElement("input");
  headerOptions.className = "pm-quarto-cell-header-options";
  headerOptions.type = "text";
  headerOptions.value = node.attrs.headerOptions;
  headerOptions.setAttribute("aria-label", labels.cellFenceOptions || labels.cellOptions || "");
  headerOptions.disabled = !editable;
  meta.append(headerOptions);
  const select = () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const context = captureEditorContext(view);
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
    view.focus();
    openSource(context);
  };
  const action = createFrameAction(labels.editSource || "", select);
  action.contentEditable = "false";
  dom.prepend(action);
  frame.append(meta);

  const optionSource = document.createElement("textarea");
  optionSource.className = "pm-quarto-cell-options";
  optionSource.value = node.attrs.optionSource;
  optionSource.rows = Math.max(1, node.attrs.optionSource.split("\n").filter(Boolean).length);
  optionSource.wrap = "soft";
  optionSource.setAttribute("aria-label", labels.cellOptions || "");
  optionSource.disabled = !editable;
  frame.append(optionSource);

  const cmMount = document.createElement("div");
  cmMount.className = "pm-quarto-cell-code";
  cmMount.setAttribute("aria-label", labels.cellSource || node.attrs.language);
  frame.append(cmMount);
  const cm = bodyEditor(cmMount, node, view, getPos, !editable);

  const output = document.createElement("div");
  output.className = "pm-quarto-cell-output";
  output.hidden = true;
  output.setAttribute("aria-label", labels.cellOutput || "");
  frame.append(output);
  const contentDOM = hasCaption ? document.createElement("div") : null;
  if (contentDOM) {
    contentDOM.className = "pm-quarto-cell-caption";
    if (!editable) contentDOM.contentEditable = "false";
    dom.append(contentDOM);
  }
  let outputGeneration = 0;
  let current = node;
  let lastOutputSource = null, lastOutputResults = null, lastOutputRevision = null;

  const refreshOutput = attrs => {
    const saved = results?.();
    const wholeSource = source?.();
    const filePath = path?.() || "main.qmd";
    const revision = labels.resultsRevision?.() ?? null;
    if (wholeSource === lastOutputSource && saved === lastOutputResults && revision === lastOutputRevision) return;
    lastOutputSource = wholeSource;
    lastOutputResults = saved;
    lastOutputRevision = revision;
    const generation = ++outputGeneration;
    output.hidden = true;
    output.replaceChildren();
    if (!saved || !wholeSource) return;
    const projectFiles = project?.()?.texts || null;
    quartoCellOutputs(wholeSource, saved, { path: filePath, files: projectFiles }).then(outputs => {
      if (generation !== outputGeneration) return;
      const chosen = outputs.get(attrs.cellIndex);
      if (!chosen?.html) return;
      const rendered = document.createElement("div");
      rendered.className = `pm-quarto-cell-rendered${chosen.stale ? " pm-quarto-cell-stale" : ""}`;
      rendered.setAttribute("aria-label", chosen.stale ? labels.staleOutput || labels.cellOutput || "" : labels.cellOutput || "");
      rendered.innerHTML = safeOutput(chosen.html);
      output.append(rendered);
      output.hidden = false;
    }).catch(() => {});
  };

  const updateOptions = field => value => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const current = view.state.doc.nodeAt(pos);
    if (!current || current.type.name !== cellName) return;
    const attrs = { ...current.attrs, [field]: value };
    if (field === "headerOptions") attrs.info = `${attrs.language}${value}`;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, attrs)
      .setMeta("quartoCellEdit", { pos, field }));
  };
  headerOptions.addEventListener("input", () => updateOptions("headerOptions")(headerOptions.value));
  optionSource.addEventListener("input", () => updateOptions("optionSource")(optionSource.value));

  const unregisterRefresh = registerRefresh(() => refreshOutput(current.attrs));
  refreshOutput(node.attrs);
  return {
    dom,
    ...(contentDOM ? { contentDOM } : {}),
    update(next) {
      if (next.type.name !== cellName || Boolean(next.childCount) !== hasCaption) return false;
      current = next;
      if (headerOptions.value !== next.attrs.headerOptions) headerOptions.value = next.attrs.headerOptions;
      if (optionSource.value !== next.attrs.optionSource) optionSource.value = next.attrs.optionSource;
      cm.sync(next.attrs.body);
      return true;
    },
    ...(contentDOM ? {
      stopEvent(event) { return !contentDOM.contains(event.target); },
      ignoreMutation(mutation) { return !contentDOM.contains(mutation.target); },
    } : {
      stopEvent(event) { return dom.contains(event.target); },
      ignoreMutation() { return true; },
    }),
    destroy() { outputGeneration++; unregisterRefresh?.(); cm.destroy(); },
  };
}
