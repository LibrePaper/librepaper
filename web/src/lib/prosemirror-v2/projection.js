import { Schema } from "prosemirror-model";

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", attrs: { kind: { default: "prose" } },
      toDOM: node => ["p", { "data-kind": node.attrs.kind }, 0] },
    heading: { group: "block", content: "inline*", attrs: { level: { default: 1 } },
      toDOM: node => [`h${Math.max(1, Math.min(6, node.attrs.level))}`, 0] },
    container: { group: "block", content: "block+", toDOM: () => ["section", 0] },
    figure: { group: "block", content: "block+", isolating: true,
      attrs: { owner: {}, raw: {}, image: { default: null } }, toDOM: () => ["figure", { class: "pmv2-figure" }, ["figcaption", 0]] },
    table: { group: "block", content: "row+", toDOM: () => ["table", ["tbody", 0]] },
    row: { content: "cell+", toDOM: () => ["tr", 0] },
    cell: { content: "block+", toDOM: () => ["td", 0] },
    opaque: { group: "block", atom: true, attrs: { text: { default: "" }, owner: { default: null } },
      toDOM: node => ["pre", { contenteditable: "false", class: "pmv2-opaque" }, node.attrs.text] },
    inline_opaque: { group: "inline", inline: true, atom: true, attrs: { text: { default: "" }, owner: { default: null } },
      toDOM: node => ["span", { contenteditable: "false", class: "pmv2-opaque" }, node.attrs.text] },
    text: { group: "inline" },
  },
  marks: {
    strong: { toDOM: () => ["strong", 0] },
    em: { toDOM: () => ["em", 0] },
  },
});

export const visibleText = field => field.value ?? field.text;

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
        content.push(schema.nodes.inline_opaque.create({ text: field.text ?? snapshot.source.slice(field.from, field.to), owner: own(field) }));
        pos++;
      } else {
        const text = visibleText(field);
        ranges.set(field.id, { from: pos, to: pos + text.length });
        if (text) content.push(schema.text(text, (field.marks || []).map(mark => schema.marks[mark]?.create()).filter(Boolean)));
        pos += text.length;
      }
    }
    return content;
  };
  const blocks = (values, start = 0) => {
    let pos = start;
    return values.map(block => {
      let node;
      if (["prose", "heading", "item", "metadata"].includes(block.kind)) {
        const content = inline(block, pos + 1);
        node = block.kind === "heading" ? schema.nodes.heading.create({ level: block.level || 1 }, content)
          : schema.nodes.paragraph.create({ kind: block.kind }, content);
      } else if (block.kind === "opaque") {
        const text = block.text ?? snapshot.source.slice(block.from, block.to);
        if (snapshot.format === "typst" && /^\s*#(?:set|let|show|import|include)\b/.test(text)) context.push(text);
        node = schema.nodes.opaque.create({ text, owner: own(block) });
      } else if (block.kind === "cell" && !block.children?.length) {
        node = schema.nodes.cell.create(null, schema.nodes.paragraph.create(null, inline(block, pos + 2)));
      } else if (block.role === "figure") {
        node = schema.nodes.figure.create({ owner: own(block), raw: snapshot.source.slice(block.from, block.to), image: block.image }, blocks(block.children || [], pos + 1));
      } else {
        const type = schema.nodes[block.kind] || schema.nodes.container;
        const children = blocks(block.children || [], pos + 1);
        node = type.create(null, children.length ? children : [schema.nodes.paragraph.create()]);
      }
      pos += node.nodeSize;
      return node;
    });
  };
  const content = blocks(snapshot.blocks);
  const doc = schema.nodes.doc.create(null, content.length ? content : [schema.nodes.paragraph.create()]);
  return { doc, ranges, objects, context: context.join("\0") };
}
