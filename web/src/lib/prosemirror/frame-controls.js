import { balancedGroupEnd } from "./inline-scanner.js";

/** A persistent, keyboard-reachable action for inspecting a native frame. */
export function createFrameAction(label, onOpen) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pm-frame-action";
  button.contentEditable = "false";
  button.tabIndex = 0;
  const icon = document.createElement("span");
  icon.className = "pm-frame-action-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "✎";
  button.append(icon);
  button.setAttribute("aria-label", label);
  button.title = label;
  let spaceDown = false;
  button.addEventListener("pointerdown", event => event.stopPropagation());
  button.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) button.click();
    } else if (event.key === " " || event.code === "Space") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) spaceDown = true;
    }
  });
  button.addEventListener("keyup", event => {
    if (event.key !== " " && event.code !== "Space") return;
    event.preventDefault();
    event.stopPropagation();
    if (spaceDown) button.click();
    spaceDown = false;
  });
  button.addEventListener("blur", () => { spaceDown = false; });
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    onOpen?.();
  });
  return button;
}

export function captureEditorContext(view) {
  const scrollport = view.dom.closest(".pm-app-scroll");
  let anchorY = null;
  try { anchorY = view.coordsAtPos(view.state.selection.head).top; } catch { /* Selection may be on a non-rendered atom edge. */ }
  return {
    bookmark: view.state.selection.getBookmark(),
    anchorY,
    scrollport,
    scrollTop: scrollport?.scrollTop ?? null,
    scrollLeft: scrollport?.scrollLeft ?? null,
    windowX: window.scrollX,
    windowY: window.scrollY,
  };
}

export function restoreEditorContext(view, context) {
  if (!context || view.isDestroyed) return false;
  let selection;
  try { selection = context.bookmark.resolve(view.state.doc); } catch { return false; }
  view.dom.focus({ preventScroll: true });
  view.dispatch(view.state.tr.setSelection(selection));
  const restoreScroll = () => {
    if (view.isDestroyed) return;
    if (context.scrollport?.isConnected) {
      if (context.scrollTop != null) context.scrollport.scrollTop = context.scrollTop;
      if (context.scrollLeft != null) context.scrollport.scrollLeft = context.scrollLeft;
      if (context.anchorY != null) {
        try { context.scrollport.scrollTop += view.coordsAtPos(selection.head).top - context.anchorY; } catch { /* Selection may be on an opaque boundary. */ }
      }
    }
    window.scrollTo(context.windowX, context.windowY);
  };
  restoreScroll();
  requestAnimationFrame(restoreScroll);
  return true;
}

/** Replace only the title argument of a proven Typst title/body wrapper. */
export function replaceTypstContainerTitle(raw, attrs, title) {
  if (["typst-template", "typst-figure-supplement", "typst-quote-attribution", "typst-quote-label"].includes(attrs.titleMode) && Number.isInteger(attrs.titleFrom) && Number.isInteger(attrs.titleTo) &&
      attrs.titleFrom >= 0 && attrs.titleTo >= attrs.titleFrom && attrs.titleTo <= raw.length) {
    if (attrs.titleMode === "typst-quote-label" && !/^[A-Za-z_][\w:.-]*$/.test(title)) return null;
    if (attrs.titleMode !== "typst-template" && /[\r\n\[\]]/.test(title)) return null;
    if (attrs.titleMode === "typst-template" && /[\r\n]/.test(title)) return null;
    const escaped = attrs.titleMode !== "typst-template"
      ? title
      : title.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
    const updated = raw.slice(0, attrs.titleFrom) + escaped + raw.slice(attrs.titleTo);
    const delta = escaped.length - (attrs.titleTo - attrs.titleFrom);
    return {
      raw: updated,
      titleFrom: attrs.titleFrom,
      titleTo: attrs.titleTo + delta,
      bodyStart: attrs.bodyStart > attrs.titleTo ? attrs.bodyStart + delta : attrs.bodyStart,
      bodyEnd: attrs.bodyEnd > attrs.titleTo ? attrs.bodyEnd + delta : attrs.bodyEnd,
    };
  }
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
