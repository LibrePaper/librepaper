const ownedItems = blocks => blocks.flatMap(block => [block, ...(block.inline || []), ...ownedItems(block.children || [])]);

/**
 * The one contiguous native range behind a visual selection, or null.
 * Pieces are in document order: `{id, from, to}` with native offsets local to a
 * field, or `{from, to}` with the source offsets of an opaque object.
 * A range inside a strong/em body stays bare text. A range that covers the
 * whole body, or crosses either delimiter, grows to the whole wrapper, so no
 * lone delimiter is ever copied. A link grows the same way, except that its
 * whole label is still only text: just crossing a label edge takes the link.
 * So does every other construct without a mark, such as \textsc{...}: the editor
 * shows its body as plain text, and cutting the whole body deletes only that.
 * One call may have several parts, each recorded with the same from and to: a
 * range inside any one part is text, and a range over two parts takes the call.
 * Hidden source inside the range is included.
 * @param {{source: string, fields: any[], blocks: any[]}} snapshot
 * @param {{id?: string, from: number, to: number}[]} pieces
 * @returns {{from: number, to: number} | null}
 */
export function sourceRange({ source, fields, blocks }, pieces) {
  let from = -1, to = 0;
  for (const piece of pieces) {
    const field = piece.id == null ? { from: 0, to: source.length } : fields.find(item => item.id === piece.id);
    if (!field || !Number.isInteger(piece.from) || !Number.isInteger(piece.to)) return null;
    const start = field.from + piece.from, end = field.from + piece.to;
    if (start < to || start < field.from || end <= start || end > field.to) return null;
    // An escape has no native position between its two ends.
    if (field.value != null && (start !== field.from || end !== field.to)) return null;
    if (from < 0) from = start;
    to = end;
  }
  if (from < 0) return null;
  const wrappers = ownedItems(blocks).flatMap(({ wrappers = [], calls = [], link }) => [...wrappers, ...calls,
    ...(link ? [{ from: link.from, to: link.to, bodyFrom: link.labelFrom, bodyTo: link.labelTo }] : [])]);
  const holds = ({ mark, bodyFrom, bodyTo }) => from >= bodyFrom && to <= bodyTo && (!mark || from > bodyFrom || to < bodyTo);
  for (let grown = true; grown;) {
    grown = false;
    for (const wrapper of wrappers) {
      if (to <= wrapper.from || from >= wrapper.to || from <= wrapper.from && to >= wrapper.to) continue;
      if (holds(wrapper) || !wrapper.mark && wrappers.some(part => !part.mark && part.from === wrapper.from && part.to === wrapper.to && holds(part))) continue;
      from = Math.min(from, wrapper.from);
      to = Math.max(to, wrapper.to);
      grown = true;
    }
  }
  return { from, to };
}
