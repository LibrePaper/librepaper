import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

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
  // WebKit otherwise moves focus and the native selection into the enclosing
  // contenteditable before mouseup, scrolling the action away from the pointer.
  button.addEventListener("mousedown", event => {
    event.preventDefault();
    event.stopPropagation();
  });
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

/**
 * The exact source range of a Typst figure inside another block. `map.blocks` lists top-level blocks only,
 * but a nested figure's two edges are mapped positions.
 */
export function nestedFigureOwner({ doc, map }, source, pos, nodeSize = null) {
  if (!Number.isInteger(pos) || pos < 0 || pos >= doc.content.size || doc.resolve(pos).depth === 0) return null;
  const node = doc.nodeAt(pos);
  if (node?.type.name !== "figure" || node.attrs.format !== "typst" || nodeSize != null && node.nodeSize !== nodeSize) return null;
  const start = map.toSource(pos, -1), end = map.toSource(pos + node.nodeSize, 1);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end) return null;
  // Comments are absent from the parsed source, so only a figure without one can be compared directly.
  const commented = (map.spans || []).some(span => span.from < end && span.to > start);
  if (!commented && source.slice(start, end) !== node.attrs.raw) return null;
  return { from: pos, to: pos + node.nodeSize, start, end, node };
}

/** Whether the parsed document shows the figure at this range as a block of its own or inside a list. */
export function hasFigureAt(snapshot, source, start, end) {
  const exact = (from, to) => Number.isInteger(from) && Number.isInteger(to) &&
    from <= start && to >= end && source.slice(from, to).trim() === source.slice(start, end);
  if (snapshot.map.blocks.some(block => exact(block.start, block.end))) return true;
  let found = false;
  snapshot.doc.descendants((node, pos) => {
    if (found || node.type.name !== "figure") return !found;
    const owner = nestedFigureOwner(snapshot, source, pos);
    found = Boolean(owner && exact(owner.start, owner.end));
    return false;
  });
  return found;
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
