import { Schema } from "prosemirror-model";

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { kind: { default: "prose" }, continues: { default: false } },
      toDOM: node => ["p", { "data-kind": node.attrs.kind, ...(node.attrs.continues ? { "data-continues": "" } : {}) }, 0] },
    heading: { group: "block", content: "inline*", attrs: { level: { default: 1 }, title: { default: false } },
      toDOM: node => [`h${Math.max(1, Math.min(6, node.attrs.level))}`, node.attrs.title ? { class: "pm-document-title pmv2-document-title" } : {}, 0] },
    // `source` only says what the pencil opens. `owner` marks one whole object for copying, review and Enter.
    container: { group: "block", content: "block+", attrs: { source: { default: null } }, toDOM: () => ["section", 0] },
    figure: { group: "block", content: "block+", isolating: true,
      attrs: { owner: {}, raw: {}, image: { default: null } }, toDOM: () => ["figure", { class: "pmv2-figure" }, ["figcaption", 0]] },
    table: { group: "block", content: "row+", attrs: { source: { default: null } }, toDOM: () => ["table", ["tbody", 0]] },
    row: { content: "cell+", toDOM: () => ["tr", 0] },
    cell: { content: "block+", toDOM: () => ["td", 0] },
    opaque: { group: "block", atom: true, attrs: { text: { default: "" }, owner: { default: null } },
      toDOM: node => ["pre", { contenteditable: "false", class: "pmv2-opaque" }, node.attrs.text] },
    inline_opaque: { group: "inline", inline: true, atom: true, attrs: { text: { default: "" }, owner: { default: null } },
      toDOM: node => ["span", { contenteditable: "false", class: "pmv2-opaque" }, node.attrs.text] },
    text: { group: "inline" },
  },
  marks: {
    option_end: { toDOM: () => ["span", { class: "pmv2-option-end" }, 0] },
    strong: { toDOM: () => ["strong", 0] },
    em: { toDOM: () => ["em", 0] },
    superscript: { toDOM: () => ["sup", 0] },
    subscript: { toDOM: () => ["sub", 0] },
  },
});

export const visibleText = field => field.value ?? field.text;

// Syntax at the end of a source line that breaks the printed line too. A LaTeX "%" right after a word joins two words instead.
const markdownBreak = /(?:^|[^\\])(?:\\\\)*\\\s*$| {2,}\r?\n$/;
const lineBreaks = { latex: /(?:\\\\\*?(?:\[[^\]\r\n]*\])?|\\(?:newline|linebreak|par)(?![A-Za-z@]))\s*(?:%.*)?\s*$/,
  typst: /(?:^|[^\\])(?:\\\\)*\\\s*$/, markdown: markdownBreak, quarto: markdownBreak };
/** Is this prose the next source line of the same native paragraph? */
function continuesLine({ source, format }, previous, block) {
  if (previous?.kind !== "prose" || block.kind !== "prose" || previous.to !== block.from || previous.caption || block.caption ||
      previous.role !== block.role || block.role === "table-caption" || previous.marker !== block.marker || /[|%]/.test(block.marker || "")) return false;
  const line = source.slice(previous.from, previous.to);
  return line.endsWith("\n") && /\S/.test(source.slice(block.from, block.to)) && !lineBreaks[format].test(line) &&
    !(format === "latex" && /^\S+%/.test(source.slice(previous.inline.at(-1).to - 1, previous.to)));
}

export function projection(snapshot) {
  const context = [], objects = new Map(), ranges = new Map();
  // Only objects need an ordinal in PM; literal ownership stays in ranges.
  const own = ({ from, to }) => {
    const id = `o${objects.size}`;
    objects.set(id, { from, to });
    return id;
  };
  const inline = (block, start) => {
    const fields = block.inline || snapshot.fields.filter(field => field.from >= block.from && field.to <= block.to);
    const content = [];
    let pos = start;
    for (const field of fields) {
      if (field.kind === "opaque") {
        content.push(schema.nodes.inline_opaque.create({ text: field.text ?? snapshot.source.slice(field.from, field.to), owner: own(field) }, null, field.optionEnd ? [schema.marks.option_end.create()] : []));
        pos++;
      } else {
        const text = visibleText(field);
        ranges.set(field.id, { from: pos, to: pos + text.length });
        if (text) content.push(schema.text(text, [...(field.marks || []), ...(field.optionEnd ? ["option_end"] : [])].map(mark => schema.marks[mark]?.create()).filter(Boolean)));
        pos += text.length;
      }
    }
    return content;
  };
  const blocks = (values, start = 0, inside = false) => {
    let pos = start, last = null;
    return values.map((block, index) => {
      let node;
      if (["prose", "heading", "item", "metadata"].includes(block.kind)) {
        const content = inline(block, pos + 1);
        node = block.kind === "heading" ? schema.nodes.heading.create({ level: block.level || 1, title: block.inline?.some(field => field.yaml) || false }, content)
          : schema.nodes.paragraph.create({ kind: block.kind,
            continues: content.length > 0 && last?.childCount > 0 && continuesLine(snapshot, values[index - 1], block) }, content);
      } else if (block.kind === "opaque") {
        const text = block.text ?? snapshot.source.slice(block.from, block.to);
        if (snapshot.format === "typst" && /^\s*#(?:set|let|show|import|include)\b/.test(text)) context.push(text);
        node = schema.nodes.opaque.create({ text, owner: own(block) });
      } else if (block.kind === "cell" && !block.children?.length) {
        node = schema.nodes.cell.create(null, schema.nodes.paragraph.create(null, inline(block, pos + 2)));
      } else if (block.role === "figure") {
        node = schema.nodes.figure.create({ owner: own(block), raw: snapshot.source.slice(block.from, block.to), image: block.image }, blocks(block.children || [], pos + 1, true));
      } else {
        const type = schema.nodes[block.kind] || schema.nodes.container;
        // Only the outermost block opens its source, without the line break that ends a pipe table.
        const sourced = !inside && (block.kind === "table" || block.role === "table-float" || block.role === "front-matter");
        const source = sourced ? own({ from: block.from, to: block.from + snapshot.source.slice(block.from, block.to).trimEnd().length }) : null;
        const children = blocks(block.children || [], pos + 1, inside || sourced);
        node = type.create(sourced ? { source } : null, children.length ? children : [schema.nodes.paragraph.create()]);
      }
      pos += node.nodeSize;
      last = node;
      return node;
    });
  };
  const content = blocks(snapshot.blocks);
  const doc = schema.nodes.doc.create(null, content.length ? content : [schema.nodes.paragraph.create()]);
  return { doc, ranges, objects, context: context.join("\0") };
}
