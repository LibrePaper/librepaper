import { changedMiddle } from "./graphemes.js";
import { m } from "../paraglide/messages.js";

/** Source editing owns one exact parser range from one immutable base. */
export function createSourceOverlay({ host, readSource, replace, onClose, writeCut = null, onDraft = (_record, _reason) => {} }) {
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
  const nativeFit = CSS.supports("field-sizing", "content");
  function fitInput() {
    if (!dialog.open) return;
    dialog.classList.toggle("pmv2-source-overlay--compact", input.value.length <= 80 && !input.value.includes("\n"));
    // Older webviews lack field-sizing. A manual resize sets an inline height
    // and takes precedence until the next opening.
    if (nativeFit || input.style.height) return;
    const scroll = input.scrollTop;
    input.style.removeProperty("--source-height");
    input.style.setProperty("--source-height", `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`);
    input.scrollTop = scroll;
  }
  input.addEventListener("input", fitInput);
  if (!nativeFit) window.addEventListener("resize", fitInput);
  const retain = () => {
    if (!owner || input.value === owner.expected.replace(/\r\n?/g, "\n")) return;
    const stale = owner.stale || readSource() !== owner.baseSource;
    const record = { engine: "v2", kind: "object", from: owner.from, to: owner.to, baseSource: owner.baseSource,
      originalValue: owner.expected, draft: input.value, stale, reason: stale ? "source-changed" : "dialog-closed",
      selectionStart: input.selectionStart, selectionEnd: input.selectionEnd };
    try { onDraft(record, record.reason); } catch { /* Teardown must still release the dialog. */ }
  };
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
    const change = changedMiddle(original, text);
    const nativeOffset = offset => {
      let at = 0, visible = 0;
      while (visible < offset) {
        at += owner.expected[at] === "\r" && owner.expected[at + 1] === "\n" ? 2 : 1;
        visible++;
      }
      return at;
    };
    const newline = owner.expected.includes("\r\n") ? "\r\n" : owner.expected.includes("\r") ? "\r" : "\n";
    const start = nativeOffset(change.from), end = nativeOffset(change.to);
    const insert = change.insert.replace(/\n/g, newline);
    let accepted = start === end && !insert;
    if (!accepted) {
      committing = true;
      try { accepted = replace(owner, { from: owner.from + start, to: owner.from + end, expected: owner.expected.slice(start, end), insert }); } finally { committing = false; }
    }
    if (accepted) close();
    else { sourceChanged(readSource()); if (!owner.stale) status.textContent = m.pm_source_invalid(); }
  };
  const apply = button(m.pm_apply(), "apply", () => submit(input.value));
  const remove = button(m.common_delete(), "delete", () => submit(""));
  const cut = writeCut && button(m.common_cut(), "cut", async () => {
    const target = owner;
    if (!target || target.stale || readSource() !== target.baseSource || cut.disabled || cut.hidden) return;
    const original = target.expected.replace(/\r\n?/g, "\n");
    if (input.value !== original) { status.textContent = m.pm_source_invalid(); return; }
    cut.disabled = true;
    try { await writeCut(target.expected, target.block); }
    catch {
      if (owner === target && !target.stale) {
        cut.disabled = false;
        status.textContent = m.pm_copy_native_failed();
      }
      return;
    }
    if (owner === target && !target.stale) {
      if (input.value === original) submit("");
      if (owner === target && !target.stale) cut.disabled = false;
    }
  });
  const cancel = button(m.pm_cancel(), "cancel", () => { if (owner?.stale) retain(); close(); });
  dialog.append(heading, input, status, actions);
  dialog.addEventListener("cancel", event => { event.preventDefault(); retain(); close(); });
  host.append(dialog);
  function sourceChanged(next) {
    if (!owner || committing) return;
    const stale = owner.stale = owner.stale || next !== owner.baseSource;
    apply.disabled = remove.disabled = stale;
    if (cut && stale) cut.disabled = true;
    status.textContent = stale ? m.overlay_source_changed() : "";
    cancel.textContent = stale ? m.common_close() : m.pm_cancel();
  }
  return {
    open(from, to, block = null) {
      const baseSource = readSource();
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > baseSource.length) return false;
      owner = { from, to, baseSource, expected: baseSource.slice(from, to), stale: false, block };
      if (cut) {
        cut.hidden = block === null || (!block && /[\r\n]/.test(owner.expected));
        cut.disabled = false;
      }
      input.style.removeProperty("height");
      input.value = owner.expected;
      status.textContent = "";
      apply.disabled = remove.disabled = false;
      cancel.textContent = m.pm_cancel();
      if (!dialog.open) dialog.showModal();
      fitInput();
      input.focus();
      input.setSelectionRange(0, 0);
      return true;
    },
    resume(record) {
      if (record?.engine !== "v2" || record.kind !== "object" || record.stale || typeof record.draft !== "string" ||
          record.baseSource !== readSource() || record.originalValue !== readSource().slice(record.from, record.to)) return false;
      if (!this.open(record.from, record.to)) return false;
      input.value = record.draft;
      fitInput();
      input.setSelectionRange(record.selectionStart ?? input.value.length, record.selectionEnd ?? input.value.length);
      return true;
    },
    sourceChanged,
    destroy() { retain(); window.removeEventListener("resize", fitInput); dialog.remove(); owner = null; },
  };
}
