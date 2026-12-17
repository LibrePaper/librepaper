import { m } from "../paraglide/messages.js";

/** Source editing owns one exact parser range from one immutable base. */
export function createSourceOverlay({ host, readSource, replace, onClose, onDraft = (_record, _reason) => {} }) {
  const dialog = document.createElement("dialog");
  dialog.className = "pmv2-source-overlay";
  dialog.setAttribute("aria-label", m.pm_edit_source());
  const heading = document.createElement("h2");
  heading.textContent = m.pm_edit_source();
  const input = document.createElement("textarea");
  input.className = "pmv2-object-source";
  input.setAttribute("aria-label", m.pm_native_source());
  input.wrap = "soft";
  input.spellcheck = false;
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const actions = document.createElement("div");
  actions.className = "pmv2-source-actions";
  let owner = null, committing = false;
  const retain = () => {
    if (!owner || input.value === owner.expected.replace(/\r\n?/g, "\n")) return;
    const stale = owner.stale || readSource() !== owner.baseSource;
    const record = { engine: "v2", kind: "object", from: owner.from, to: owner.to, baseSource: owner.baseSource,
      originalValue: owner.expected, draft: input.value, stale, reason: stale ? "source-changed" : "dialog-closed",
      selectionStart: input.selectionStart, selectionEnd: input.selectionEnd };
    try { onDraft(record, record.reason); } catch { /* Teardown must still release the dialog. */ }
  };
  input.addEventListener("input", () => { if (owner?.stale) retain(); });
  const close = () => { owner = null; dialog.close(); onClose(); };
  const button = (label, name, action) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.dataset.pmv2Object = name;
    element.addEventListener("click", action);
    actions.append(element);
    return element;
  };
  const submit = text => {
    if (!owner) return;
    if (owner.stale || readSource() !== owner.baseSource || readSource().slice(owner.from, owner.to) !== owner.expected) {
      sourceChanged(readSource());
      return;
    }
    // Textareas normalize CRLF. Retain untouched native line endings and only
    // translate the newly authored middle back to this object's line ending.
    const original = owner.expected.replace(/\r\n?/g, "\n");
    let from = 0, suffix = 0;
    while (from < original.length && from < text.length && original[from] === text[from]) from++;
    while (suffix < original.length - from && suffix < text.length - from &&
      original[original.length - suffix - 1] === text[text.length - suffix - 1]) suffix++;
    const nativeOffset = offset => {
      let at = 0, visible = 0;
      while (visible < offset) {
        at += owner.expected[at] === "\r" && owner.expected[at + 1] === "\n" ? 2 : 1;
        visible++;
      }
      return at;
    };
    const newline = owner.expected.includes("\r\n") ? "\r\n" : owner.expected.includes("\r") ? "\r" : "\n";
    const next = owner.expected.slice(0, nativeOffset(from)) +
      text.slice(from, text.length - suffix).replace(/\n/g, newline) +
      owner.expected.slice(nativeOffset(original.length - suffix));
    let accepted = next === owner.expected;
    if (!accepted) {
      committing = true;
      try { accepted = replace(owner, next); } finally { committing = false; }
    }
    if (accepted) close();
    else { sourceChanged(readSource()); if (!owner.stale) status.textContent = m.pm_source_invalid(); }
  };
  const apply = button(m.pm_apply(), "apply", () => submit(input.value));
  const remove = button(m.common_delete(), "delete", () => submit(""));
  button(m.pm_cancel(), "cancel", close);
  dialog.append(heading, input, status, actions);
  dialog.addEventListener("cancel", event => { event.preventDefault(); retain(); close(); });
  host.append(dialog);
  function sourceChanged(next) {
    if (!owner || committing) return;
    const stale = owner.stale = owner.stale || next !== owner.baseSource;
    apply.disabled = remove.disabled = stale;
    status.textContent = stale ? m.pm_source_outdated() : "";
    if (stale) retain();
  }
  return {
    open(from, to) {
      const baseSource = readSource();
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > baseSource.length) return false;
      owner = { from, to, baseSource, expected: baseSource.slice(from, to), stale: false };
      input.value = owner.expected;
      status.textContent = "";
      apply.disabled = remove.disabled = false;
      if (!dialog.open) dialog.showModal();
      input.focus();
      input.setSelectionRange(0, 0);
      return true;
    },
    resume(record) {
      if (record?.engine !== "v2" || record.kind !== "object" || record.stale || typeof record.draft !== "string" ||
          record.baseSource !== readSource() || record.originalValue !== readSource().slice(record.from, record.to)) return false;
      if (!this.open(record.from, record.to)) return false;
      input.value = record.draft;
      input.setSelectionRange(record.selectionStart ?? input.value.length, record.selectionEnd ?? input.value.length);
      return true;
    },
    sourceChanged,
    destroy() { retain(); dialog.remove(); owner = null; },
  };
}
