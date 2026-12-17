import { m } from "../../web/src/lib/paraglide/messages.js";
import { createEditor } from "../../web/src/lib/prosemirror/editor.js";
import { createTrialHistory } from "./trial-history.js";
import { samples } from "./samples.js";

const $ = selector => document.querySelector(selector);
const labels = {
  prototype: m.pm_prototype(), open: m.pm_open(), download: m.pm_download(), reset: m.pm_reset(),
  format: m.pm_format(), undo: m.pm_undo(), redo: m.pm_redo(), bold: m.pm_bold(), italic: m.pm_italic(),
  heading1: m.pm_heading1(), heading2: m.pm_heading2(), heading3: m.pm_heading3(), paragraph: m.pm_paragraph(), bullet: m.pm_bullet(),
  ordered: m.pm_ordered(), math: m.pm_math(), source: m.pm_source(), nativeSource: m.pm_native_source(),
  sourceNote: m.pm_source_note(), apply: m.pm_apply(), discard: m.pm_discard(), close: m.pm_close(),
  formatting: m.pm_formatting(), document: m.pm_document(), editMath: m.pm_edit_math(),
  applyChanges: m.pm_apply(), cancel: m.pm_cancel(), editCitation: m.pm_edit_citation(),
  editSource: m.pm_edit_source(), figure: m.pm_figure(),
};
const storageKey = "librepaper-prosemirror-trial-v1";
const readSaved = () => {
  try { return JSON.parse(localStorage.getItem(storageKey) || "{}"); } catch { return {}; }
};
const saved = readSaved();
const drafts = { ...saved.drafts };
const inspectorDrafts = { ...saved.inspectorDrafts };
const fileNames = { ...saved.fileNames };
let format = saved.format === "typst" ? "typst" : "latex";
let editor;
let history;
let toastTimer;
let inspectorBase = "";
let activeName = fileNames[format] ?? samples[format].name;

const $format = $("#format-select");
const $source = $("#source-editor");
const $panel = $("#source-panel");
const $toggle = $("#source-toggle");
const $toast = $("#toast");
const $saveStatus = $("#save-status");
const editorHost = $("#visual-editor");

function currentSource() { return editor?.getSource() ?? drafts[format] ?? samples[format].source; }
function textareaText(source) { return source.replace(/\r\n?/g, "\n"); }
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify({ format, drafts, inspectorDrafts, fileNames })); return true; } catch { return false; }
}
function sourceFor(nextFormat) { return drafts[nextFormat] ?? samples[nextFormat].source; }
function setStatus(text) { $saveStatus.textContent = text; }
function showToast(text) {
  $toast.textContent = text;
  $toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove("visible"), 3600);
}
function updateName() {
  $("#file-name").textContent = activeName;
  $("#source-title").textContent = activeName;
  document.title = `${activeName} · LibrePaper`;
}
function sourceChanged(next) {
  drafts[format] = next;
  if ($panel.hidden || $source.value === inspectorBase) {
    inspectorBase = textareaText(next);
    $source.value = inspectorBase;
    inspectorDrafts[format] = next;
    updateSourceDraftState();
  }
  setStatus(persist() ? m.pm_saved() : m.pm_local_draft());
}
function moveHistory(direction) {
  if (!$panel.hidden && $source.value !== inspectorBase) return;
  const restored = history.peek(direction);
  if (!restored) return;
  try {
    editor.setSource(restored.source);
    if (editor.getSource() !== restored.source) return;
  } catch { return; }
  history.move(direction);
  editor.selectSource(restored.selection.anchor, restored.selection.head);
  sourceChanged(restored.source);
}
function renderEditor() {
  editor?.destroy();
  editor = null;
  $(".paper-scroll").scrollTop = 0;
  const source = sourceFor(format);
  drafts[format] = source;
  history = createTrialHistory(source);
  editor = createEditor(editorHost, {
    source, format, labels,
    onChange(plan) {
      if (!history.commit(plan)) return false;
      sourceChanged(plan.source);
      return true;
    },
    onUndo: () => moveHistory("undo"),
    onRedo: () => moveHistory("redo"),
    onSelect(selection) {
      history.selection(editor?.getSourceSelection());
      document.querySelectorAll(".format-toolbar [data-command]").forEach(button => {
        const selected = (button.dataset.command === "h1" && selection.level === 1) ||
          (button.dataset.command === "h2" && selection.level === 2) ||
          (button.dataset.command === "h3" && selection.level === 3) ||
          (button.dataset.command === "bold" && selection.strong) ||
          (button.dataset.command === "italic" && selection.em);
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
      });
    },
  });
  setStatus(m.pm_local_draft());
  updateName();
  persist();
}
function updateSourceDraftState() {
  const draft = $source.value;
  const changed = draft !== inspectorBase;
  const conflict = inspectorBase !== textareaText(currentSource()) && changed;
  $("#source-foot-note").textContent = conflict ? m.pm_source_outdated() : changed ? m.pm_source_unsaved() : m.pm_source_unchanged();
  $("#apply-source").disabled = !changed;
  $("#discard-source").disabled = !changed;
  $source.classList.toggle("is-dirty", changed);
  $source.classList.toggle("is-outdated", conflict);
  editorHost.inert = changed;
  $(".format-toolbar").inert = changed;
  $("#download").disabled = changed;
}
function openInspector() {
  inspectorBase = textareaText(currentSource());
  const saved = inspectorDrafts[format];
  $source.value = textareaText(saved && textareaText(saved) !== inspectorBase ? saved : inspectorBase);
  $("#source-panel").hidden = false;
  $toggle.setAttribute("aria-expanded", "true");
  $toggle.classList.add("is-selected");
  updateSourceDraftState();
  $source.focus();
}
function closeInspector() {
  inspectorDrafts[format] = $source.value;
  persist();
  $panel.hidden = true;
  $toggle.setAttribute("aria-expanded", "false");
  $toggle.classList.remove("is-selected");
  editor?.focus();
}
function switchFormat(nextFormat, { source, name } = {}) {
  if (editor) drafts[format] = currentSource();
  format = nextFormat;
  if (source !== undefined) drafts[format] = source;
  if (name) fileNames[format] = name;
  activeName = fileNames[format] ?? samples[format].name;
  $format.value = format;
  renderEditor();
  if (!$panel.hidden) {
    inspectorBase = textareaText(currentSource());
    $source.value = textareaText(inspectorDrafts[format] ?? inspectorBase);
    updateSourceDraftState();
  }
}

$("[data-label='prototype']").textContent = labels.prototype;
$("[data-label='format']").textContent = labels.format;
$("[data-label='nativeSource']").textContent = labels.nativeSource;
$("[data-label='sourceNote']").textContent = labels.sourceNote;
$(".document-shell").setAttribute("aria-label", m.pm_document());
$(".format-toolbar").setAttribute("aria-label", labels.formatting);
$("#format-select").setAttribute("aria-label", labels.format);
$("#source-panel").setAttribute("aria-label", labels.nativeSource);
$("#source-editor").setAttribute("aria-label", labels.nativeSource);
$("#close-source").setAttribute("aria-label", labels.close);
$("#open-file").textContent = labels.open;
$("#download").textContent = labels.download;
$("#reset").textContent = labels.reset;
$("#source-toggle").textContent = labels.source;
$("#close-source").title = labels.close;
$("#discard-source").textContent = labels.discard;
$("#apply-source").textContent = labels.apply;
for (const button of document.querySelectorAll(".format-toolbar [data-command]")) {
  const label = labels[button.dataset.label];
  button.title = label;
  button.setAttribute("aria-label", label);
  if (button.dataset.command === "undo" || button.dataset.command === "redo") button.textContent = label;
}

$format.value = format;
renderEditor();
if (inspectorDrafts[format] != null && textareaText(inspectorDrafts[format]) !== textareaText(currentSource())) openInspector();

$(".format-toolbar").addEventListener("click", event => {
  const button = event.target.closest("[data-command]");
  if (!button || button.disabled) return;
  editor.command(button.dataset.command);
  editor.focus();
});
$format.addEventListener("change", () => {
  if (!$panel.hidden && $source.value !== inspectorBase) {
    $format.value = format;
    showToast(m.pm_resolve_source_first());
    return;
  }
  switchFormat($format.value);
});
$("#source-toggle").addEventListener("click", () => {
  if (!$panel.hidden && $source.value !== inspectorBase) { showToast(m.pm_resolve_source_first()); return; }
  $panel.hidden ? openInspector() : closeInspector();
});
$("#close-source").addEventListener("click", () => {
  if ($source.value !== inspectorBase) { showToast(m.pm_resolve_source_first()); return; }
  closeInspector();
});
$source.addEventListener("input", () => {
  inspectorDrafts[format] = $source.value === inspectorBase ? null : $source.value;
  persist();
  updateSourceDraftState();
});
$("#discard-source").addEventListener("click", () => {
  inspectorBase = textareaText(currentSource());
  $source.value = inspectorBase;
  inspectorDrafts[format] = inspectorBase;
  persist();
  updateSourceDraftState();
  $source.focus();
});
$("#apply-source").addEventListener("click", () => {
  const current = currentSource();
  const next = current.includes("\r\n") ? $source.value.replace(/\r?\n/g, "\r\n") : $source.value;
  try {
    if (inspectorBase !== textareaText(history.source)) { showToast(m.pm_source_outdated()); return; }
    const plan = { baseSource: current, source: next, isolateUndo: true,
      changes: [{ from: 0, to: current.length, expected: current, insert: next }] };
    if (!history.canCommit(plan)) { showToast(m.pm_source_outdated()); return; }
    editor.setSource(next);
    if (editor.getSource() !== next) { showToast(m.pm_source_invalid()); return; }
    // Only a successfully installed source joins host history. setSource can
    // defer during composition; its undefined return is not an acknowledgement.
    if (!history.commit(plan)) { showToast(m.pm_source_outdated()); return; }
    drafts[format] = next;
    inspectorDrafts[format] = next;
    inspectorBase = textareaText(next);
    persist();
    setStatus(m.pm_saved());
    updateSourceDraftState();
    showToast(m.pm_source_applied());
  } catch {
    showToast(m.pm_source_invalid());
  }
});
$("#open-file").addEventListener("click", () => {
  if (!$panel.hidden && $source.value !== inspectorBase) { showToast(m.pm_resolve_source_first()); return; }
  $("#file-input").click();
});
$("#file-input").addEventListener("change", async event => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  if (!$panel.hidden && $source.value !== inspectorBase) { showToast(m.pm_resolve_source_first()); return; }
  const ext = file.name.toLowerCase().split(".").pop();
  if (ext !== "tex" && ext !== "typ") { showToast(m.pm_file_unsupported()); return; }
  const text = await file.text();
  switchFormat(ext === "tex" ? "latex" : "typst", { source: text, name: file.name });
  drafts[format] = text;
  inspectorDrafts[format] = text;
  persist();
  if (!$panel.hidden) { inspectorBase = textareaText(text); $source.value = inspectorBase; updateSourceDraftState(); }
  showToast(m.pm_file_opened());
});
$("#download").addEventListener("click", () => {
  const blob = new Blob([currentSource()], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = activeName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("#reset").addEventListener("click", () => {
  if (!$panel.hidden && $source.value !== inspectorBase) { showToast(m.pm_reset_blocked()); return; }
  if (!window.confirm(m.pm_reset_confirm())) return;
  drafts[format] = samples[format].source;
  inspectorDrafts[format] = samples[format].source;
  activeName = samples[format].name;
  fileNames[format] = activeName;
  renderEditor();
  if (!$panel.hidden) { inspectorBase = textareaText(currentSource()); $source.value = inspectorBase; updateSourceDraftState(); }
  showToast(m.pm_reset_done());
});
