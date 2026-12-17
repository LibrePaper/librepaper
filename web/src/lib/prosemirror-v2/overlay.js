import { m } from "../paraglide/messages.js";

/** Source editing owns one exact parser range from one immutable base. */
export function createSourceOverlay({ host, readSource, replace, onClose }) {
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
  let owner = null;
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
    if (readSource() !== owner.baseSource || readSource().slice(owner.from, owner.to) !== owner.expected) {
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
    if (next === owner.expected || replace(owner, next)) close();
    else status.textContent = m.pm_source_invalid();
  };
  const apply = button(m.pm_apply(), "apply", () => submit(input.value));
  const remove = button(m.common_delete(), "delete", () => submit(""));
  button(m.pm_cancel(), "cancel", close);
  dialog.append(heading, input, status, actions);
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  host.append(dialog);
  function sourceChanged(next) {
    if (!owner) return;
    const stale = next !== owner.baseSource;
    apply.disabled = remove.disabled = stale;
    status.textContent = stale ? m.pm_source_outdated() : "";
  }
  return {
    open(from, to) {
      const baseSource = readSource();
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > baseSource.length) return false;
      owner = { from, to, baseSource, expected: baseSource.slice(from, to) };
      input.value = owner.expected;
      status.textContent = "";
      apply.disabled = remove.disabled = false;
      if (!dialog.open) dialog.showModal();
      input.focus();
      input.setSelectionRange(0, 0);
      return true;
    },
    sourceChanged,
    destroy() { dialog.remove(); owner = null; },
  };
}
