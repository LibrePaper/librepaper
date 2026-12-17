import { EditorState as CMEditorState } from "@codemirror/state";
import { NodeSelection } from "prosemirror-state";
import { EditorView as CMEditorView, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import DOMPurify from "dompurify";
import { captureEditorContext, createFrameAction } from "./frame-controls.js";

const cellName = "quarto_cell";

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
