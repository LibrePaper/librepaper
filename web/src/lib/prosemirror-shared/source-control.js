import { m } from "../paraglide/messages.js";

/** Bind an editor decoration or rendered object to its current native source. */
export function bindSourceControl(dom, open) {
  const native = dom instanceof HTMLButtonElement;
  dom.contentEditable = "false";
  dom.setAttribute("aria-label", m.pm_edit_source());
  if (native) {
    dom.type = "button";
    dom.addEventListener("mousedown", event => event.preventDefault());
  } else {
    dom.tabIndex = 0;
    dom.setAttribute("role", "button");
    dom.addEventListener("keydown", event => {
      if (event.isComposing || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dom.click();
    });
  }
  dom.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    open();
  });
  return event => event.target instanceof Node && dom.contains(event.target) &&
    (native || event.type === "click" || event.type === "keydown");
}

export function sourcePencil(contentDOM, open) {
  const pencil = document.createElement("button");
  pencil.className = "pmv2-figure-source";
  pencil.textContent = "✎";
  pencil.title = m.pm_edit_source();
  return { pencil, stopEvent: bindSourceControl(pencil, open),
    ignoreMutation: mutation => mutation.type !== "selection" && !contentDOM.contains(mutation.target) };
}
