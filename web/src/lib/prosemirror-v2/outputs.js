import DOMPurify from "dompurify";
import { Decoration, DecorationSet } from "prosemirror-view";
import { quartoSidecarSync } from "../engines/quarto.js";
import "../prosemirror/cells.css";

const cellRange = (node, pos, parent, objects, source) => {
  const id = node.attrs.owner, owner = objects.get(id);
  if (!owner || !Number.isInteger(owner.from) || owner.from < 0 || !Number.isInteger(owner.to) || owner.to <= owner.from || owner.to > source.length) return null;
  const tail = source.slice(owner.from, owner.to).trimEnd();
  const captioned = parent?.type.name === "container" && parent.firstChild === node && parent.childCount > 2 &&
    parent.child(1).type.name === "paragraph" && parent.lastChild.type.name === "opaque" && !/^(?:`{3,}|~{3,})$/.test(tail.slice(tail.lastIndexOf("\n") + 1).trim());
  const end = captioned ? objects.get(parent.lastChild.attrs.owner)?.to : owner.to;
  return Number.isInteger(end) && end >= owner.to && end <= source.length
    ? { id, from: owner.from, raw: source.slice(owner.from, end), after: captioned ? pos + parent.nodeSize - 1 : pos + node.nodeSize } : null;
};

/** Reuse every saved widget, or decline the whole set without producing partial output. */
export function placeOutputs(doc, objects, source, saved) {
  try {
    const pending = new Map(saved.map(record => [record.id, record])), decorations = [];
    if (pending.size !== saved.length) return null;
    let valid = true;
    doc.descendants((node, pos, parent) => {
      if (node.type.name !== "opaque" || !pending.has(node.attrs.owner)) return;
      const record = pending.get(node.attrs.owner), cell = cellRange(node, pos, parent, objects, source);
      pending.delete(node.attrs.owner);
      if (!cell || cell.raw !== record.raw) { valid = false; return; }
      decorations.push(Decoration.widget(cell.after, record.dom, { side: 1, stopEvent: () => true }));
    });
    return valid && !pending.size ? DecorationSet.create(doc, decorations) : null;
  } catch { return null; }
}

/** Saved results are inert presentation; the real Quarto matcher owns cell identity. */
export function cellOutputs({ source, results, project, labels, doc, objects }) {
  if (typeof source !== "string" || !results || !project || typeof project.main !== "string" ||
      !doc?.descendants || !(objects instanceof Map) || typeof labels?.cellOutput !== "string" || typeof labels?.staleOutput !== "string") return { decorations: DecorationSet.empty, saved: [] };
  try {
    const path = project.main, entries = quartoSidecarSync(source, { path, results, files: project.texts }).outputs;
    const outputs = new Map(), starts = [0], saved = [];
    for (let at = 0; at < source.length; at++) if (source[at] === "\n") starts.push(at + 1);
    for (const entry of entries || []) if ((!entry.path || entry.path === path) && Number.isInteger(entry.line) &&
      entry.line > 0 && entry.line <= starts.length && typeof entry.html === "string") outputs.set(entry.line, entry);
    doc.descendants((node, pos, parent) => {
      if (node.type.name !== "opaque") return;
      const cell = cellRange(node, pos, parent, objects, source);
      if (!cell) return;
      let low = 0, high = starts.length;
      while (low < high) { const mid = (low + high) >>> 1; if (starts[mid] <= cell.from) low = mid + 1; else high = mid; }
      const entry = outputs.get(low);
      if (!entry) return;
      outputs.delete(low);
      const dom = document.createElement("div"), rendered = document.createElement("div");
      dom.className = "pm-quarto-cell-output"; dom.contentEditable = "false";
      dom.setAttribute("aria-label", labels.cellOutput);
      rendered.className = `pm-quarto-cell-rendered${entry.stale ? " pm-quarto-cell-stale" : ""}`;
      rendered.setAttribute("aria-label", entry.stale ? labels.staleOutput : labels.cellOutput);
      const clean = DOMPurify.sanitize(entry.html, {
        ALLOWED_TAGS: ["div", "span", "p", "pre", "code", "strong", "em", "b", "i", "br", "hr", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "ul", "ol", "li", "img"],
        ALLOWED_ATTR: ["colspan", "rowspan", "alt", "src"], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
        ALLOWED_URI_REGEXP: /^data:image\/(?:png|jpeg|gif|webp);base64,/i, RETURN_DOM_FRAGMENT: true,
      });
      for (const image of clean.querySelectorAll("img")) if (!/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(image.getAttribute("src") || "")) image.remove();
      rendered.append(clean);
      if (!rendered.textContent.trim() && !rendered.querySelector("img")) return;
      dom.append(rendered);
      saved.push({ id: cell.id, raw: cell.raw, dom });
    });
    const decorations = placeOutputs(doc, objects, source, saved);
    return decorations ? { decorations, saved } : { decorations: DecorationSet.empty, saved: [] };
  } catch { return { decorations: DecorationSet.empty, saved: [] }; }
}
