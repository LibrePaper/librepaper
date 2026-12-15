// The HTML each block was last drawn with, kept while a renderer compiles a
// block's new source. A pending block is drawn with it, so an edit does not
// flash the block to source. No DOM and no CodeMirror here, so it tests alone.

/**
 * A block drawn earlier: its range in the current text, its kind, the source
 * text its HTML was compiled for, and that HTML. A null source is a stand-in
 * for a block not compiled yet; it is never the source of any block's own text.
 * @typedef {{ from: number, to: number, kind: string, source: string | null, html: string }} KnownBlock
 */

/** @type {WeakMap<KnownBlock[], Map<string, KnownBlock[]>>} the entries of each list, by their source */
const indexes = new WeakMap();

/**
 * The known list with its ranges moved through an edit. Each range grows at
 * its ends, so a paragraph that an edit touches keeps its entry.
 * @param {KnownBlock[]} known
 * @param {(pos: number, assoc: number) => number} mapPos
 * @returns {KnownBlock[]}
 */
export function mapKnown(known, mapPos) {
  return known.map((entry) => ({ ...entry, from: mapPos(entry.from, -1), to: mapPos(entry.to, 1) }));
}

/**
 * The entries of a known list by their source. Built once per list.
 * @param {KnownBlock[]} known
 * @returns {Map<string, KnownBlock[]>}
 */
function bySource(known) {
  let index = indexes.get(known);
  if (!index) {
    index = new Map();
    for (const entry of known) {
      const list = index.get(entry.source);
      if (list) list.push(entry);
      else index.set(entry.source, [entry]);
    }
    indexes.set(known, index);
  }
  return index;
}

/**
 * The entry a pending block is drawn from, or null. An entry of the same kind
 * with the block's own source is current: its HTML is the block's. Otherwise
 * the entry of the same kind that overlaps or touches the block most stands in
 * for it, and is not current.
 * @param {KnownBlock[]} known
 * @param {{ from: number, to: number, kind: string }} block
 * @param {string} source the block's own text
 * @returns {{ entry: KnownBlock, current: boolean } | null}
 */
export function recall(known, block, source) {
  let nearest = null;
  for (const entry of bySource(known).get(source) ?? []) {
    if (entry.kind !== block.kind) continue;
    if (!nearest || Math.abs(entry.from - block.from) < Math.abs(nearest.from - block.from)) nearest = entry;
  }
  if (nearest) return { entry: nearest, current: true };

  let best = null;
  let bestOverlap = -1;
  for (const entry of known) {
    if (entry.kind !== block.kind) continue;
    if (entry.from > block.to || entry.to < block.from) continue;
    const overlap = Math.min(entry.to, block.to) - Math.max(entry.from, block.from);
    if (overlap > bestOverlap) {
      best = entry;
      bestOverlap = overlap;
    }
  }
  return best ? { entry: best, current: false } : null;
}
