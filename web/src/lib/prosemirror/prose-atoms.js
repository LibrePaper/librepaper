import { Mapping, StepMap, Transform } from "prosemirror-transform";
import { parse } from "./core.js";
import { logoSource } from "./markdown-raw-latex.js";
import { referenceSource } from "./markdown-references.js";
import { fingerprint } from "../prosemirror-shared/native.js";
import { createPositionMap } from "./positions.js";

/**
 * The source of an atom that reads like the words around it, or null for any other node. Edits plan it as that text.
 * This is the one place to add another kind. Code and citations are not among them.
 */
export const proseAtomSource = node => logoSource(node) ?? referenceSource(node);

/** The same node with text for each atom that `sourceAt` gives a source. A block that was unchanged still is, so it keeps its exact source. */
function withAtomsAsText(node, sourceAt, pos = -1) {
  const source = sourceAt(node, pos);
  if (source != null) return node.type.schema.text(source, node.marks);
  const children = [];
  node.forEach((child, offset) => children.push(withAtomsAsText(child, sourceAt, pos + 1 + offset)));
  if (children.every((child, index) => child === node.child(index))) return node;
  const next = node.type.create(node.attrs, children, node.marks);
  return node.attrs.original && node.attrs.original === fingerprint(node.toJSON())
    ? next.type.create({ ...next.attrs, original: fingerprint(next.toJSON()) }, next.content, next.marks) : next;
}

/** Styled atoms as text, as they read back, so that one wrapper covers them and the words beside them. */
export const styledAtomsAsText = node => withAtomsAsText(node, child => child.marks.length ? proseAtomSource(child) : null);

/** A difference that ends inside a removed atom covers all of it, so that no part of its source stays behind as it is. */
const coverAtoms = atoms => ({ from, beforeTo, afterTo }) => {
  let grown = 0;
  for (const { pos, size } of atoms) {
    const start = pos + grown, end = start + size, more = Math.max(0, end - beforeTo);
    grown += size - 1;
    if (start > beforeTo || end < from) continue;
    from = Math.min(from, start);
    beforeTo += more;
    afterTo += more;
  }
  return { from, beforeTo, afterTo };
};

/**
 * The same edit with each prose atom that it removes or replaces shown as text, so that every plan treats it like the
 * words around it. Other atoms, and those that the edit inserts, stay objects. Null when it removes none.
 */
export function removedAtomsAsText({ before, source, format, map, transactions }) {
  if (format !== "markdown" && format !== "quarto") return null;
  const steps = transactions.flatMap(tr => (tr.steps || []).map((step, index) => ({ doc: tr.docs?.[index], map: step.getMap() })));
  const atoms = [];
  steps.forEach((step, index) => step.map.forEach((from, to) => {
    if (to > from) step.doc?.nodesBetween(from, to, (node, pos) => {
      const text = proseAtomSource(node);
      if (text == null) return;
      const at = new Mapping(steps.slice(0, index).map(item => item.map)).invert().mapResult(pos, 1);
      // An atom that the batch itself inserted has no source yet.
      if (!at.deletedAfter) atoms.push({ pos: at.pos, size: text.length });
    });
  }));
  if (!atoms.length) return null;
  const places = new Set(atoms.map(({ pos }) => pos)), next = [];
  const removed = (node, pos) => places.has(pos) ? proseAtomSource(node) : null;
  const doc = withAtomsAsText(before.doc, removed);
  let current = doc, left = atoms.sort((a, b) => a.pos - b.pos);
  for (const tr of transactions) {
    const shown = Object.assign(new Transform(current), { getMeta: key => tr.getMeta?.(key) });
    for (const step of tr.steps) {
      const moved = step.map(new StepMap(left.flatMap(({ pos, size }) => [pos, 1, size])));
      if (!moved || shown.maybeStep(moved).failed) return null;
      const stepMap = step.getMap();
      left = left.map(({ pos, size }) => ({ at: stepMap.mapResult(pos, 1), size }))
        .filter(({ at }) => !at.deletedAfter).map(({ at, size }) => ({ pos: at.pos, size }));
    }
    next.push(shown);
    current = shown.doc;
  }
  // The live document can be older than the source, so the map reads the parsed blocks that it already holds.
  const first = map.blocks.find(block => !/^metadata_/.test(block.node.type.name)), start = first?.projectedStart ?? first?.start;
  const prefix = start == null ? parse(source, format).attrs.prefix : source.slice(0, start);
  const parsed = doc.type.create({ ...doc.attrs, prefix }, Array.from(map.blocks, block => withAtomsAsText(block.node, removed, block.from)));
  return { before: { doc }, after: { doc: current }, map: createPositionMap(parsed, source, format), transactions: next, cover: coverAtoms(atoms) };
}
