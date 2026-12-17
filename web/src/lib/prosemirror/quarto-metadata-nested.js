// Literal prose in nested Quarto front matter: the slide footer, sidebar
// sections, book parts and the book title. The scanner reads only block maps
// and lists with single-line values. A tree with anything else has no fields.
const KINDS = [
  { kind: "footer", at: /^format\/revealjs\/footer$/ },
  { kind: "section", at: /^website\/sidebar(?:\/-)?(?:\/contents\/-)+\/section$/ },
  { kind: "part", at: /^book\/chapters\/-\/part$/ },
  { kind: "book-title", at: /^book\/title$/ },
];

const isPlain = value => value !== "" && value === value.trim() &&
  !/^[-?,|>{}[\]&*!'"%@`#~]|^(?:null|true|false)$|[ \t]#|:(?:[ \t]|$)/i.test(value);

// Quarto reads a section or a part that names a document as a link to it, so the
// scanner hides it, whatever its quotes.
const namesDocument = (kind, value) => (kind === "section" || kind === "part") && /\.(?:qmd|rmd|md|ipynb)\s*$/i.test(value);
function documentNames(doc) {
  let count = 0;
  for (let index = 0; index < doc.childCount && doc.child(index).type.name.startsWith("metadata_"); index++) {
    if (namesDocument(doc.child(index).attrs.kind, doc.child(index).textContent)) count++;
  }
  return count;
}
/** Whether the document shows a name that its source hides. Only a composition can leave one. */
export const showsDocumentName = doc => documentNames(doc) > 0;
/** Whether the transaction makes a shown title into a document name, which would take the field away from the user. */
export const addsDocumentName = tr => tr.docChanged && documentNames(tr.doc) > documentNames(tr.before);

/**
 * One single-line value as text, with the source offset of each position in it. An escape
 * takes two characters. Values with other escapes than \" and \\ or '' have none.
 */
function readValue(rest, start) {
  const quoted = /^(?:"((?:[^"\\]|\\["\\])*)"|'((?:[^']|'')*)')[ \t]*(?:#.*)?$/.exec(rest);
  const quote = quoted ? rest[0] : "", raw = quoted ? quoted[1] ?? quoted[2] : rest.replace(/[ \t]+$/, "");
  if (!quoted && !isPlain(raw)) return null;
  const units = raw.match(quote === '"' ? /\\?[^]/g : quote ? /'?[^]/g : /[^]/g) || [], offsets = [0];
  for (const unit of units) offsets.push(offsets.at(-1) + unit.length);
  const from = start + quote.length;
  return { value: units.map(unit => unit.at(-1)).join(""), from, to: from + raw.length, quote, offsets };
}

/** The fields below the top-level key at `lines[index]`, in source order. */
export function nestedMetadataFields(lines, index, offset) {
  const root = /^(format|website|book):(?: +(?:#.*)?)?\r?\n$/.exec(lines[index])?.[1];
  if (!root || lines.filter(line => line.startsWith(`${root}:`)).length > 1) return [];
  const fields = [];
  /** @type {any[]} */
  const stack = [{ indent: 0, path: root, keys: new Set() }];
  let blockIndent = null;
  offset += lines[index].length;
  for (let i = index + 1; i < lines.length - 1; offset += lines[i++].length) {
    const line = lines[i].replace(/\r?\n$/, ""), indent = /^ */.exec(line)[0].length;
    if (!line.trim() || blockIndent != null && indent > blockIndent) continue;
    blockIndent = null;
    if (/^ *#/.test(line)) continue;
    if (/^[^\s-]/.test(line)) break;
    const dashed = /^ *- /.test(line);
    const entry = /^ *(- +)?([A-Za-z_][\w-]*):(?: +([^\r\n]*))?$/.exec(line);
    if (!dashed && !entry) return [];
    const column = indent + (entry?.[1]?.length || 0);
    // A list may start in the column of the key that owns it.
    while (dashed ? stack.at(-1).indent > indent : stack.at(-1).indent >= column) stack.pop();
    let parent = stack.at(-1);
    // A line below a finished value continues that value.
    if (parent.leaf || (parent.column ??= indent) !== indent) return [];
    if (dashed) {
      parent = { indent: indent + 1, path: `${parent.path}/-`, keys: new Set(), column, leaf: !entry };
      stack.push(parent);
      if (/^ *- +[|>]/.test(line)) blockIndent = indent;
      if (!entry) continue;
    }
    const key = entry[2], rest = entry[3] || "", path = `${parent.path}/${key}`;
    if (parent.keys.has(key)) return [];
    parent.keys.add(key);
    stack.push({ indent: column, path, keys: new Set(), leaf: !/^(?:#|$)/.test(rest) });
    if (/^[|>]/.test(rest)) blockIndent = column;
    const kind = KINDS.find(({ at }) => at.test(path))?.kind;
    const value = kind && readValue(rest, offset + line.length - rest.length);
    if (value && !namesDocument(kind, value.value)) {
      fields.push({ ...value, kind, nested: true, fieldFrom: offset, fieldTo: offset + lines[i].length, line: offset });
    }
  }
  return fields;
}

/** The spelling of `value` inside the field's range, which keeps the quotes it has. Null for more than one line. */
export function encodeNestedMetadata(field, value) {
  if (/[\r\n]/.test(value)) return null;
  if (field.quote === "'") return value.replaceAll("'", "''");
  if (!field.quote && isPlain(value)) return value;
  const escaped = value.replace(/["\\]/g, "\\$&");
  return field.quote ? escaped : `"${escaped}"`;
}
