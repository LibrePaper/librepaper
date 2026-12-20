import { indentation } from "./indentation.js";
import { continuesLine } from "./softbreak.js";
import { Fragment, Schema } from "prosemirror-model";

export const roleClasses = {
  title: "pm-document-title pmv2-document-title", subtitle: "pmv2-document-subtitle",
  author: "pmv2-document-author", affiliation: "pmv2-document-affiliation", date: "pmv2-document-date",
  "title-block": "pmv2-title-block", quote: "pmv2-quote", footnote: "pmv2-footnote",
  section: "pmv2-quarto-section", document: "pmv2-document-body", list: "pmv2-list",
};
const titleBlockRoles = new Set(["title", "subtitle", "author", "affiliation", "date"]);
const roleAttrs = role => role ? { class: roleClasses[role] } : {};

/** @param {"td" | "th"} tag @returns {import("prosemirror-model").NodeSpec} */
const cell = tag => ({
  group: "table_cell", content: "block+", attrs: { colspan: { default: 1 }, rowspan: { default: 1 } },
  toDOM: ({ attrs: { colspan, rowspan } }) => [tag, {
    ...(tag === "th" ? { scope: "col" } : {}),
    colspan: colspan > 1 ? colspan : null, rowspan: rowspan > 1 ? rowspan : null,
  }, 0],
});

export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "inline*", parseDOM: [{ tag: "p" }], attrs: { kind: { default: "prose" }, continues: { default: false }, continued: { default: false }, marker: { default: "" }, indent: { default: 0 }, role: { default: null } },
      toDOM: ({ attrs }) => ["p", {
        "data-kind": attrs.kind, ...roleAttrs(attrs.role), ...(attrs.continues ? { "data-continues": "" } : {}),
        ...(attrs.continued ? { "data-continued": "" } : {}),
        ...(attrs.kind === "item" ? { "data-marker": attrs.marker,
          style: `--pmv2-list-indent:${attrs.indent}ch;--pmv2-marker-width:${Math.max(2, attrs.marker.length)}ch` } : {}),
      }, 0] },
    heading: { group: "block", content: "inline*", attrs: { level: { default: 1 }, role: { default: null } },
      toDOM: ({ attrs }) => [`h${Math.max(1, Math.min(6, attrs.level))}`, roleAttrs(attrs.role), 0] },
    // `source` only says what the pencil opens. `owner` marks one whole object for copying, review and Enter.
    container: { group: "block", content: "block+", attrs: { source: { default: null }, role: { default: null } }, toDOM: ({ attrs }) => ["section", roleAttrs(attrs.role), 0] },
    figure: { group: "block", content: "block+", isolating: true,
      attrs: { owner: {}, raw: {}, image: { default: null } }, toDOM: () => ["figure", { class: "pmv2-figure" }, ["figcaption", 0]] },
    table: { group: "block", content: "row+", attrs: { source: { default: null } }, toDOM: () => ["table", ["tbody", 0]] },
    row: { content: "table_cell+", toDOM: () => ["tr", 0] },
    cell: cell("td"),
    header_cell: cell("th"),
    opaque: { group: "block", atom: true, attrs: { text: { default: "" }, owner: { default: null }, presentation: { default: null }, displayText: { default: null }, include: { default: null }, count: { default: null } },
      toDOM: ({ attrs }) => ["pre", { contenteditable: "false", class: "pmv2-opaque" },
        attrs.presentation === "org-source" ? ["code", attrs.displayText ?? attrs.text] : attrs.text] },
    inline_opaque: { group: "inline", inline: true, atom: true, attrs: { text: { default: "" }, owner: { default: null }, presentation: { default: null }, displayText: { default: null } },
      toDOM: ({ attrs }) => [attrs.presentation === "code" ? "code" : "span", { contenteditable: "false", class: "pmv2-opaque" }, attrs.displayText ?? attrs.text] },
    text: { group: "inline" },
  },
  marks: {
    source_link: { attrs: { owner: {}, target: {} }, inclusive: false,
      toDOM: ({ attrs }) => ["span", { class: "pmv2-link", title: attrs.target }, 0] },
    code: { toDOM: () => ["code", 0] },
    inline_note: { inclusive: false, toDOM: () => ["span", { class: "pmv2-inline-note" }, 0] },
    option_end: { toDOM: () => ["span", { class: "pmv2-option-end" }, 0] },
    strong: { parseDOM: [{ tag: "strong" }, { tag: "b", getAttrs: node => node.style.fontWeight !== "normal" && null },
      { style: "font-weight", getAttrs: value => /^(?:bold(?:er)?|[5-9]\d{2,})$/.test(value) && null }], toDOM: () => ["strong", 0] },
    em: { parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }], toDOM: () => ["em", 0] },
    underline: { toDOM: () => ["u", 0] },
    strike: { toDOM: () => ["s", 0] },
    superscript: { toDOM: () => ["sup", 0] },
    subscript: { toDOM: () => ["sub", 0] },
  },
});

export const visibleText = field => field.value ?? field.text;
const cellType = block => block.header ? schema.nodes.header_cell : schema.nodes.cell;
const cellAttrs = block => (block.colspan === undefined || block.colspan === 1) &&
  (block.rowspan === undefined || block.rowspan === 1) ? null : block;
const marksFor = (field, link) => {
  const names = field.kind === "opaque" ? null : field.marks, note = field.extents?.some(extent => extent.note === true);
  if (!names?.length && !field.optionEnd && !note && !link) return null;
  const marks = (names || []).map(mark => schema.marks[mark]?.create()).filter(Boolean);
  if (link) marks.push(link);
  if (field.optionEnd) marks.push(schema.marks.option_end.create());
  if (note) marks.push(schema.marks.inline_note.create());
  return marks;
};


// The parser has already recognized this wrapper. Use its native destination for display.
function linkTarget(format, source, extent) {
  if (extent.link) {
    const suffix = source.slice(extent.bodyTo + 1, extent.to);
    return suffix.replace(/^[(\[]|[)\]]$/g, "") || source.slice(extent.bodyFrom, extent.bodyTo);
  }
  const prefix = source.slice(extent.from, extent.bodyFrom);
  if (format === "typst" && prefix.startsWith("#link(")) {
    return prefix.slice(6, -2).trim().replace(/^"(.*)"$/s, "$1");
  }
  if (format === "latex" && /^\\(?:href|hyperlink)(?![A-Za-z@])/.test(prefix)) {
    const literal = /^\\(?:href|hyperlink)\*?\s*\{([\s\S]*)\}\s*\{$/.exec(prefix);
    return literal ? literal[1] : source.slice(extent.from, extent.to);
  }
  return null;
}

export function projection(snapshot, previousDoc = null) {
  const context = [], objects = new Map(), visualFields = [], tasks = [];
  let ordered = true;
  // Only objects need an ordinal in PM; literal ownership stays in field entries.
  const own = ({ from, to }) => {
    const id = `o${objects.size}`;
    objects.set(id, { from, to });
    return id;
  };
  const links = new Map();
  const linkFor = field => {
    for (const extent of field.extents || []) {
      if (extent.mark) continue;
      let mark = links.get(extent);
      if (mark === undefined) {
        const target = linkTarget(snapshot.format, snapshot.source, extent);
        mark = target === null ? null : schema.marks.source_link.create({ owner: own(extent), target });
        links.set(extent, mark);
      }
      if (mark) return mark;
    }
    return null;
  };
  const inline = (block, start) => {
    const fields = block.inline || snapshot.fields.filter(field => field.from >= block.from && field.to <= block.to);
    const content = [];
    let pos = start;
    for (const field of fields) {
      if (field.kind === "opaque") {
        const text = field.text ?? snapshot.source.slice(field.from, field.to);
        const simpleCode = ["markdown", "quarto", "typst"].includes(snapshot.format) && /^`[^`\r\n]+`$/.test(text);
        const latex = snapshot.format === "latex";
        const tie = latex && text === "~";
        const reference = latex ? /^\\(ref|eqref)\{([^{}\\\s%]+)\}$/.exec(text) : null;
        const verbatim = latex && /^\\(?:verb|Verb|lstinline)(?![A-Za-z@])/.test(text);
        const url = latex ? /^\\url\{([^{}\r\n]+)\}$/.exec(text) : null;
        const presentation = field.presentation ?? (simpleCode ? "code" : tie ? "tie" : reference || verbatim || url ? "source-chip" : null);
        let displayText = field.displayText ?? null;
        if (simpleCode) displayText ??= text.slice(1, -1);
        if (tie) displayText ??= "\u00a0";
        if (url) displayText ??= url[1];
        if (reference) displayText ??= reference[1] === "eqref" ? `(${reference[2]})` : reference[2];
        content.push(schema.nodes.inline_opaque.create({ text, owner: own(field), presentation, displayText }, null, marksFor(field, linkFor(field))));
        pos++;
      } else {
        const text = visibleText(field);
        const range = { from: pos, to: pos + text.length };
        if (field !== snapshot.fields[visualFields.length]) ordered = false;
        visualFields.push({ field, range });
        if (text) content.push(schema.text(text, marksFor(field, linkFor(field))));
        pos += text.length;
      }
    }
    return content;
  };
  const blocks = (values, start = 0, inside = false, latexOrdered = false) => {
    let pos = start, last = null;
    let numbers;
    const itemAttrs = block => {
      if (block.kind !== "item") return {};
      const indent = snapshot.format === "latex" ? 0 : indentation(snapshot.source, block);
      numbers ??= new Map();
      for (const depth of numbers.keys()) if (depth > indent) numbers.delete(depth);
      const marker = block.marker?.trim() || "", decimal = /^(\d+)([.)])$/.exec(marker);
      const automatic = snapshot.format === "typst" && marker === "+" || snapshot.format === "latex" && latexOrdered && /^\\item\s*$/.test(marker);
      if (!decimal && !automatic) { numbers.delete(indent); return { marker: block.task ? "" : "•", indent }; }
      const written = decimal ? Number(decimal[1]) : 1;
      const number = (automatic || snapshot.format !== "typst" && written === 1) && numbers.has(indent) ? numbers.get(indent) + 1 : written;
      numbers.set(indent, number);
      return { marker: block.task ? "" : String(number) + (decimal?.[2] || "."), indent };
    };
    const result = [];
    values.forEach((block, index) => {
      let node;
      if (block.kind !== "item" && block.role !== "item-continuation") numbers?.clear();
      if (["prose", "heading", "item", "metadata"].includes(block.kind)) {
        const content = inline(block, pos + 1);
        if (block.task) tasks.push({ ...block.task, pos: pos + 1 });
        const continues = content.length > 0 && last?.childCount > 0 && continuesLine(snapshot, values[index - 1], block);
        if (continues) result[index - 1] = last.type.create({ ...last.attrs, continued: true }, last.content, last.marks);
        const quoted = (snapshot.format === "markdown" || snapshot.format === "quarto") && /^ {0,3}>/.test(block.marker || "");
        const role = titleBlockRoles.has(block.role) ? block.role : quoted ? "quote"
          : snapshot.format === "quarto" && block.kind === "heading" && block.level === 1 ? "section" : null;
        node = (block.kind === "heading" || role === "title") && role !== "subtitle" ? schema.nodes.heading.create({
          level: (block.level || 1) + (snapshot.format === "latex" && block.extents?.length ? 1 : 0), role }, content)
          : schema.nodes.paragraph.create(block.kind === "prose" && !continues && !role ? null : { kind: block.kind, ...itemAttrs(block), continues, role }, content);
      } else if (block.kind === "opaque") {
        const text = block.text ?? snapshot.source.slice(block.from, block.to);
        if (snapshot.format === "typst" && /^\s*#(?:set|let|show|import|include)\b/.test(text)) context.push(text);
        node = schema.nodes.opaque.create({ text, owner: own(block), presentation: block.presentation, displayText: block.displayText, include: block.include, count: block.count });
      } else if (block.kind === "cell" && !block.children?.length) {
        node = cellType(block).create(cellAttrs(block), schema.nodes.paragraph.create(null, inline(block, pos + 2)));
      } else if (block.role === "figure") {
        node = schema.nodes.figure.create({ owner: own(block), raw: snapshot.source.slice(block.from, block.to), image: block.image }, blocks(block.children || [], pos + 1, true));
      } else {
        const type = block.kind === "cell" ? cellType(block) : schema.nodes[block.kind] || schema.nodes.container;
        // Only the outermost block opens its source, without the line break that ends a pipe table.
        const sourced = !inside && (block.kind === "table" || block.role === "table-float" || block.role === "front-matter" || block.role === "listing" || block.role === "embedded");
        const source = sourced ? own({ from: block.from, to: block.from + snapshot.source.slice(block.from, block.to).trimEnd().length }) : null;
        const children = blocks(block.children || [], pos + 1, inside || sourced, block.ordered === true);

        const role = block.role === "front-matter" && block.children?.some(child => child.role === "title") ? "title-block"
          : block.role === "quote" || block.role === "footnote" ? block.role
          : block.documentBody === true ? "document" : block.list ? "list" : null;
        node = type.create(block.kind === "cell" ? cellAttrs(block) : { source, role }, children.length ? children : [schema.nodes.paragraph.create()]);
      }
      pos += node.nodeSize;
      last = node;
      result.push(node);
    });
    return result;
  };
  const content = blocks(snapshot.blocks);
  if (previousDoc) {
    content.forEach((node, index) => {
      const previousNode = previousDoc.maybeChild(index);
      if (previousNode?.eq(node)) content[index] = previousNode;
    });
  }
  const doc = schema.nodes.doc.create(null, content.length ? content : [schema.nodes.paragraph.create()]);
  let nativeFields = visualFields;
  if (!ordered || visualFields.length !== snapshot.fields.length) {
    const entries = new Map(visualFields.map(entry => [entry.field.id, entry]));
    nativeFields = snapshot.fields.map(field => entries.get(field.id)).filter(Boolean);
    if (nativeFields.length === visualFields.length && nativeFields.every((entry, index) => entry === visualFields[index])) nativeFields = visualFields;
  }
  return { doc, objects, nativeFields, visualFields, tasks, context: context.join("\0") };
}

/** Increment the projection for one character edit in a plain top-level prose block. */
export function incrementalProjection(previous, snapshot, index, change) {
  if (!previous || previous.nativeFields !== previous.visualFields || previous.tasks?.length ||
      previous.visualFields.length !== snapshot.fields.length) return null;
  const oldBlockNode = previous.doc?.maybeChild(index), newBlock = snapshot.blocks?.[index];
  if (!oldBlockNode || !newBlock || newBlock.kind !== "prose" || newBlock.task ||
      newBlock.children?.length || newBlock.role || oldBlockNode.type !== schema.nodes.paragraph ||
      oldBlockNode.attrs.kind !== "prose" || oldBlockNode.childCount !== 1) return null;
  const newBlockFields = newBlock.inline;
  if (newBlockFields?.length !== 1) return null;
  const newField = newBlockFields[0];
  const fieldIndex = Number(newField.id?.slice(1));
  const oldEntry = previous.visualFields[fieldIndex], oldField = oldEntry?.field;
  if (!oldEntry || !Number.isInteger(fieldIndex) || fieldIndex < 0 || oldField.id !== newField.id ||
      oldField.kind !== "prose" || oldField.marks?.length || oldField.extents?.length || oldField.task ||
      newField.kind !== "prose" || newField.marks?.length || newField.extents?.length || newField.task) return null;
  const oldText = visibleText(oldField);
  if (oldBlockNode.firstChild.text !== oldText || oldBlockNode.firstChild.marks.length) return null;
  const offset = change.from - oldField.from;
  if (oldText.slice(offset, offset + change.expected.length) !== change.expected) return null;
  const nextText = visibleText(newField);
  if (nextText.length !== oldText.length + change.insert.length - change.expected.length ||
      nextText !== oldText.slice(0, offset) + change.insert + oldText.slice(offset + change.expected.length)) return null;
  const delta = change.insert.length - change.expected.length;
  const newNode = oldBlockNode.copy(Fragment.from(nextText ? schema.text(nextText) : []));
  const doc = previous.doc.copy(previous.doc.content.replaceChild(index, newNode));
  const visualFields = previous.visualFields.map((entry, i) => {
    const field = snapshot.fields[i];
    const shift = i > fieldIndex ? delta : 0;
    const range = i === fieldIndex ? { ...entry.range, to: entry.range.to + delta }
      : shift ? { from: entry.range.from + shift, to: entry.range.to + shift } : entry.range;
    return { field, range };
  });
  const objects = new Map();
  for (const [id, object] of previous.objects) {
    const map = pos => pos <= change.from ? pos : pos >= change.to ? pos + delta : change.from + change.insert.length;
    objects.set(id, { from: map(object.from), to: map(object.to) });
  }
  return { ...previous, doc, objects, visualFields, nativeFields: visualFields };
}
