import { TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { renderMarkdownBlock } from "../prosemirror/markdown.js";
import { dirname, resolvePath } from "../completion/paths.js";
import { safeImagePath } from "../prosemirror-v2/figure.js";
import { m } from "../paraglide/messages.js";
import { installEditorDocumentCss } from "../editor-document-css.js";
import "./presentation.css";

const keyword = /^[ \t]*#\+([\w-]+):[ \t]*(.*)$/;
const sourceBegin = /^[ \t]*#\+BEGIN_SRC(?:[ \t].*)?$/i;
const sourceEnd = /^[ \t]*#\+END_SRC[ \t]*$/i;

const imageLink = /^\[\[file:([^\]\r\n]+\.(?:avif|gif|jpe?g|png|svg|webp))\]\]$/i;
const figureKeywords = new Set(["name", "caption", "attr_html", "attr_latex", "attr_org"]);
const separator = /^\|[-+|]+\|?$/;

/** @param {string} text */
function inlineCode(text) {
  return text.matchAll(/(?<![^\s("'\[{])(?:=([^=\s](?:[^=\r\n]*[^=\s])?)=|~([^~\s](?:[^~\r\n]*[^~\s])?)~)(?=$|[\s.,;:!?"')\]}])/g);
}

/** @param {string} source */
function readBlock(source) {
  const lines = source.trim().split(/\r?\n/);
  if (sourceBegin.test(lines[0]) &&
      lines.findIndex(line => sourceEnd.test(line)) === lines.length - 1) {
    return { kind: "source", code: lines.slice(1, -1).join("\n") };
  }

  const directives = lines.map(line => keyword.exec(line));
  const image = imageLink.exec(lines.at(-1).trim());
  if (image && directives.slice(0, -1).every(match => match && figureKeywords.has(match[1].toLowerCase()))) {
    const caption = directives.find(match => match?.[1].toLowerCase() === "caption")?.[2].trim();
    const html = directives.find(match => match?.[1].toLowerCase() === "attr_html")?.[2];
    const width = /(?:^|\s):width\s+(\d+(?:\.\d+)?%)(?=\s|$)/i.exec(html ?? "")?.[1];
    return { kind: "figure", figure: { source: image[1], caption, width } };
  }
  if (directives[0] && lines.every((line, index) =>
    directives[index] || /^\[\[file:[^\]]+\]\]$/i.test(line.trim()))) {
    const metadata = [];
    const preamble = [];
    for (const [index, line] of lines.entries()) {
      const match = directives[index];
      const name = match?.[1].toLowerCase();
      if (match && (name === "title" || name === "author") && match[2].trim()) {
        metadata.push({ name, value: match[2].trim() });
      } else {
        preamble.push(match?.[1] ?? "file");
      }
    }
    return { kind: metadata.length ? "title" : "preamble", metadata, preamble };
  }

  const rows = lines.map(line => line.trim());
  if (rows.length > 1 && rows.every(row => /^\|.*\|$/.test(row) || separator.test(row))) {
    const header = rows.findIndex(row => separator.test(row));
    return { kind: "table", rows: rows.flatMap((row, index) => separator.test(row)
      ? [] : [{ heading: header > index, cells: row.slice(1, -1).split("|").map(cell => cell.trim()) }]) };
  }
  return null;
}

/**
 * @param {Document} document
 * @param {NonNullable<ReturnType<typeof readBlock>>} block
 * @param {((source: string) => string | null | Promise<string | null>) | null} imageUrl
 * @param {AbortSignal} signal
 */
function renderPreview(document, block, imageUrl, signal) {
  const preview = document.createElement("div");
  preview.className = "pm-org-preview";
  preview.dataset.orgPreview = block.kind;
  if (block.kind === "title") preview.classList.add("title-block");
  if (block.figure) {
    const { source, caption, width } = block.figure;
    const figure = preview.appendChild(document.createElement("figure"));
    const image = figure.appendChild(document.createElement("img"));
    image.alt = "";
    image.draggable = false;
    if (width) image.style.width = width;
    const fallback = figure.appendChild(document.createElement("span"));
    fallback.className = "pmv2-figure-missing";
    fallback.textContent = m.widgets_image_missing({ name: safeImagePath(source) ? source : m.pm_figure() });
    image.hidden = true;
    if (caption) figure.appendChild(document.createElement("figcaption")).textContent = caption;
    image.addEventListener("load", () => {
      image.hidden = false;
      fallback.hidden = true;
    }, { signal });
    image.addEventListener("error", () => {
      image.hidden = true;
      fallback.hidden = false;
    }, { signal });
    signal.addEventListener("abort", () => image.removeAttribute("src"), { once: true });
    void Promise.resolve().then(() => signal.aborted ? null : imageUrl?.(source)).then(url => {
      if (url && !signal.aborted) image.src = url;
    }).catch(() => { /* Keep the missing-asset message visible when resolving the asset fails. */ });
  }
  if (block.code !== undefined) {
    const pre = preview.appendChild(document.createElement("pre"));
    pre.appendChild(document.createElement("code")).textContent = block.code;
  }
  if (block.rows?.length) {
    const table = preview.appendChild(document.createElement("table"));
    const head = block.rows.some(row => row.heading) ? table.createTHead() : null;
    const body = table.createTBody();
    for (const row of block.rows) {
      const tr = (row.heading && head ? head : body).insertRow();
      for (const cell of row.cells) {
        const td = tr.appendChild(document.createElement(row.heading ? "th" : "td"));
        if (row.heading) td.setAttribute("scope", "col");
        let offset = 0;
        for (const match of inlineCode(cell)) {
          td.append(cell.slice(offset, match.index));
          td.appendChild(document.createElement("code")).textContent = match[1] ?? match[2];
          offset = match.index + match[0].length;
        }
        td.append(cell.slice(offset));
      }
    }
  }
  for (const field of block.metadata ?? []) {
    const text = preview.appendChild(document.createElement(field.name === "title" ? "h1" : "p"));
    text.className = field.name === "title" ? "pmv2-document-title" : field.name;
    text.textContent = field.value;
  }
  if (block.preamble?.length) {
    const pill = preview.appendChild(document.createElement("div"));
    pill.className = "pm-org-preamble";
    const directive = block.preamble.length === 1 && block.kind === "preamble" ? block.preamble[0].toLowerCase() : null;
    pill.textContent = directive === "include" ? m.folds_include()
      : directive === "print_bibliography" ? m.insert_bibliography() : m.folds_preamble();
  }
  return preview;
}

/**
 * @param {import("prosemirror-view").EditorView} view
 * @param {string} editLabel
 * @param {(() => { main: string, assets: Record<string, string>, assetUrl?: (path: string) => string | null | Promise<string | null> }) | null} project
 */
export function installOrgPresentation(view, editLabel, project = null) {
  installEditorDocumentCss(view.dom.ownerDocument);
  view.dom.classList.add("pm-org-content");
  const blocks = new WeakMap();
  /** @type {WeakMap<Node, AbortController>} */
  const widgetLifetimes = new WeakMap();
  /** @param {string} source */
  const imageUrl = source => {
    if (!safeImagePath(source) || source.startsWith("~")) return null;
    const current = project?.();
    const path = resolvePath(dirname(current?.main), source);
    if (!current || !Object.hasOwn(current.assets ?? {}, path)) return null;
    return current.assetUrl?.(path) ?? null;
  };
  const refreshFocus = () => queueMicrotask(() => {
    if (!view.isDestroyed) view.setProps({});
  });
  view.dom.addEventListener("focus", refreshFocus);
  view.dom.addEventListener("blur", refreshFocus);
  /** @type {import("prosemirror-model").Node | undefined} */
  let doc;
  /** @type {{from: number, to: number, decorations: Decoration[]}[]} */
  let ranges = [];
  /** @type {typeof ranges} */
  let visible = [];
  let decorations = DecorationSet.empty;
  view.setProps({
    decorations(state) {
      const changed = doc !== state.doc;
      if (changed) {
        doc = state.doc;
        ranges = [];
        let inBlock = false;
        doc.forEach((node, from) => {
          if (node.type.name !== "paragraph") return;
          if (!blocks.has(node)) {
            const source = renderMarkdownBlock(node.toJSON(), "org");
            blocks.set(node, {
              boundaries: [...source.matchAll(/^[ \t]*#\+(BEGIN|END)_\w+\b/gim)].map(match => match[1].toUpperCase()),
              block: readBlock(source),
            });
          }
          const { boundaries, block } = blocks.get(node);
          const topLevel = !inBlock;
          for (const boundary of boundaries) inBlock = boundary === "BEGIN";
          if (!topLevel || boundaries.length && block?.kind !== "source") return;
          if (!block || block.rows?.length === 0) {
            node.forEach((child, offset) => {
              if (!child.isText || !child.text) return;
              for (const match of inlineCode(child.text)) {
                const start = from + 1 + offset + match.index;
                const end = start + match[0].length;
                ranges.push({ from: start, to: end, decorations: [
                  Decoration.inline(start, start + 1, { class: "pm-org-code-delimiter" }),
                  Decoration.inline(start + 1, end - 1, { nodeName: "code" }),
                  Decoration.inline(end - 1, end, { class: "pm-org-code-delimiter" }),
                ] });
              }
            });
            return;
          }
          const to = from + node.nodeSize;
          const preview = Decoration.widget(from, (editor, getPos) => {
            const lifetime = new AbortController();
            const dom = renderPreview(editor.dom.ownerDocument, block, imageUrl, lifetime.signal);
            widgetLifetimes.set(dom, lifetime);
            const button = dom.appendChild(dom.ownerDocument.createElement("button"));
            button.type = "button";
            button.className = "pm-org-edit";
            button.setAttribute("aria-label", editLabel);
            button.textContent = "✎";
            const edit = () => {
              const pos = getPos();
              if (pos == null) return;
              editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos + 1)));
              editor.focus();
            };
            dom.addEventListener("mousedown", event => {
              if (event.button === 0) event.preventDefault();
            });
            dom.addEventListener("click", edit);
            return dom;
          }, {
            side: -1,
            stopEvent: () => true,
            destroy: dom => widgetLifetimes.get(dom)?.abort(),
          });
          ranges.push({ from, to, decorations: [
            preview, Decoration.node(from, to, { class: "pm-org-preview-source" }),
          ] });
        });
      }
      const next = view.hasFocus()
        ? ranges.filter(range => state.selection.to <= range.from || state.selection.from >= range.to)
        : ranges;
      if (changed || next.length !== visible.length || next.some((range, index) => range !== visible[index])) {
        visible = next;
        decorations = DecorationSet.create(state.doc, visible.flatMap(range => range.decorations));
      }
      return decorations;
    },
  });
}
