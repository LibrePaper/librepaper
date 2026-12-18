import { TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { renderMarkdownBlock } from "../prosemirror/markdown.js";
import { installEditorDocumentCss } from "../editor-document-css.js";
import "./presentation.css";

const keyword = /^[ \t]*#\+([\w-]+):[ \t]*(.*)$/;
const separator = /^\|[-+|]+\|?$/;

/** @param {string} source */
function readBlock(source) {
  const lines = source.trim().split(/\r?\n/);
  const directives = lines.map(line => keyword.exec(line));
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

/** @param {Document} document @param {NonNullable<ReturnType<typeof readBlock>>} block */
function renderPreview(document, block) {
  const preview = document.createElement("div");
  preview.className = "pm-org-preview";
  preview.dataset.orgPreview = block.kind;
  if (block.rows?.length) {
    const table = preview.appendChild(document.createElement("table"));
    const head = block.rows.some(row => row.heading) ? table.createTHead() : null;
    const body = table.createTBody();
    for (const row of block.rows) {
      const tr = (row.heading && head ? head : body).insertRow();
      for (const cell of row.cells) {
        const td = tr.appendChild(document.createElement(row.heading ? "th" : "td"));
        if (row.heading) td.setAttribute("scope", "col");
        const code = /^(?:=([^=]+)=|~([^~]+)~)$/.exec(cell);
        const content = code ? td.appendChild(document.createElement("code")) : td;
        content.textContent = code ? (code[1] ?? code[2]) : cell;
      }
    }
  }
  for (const field of block.metadata ?? []) {
    const text = preview.appendChild(document.createElement(field.name === "title" ? "h1" : "p"));
    text.className = `pm-org-${field.name}`;
    text.textContent = field.value;
  }
  if (block.preamble?.length) {
    const keys = preview.appendChild(document.createElement("div"));
    keys.className = "pm-org-preamble";
    for (const key of block.preamble) {
      keys.appendChild(document.createElement("code")).textContent = key;
    }
  }
  return preview;
}

/** @param {import("prosemirror-view").EditorView} view @param {string} editLabel */
export function installOrgPresentation(view, editLabel) {
  installEditorDocumentCss(view.dom.ownerDocument);
  const blocks = new WeakMap();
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
          if (!topLevel || !block || block.rows?.length === 0) return;
          const to = from + node.nodeSize;
          const preview = Decoration.widget(from, (editor, getPos) => {
            const dom = renderPreview(editor.dom.ownerDocument, block);
            const button = dom.appendChild(dom.ownerDocument.createElement("button"));
            button.type = "button";
            button.className = "pm-org-edit";
            button.textContent = editLabel;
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
          }, { side: -1, stopEvent: () => true });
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
