import { balancedGroupEnd } from "./inline-scanner.js";

/** A persistent, keyboard-reachable action for inspecting a native frame. */
export function createFrameAction(label, onOpen) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pm-frame-action";
  const icon = document.createElement("span");
  icon.className = "pm-frame-action-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "✎";
  button.append(icon);
  button.setAttribute("aria-label", label);
  button.title = label;
  button.addEventListener("pointerdown", event => event.stopPropagation());
  button.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " " || event.code === "Space") event.stopPropagation();
  });
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    onOpen?.();
  });
  return button;
}

/** Replace only the title argument of a proven Typst title/body wrapper. */
export function replaceTypstContainerTitle(raw, attrs, title) {
  const call = /^\s*#([A-Za-z_][\w-]*)\b/.exec(raw);
  if (!call || call[1] === "block") return null;
  let at = call[0].length;
  while (/[ \t\r\n]/.test(raw[at] || "")) at++;
  if (raw[at] === "(") {
    const end = balancedGroupEnd(raw, at, "(", ")");
    if (end == null) return null;
    at = end;
  }
  while (/[ \t\r\n]/.test(raw[at] || "")) at++;
  if (raw[at] !== "[") return null;
  const titleEnd = balancedGroupEnd(raw, at, "[", "]");
  if (titleEnd == null) return null;
  let bodyStart = titleEnd;
  while (/[ \t\r\n]/.test(raw[bodyStart] || "")) bodyStart++;
  if (raw[bodyStart] !== "[") return null;
  const bodyEnd = balancedGroupEnd(raw, bodyStart, "[", "]");
  if (bodyEnd == null || raw.slice(bodyEnd).trim()) return null;
  const next = raw.slice(0, at + 1) + title + raw.slice(titleEnd - 1);
  const delta = title.length - (titleEnd - at - 2);
  return {
    raw: next,
    bodyStart: attrs.bodyStart + delta,
    bodyEnd: attrs.bodyEnd + delta,
  };
}
