import { balancedGroupEnd } from "../prosemirror/inline-scanner.js";
import { dirname, resolvePath } from "../completion/paths.js";
import { m } from "../paraglide/messages.js";

/** A local image path: non-empty, no URL scheme, no absolute path, no control character or backslash. */
export function safeImagePath(path) {
  return Boolean(path) && !/[\x00-\x1f\x7f\\]/.test(path) && !/^(?:[A-Za-z][\w+.-]*:|\/)/.test(path);
}

/** Presentation data only; the parser retains native caption/source ownership. */
export function imageInfo(source) {
  const raw = source.trim();
  if (!raw.startsWith("![")) return null;
  const captionEnd = balancedGroupEnd(raw, 1, "[", "]");
  if (captionEnd == null || raw[captionEnd] !== "(") return null;
  const end = balancedGroupEnd(raw, captionEnd, "(", ")");
  if (end == null) return null;
  const destination = raw.slice(captionEnd + 1, end).slice(0, -1).trim();
  const target = /^(?:<([^>\r\n]+)>|((?:\\.|[^\s])+?))(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?$/.exec(destination);
  if (!target) return null;
  const path = (target[1] ?? target[2]).replace(/\\([\\()[\] <>])/g, "$1");
  if (!safeImagePath(path)) return null;
  const attrs = raw.slice(end).trim();
  if (attrs && (!attrs.startsWith("{") || balancedGroupEnd(attrs, 0, "{", "}") !== attrs.length)) return null;
  const width = /(?:^|\s)width\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/.exec(attrs.slice(1, -1));
  const value = width ? width[1] ?? width[2] ?? width[3] : "";
  const size = /^(?:\d+(?:\.\d+)?|\.\d+)(?:%|px|pt|pc|em|rem|cm|mm|in)$/.test(value) ? value
    : /^\d+(?:\.\d+)?$/.test(value) ? value + "px" : "";
  return { path, width: size };
}

/** Resolve a local reference through the same project asset API as V1. */
export function figureAsset(project, path) {
  const current = project?.();
  const resolved = resolvePath(dirname(current?.main || ""), path);
  if (resolved === ".." || resolved.startsWith("../")) return null;
  return current?.assetUrl?.(resolved) ?? null;
}

/** A real contentDOM keeps the authored caption editable. */
export function figureNodeView(node, { resolveImage, openSource }) {
  let current = node, revision = 0, destroyed = false, lastPath = null;
  const dom = document.createElement("figure");
  dom.className = "pmv2-figure";
  const pencil = document.createElement("button");
  pencil.type = "button";
  pencil.className = "pmv2-figure-source";
  pencil.contentEditable = "false";
  pencil.textContent = "✎";
  pencil.title = m.pm_edit_source();
  pencil.setAttribute("aria-label", m.pm_edit_source());
  pencil.addEventListener("mousedown", event => event.preventDefault());
  pencil.addEventListener("click", event => { event.preventDefault(); openSource(current.attrs.from, current.attrs.to); });
  const image = document.createElement("img");
  image.contentEditable = "false";
  image.alt = "";
  image.hidden = true;
  const missing = document.createElement("span");
  missing.className = "pmv2-figure-missing";
  missing.contentEditable = "false";
  const contentDOM = document.createElement("figcaption");
  dom.append(pencil, image, missing, contentDOM);
  const refresh = () => {
    const info = current.attrs.image ?? imageInfo(current.attrs.raw);
    image.style.width = info?.width || "";
    const path = safeImagePath(info?.path) ? info.path : "";
    missing.textContent = m.widgets_image_missing({ name: path || m.pm_figure() });
    if (path === lastPath) return;
    lastPath = path;
    const mine = ++revision;
    image.hidden = true;
    image.removeAttribute("src");
    missing.hidden = false;
    if (!path || !resolveImage) return;
    Promise.resolve().then(() => destroyed || mine !== revision ? null : resolveImage(path)).then(url => {
      if (destroyed || mine !== revision || typeof url !== "string" || !url) return;
      const parsed = new URL(url, document.baseURI);
      if (!["http:", "https:", "blob:"].includes(parsed.protocol) && !/^data:image\//i.test(url)) return;
      image.onload = () => { if (!destroyed && mine === revision) { image.hidden = false; missing.hidden = true; } };
      image.onerror = () => { if (!destroyed && mine === revision) { image.hidden = true; missing.hidden = false; } };
      // Loading an invisible image still resolves its intrinsic dimensions.
      image.src = url;
    }).catch(() => { /* The missing-asset message remains readable. */ });
  };
  refresh();
  return { dom, contentDOM,
    update(next) { if (next.type !== current.type) return false; current = next; refresh(); return true; },
    stopEvent(event) { return event.target instanceof Node && pencil.contains(event.target); },
    ignoreMutation(mutation) { return mutation.type !== "selection" && !contentDOM.contains(mutation.target); },
    destroy() { destroyed = true; revision++; image.onload = image.onerror = null; image.removeAttribute("src"); },
  };
}
