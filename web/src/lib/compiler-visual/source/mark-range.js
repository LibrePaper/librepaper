import { isMarkdownFamily } from "../../prosemirror-shared/formats.js";
import { nativeField } from "./field-spelling.js";
import { edge } from "../../prosemirror-shared/graphemes.js";
import { planEdit } from "./model.js";
import { parseDocument } from "./parse.js";
import { alternativeStyleDelimiter, scriptMark, styleDelimiter, styleExtents, styleMarks } from "../../prosemirror-shared/styles.js";

const eligible = field => nativeField(field) && ["prose", "heading", "cell", "item"].includes(field.kind);
const whitespace = text => /^\s*$/u.test(text);
const splitsWord = (source, offset) => /[\p{L}\p{N}\p{M}]$/u.test(source.slice(Math.max(0, offset - 2), offset)) &&
  /^[\p{L}\p{N}\p{M}]/u.test(source.slice(offset, offset + 2));

function selection(snapshot, pieces, allowEmbedded = false) {
  const selected = new Map();
  for (const { id, from, to } of pieces) {
    const field = id && snapshot.fields[Number(id.slice(1))];
    const embedded = allowEmbedded && pieces.length === 1 && field?.codec === "embedded" && !field.marks.includes("code");
    if (!field || field.id !== id || !(eligible(field) || embedded) || from >= to ||
        !edge(field.text, from) || !edge(field.text, to) ||
        field.value != null && (from !== 0 || to !== field.text.length)) continue;
    selected.set(id, [from, to]);
  }
  return selected;
}

export function markState(snapshot, pieces) {
  const spans = [...selection(snapshot, pieces, true)].map(([id, [from, to]]) => {
    const field = snapshot.fields[Number(id.slice(1))];
    return { field, value: field.value ?? field.text.slice(from, to) };
  }).filter(({ value }) => !whitespace(value));
  const activeMarks = [], mixedMarks = [];
  for (const mark of styleMarks) {
    const count = spans.filter(({ field }) => field.marks.includes(mark)).length;
    if (count) (count === spans.length ? activeMarks : mixedMarks).push(mark);
  }
  return { activeMarks, mixedMarks };
}

function atomsFor(inline, selected, source) {
  return inline.flatMap(item => {
    const { from, to } = item;
    const extents = styleExtents(item);
    const marks = item.marks || extents.map(extent => extent.mark);
    const range = selected.get(item.id);
    const text = source.slice(from, to);
    if (!eligible(item) || item.value != null) {
      return [{ from, to, item, extents, marks, selected: Boolean(range), space: item.id && whitespace(item.value ?? text) }];
    }
    const edges = new Set([0, text.length, ...(range || [])]);
    for (const match of text.matchAll(/\s+/gu)) {
      edges.add(match.index);
      edges.add(match.index + match[0].length);
    }
    const cuts = [...edges].sort((a, b) => a - b);
    return cuts.slice(1).map((end, index) => {
      const start = cuts[index];
      return { from: from + start, to: from + end, item, extents, marks,
        selected: Boolean(range && start >= range[0] && end <= range[1]), space: whitespace(text.slice(start, end)) };
    });
  });
}

function changeMarks(atoms, mark, remove, format) {
  for (const atom of atoms) {
    if (!atom.selected) continue;
    if (remove) atom.marks = atom.marks.filter(value => value !== mark);
    else if (atom.space && isMarkdownFamily(format) && scriptMark(mark)) continue;
    else atom.marks = [...new Set([...atom.marks.filter(value => !scriptMark(mark) || !scriptMark(value)), mark])];
  }
}

// Include an existing wrapper when the selection cuts it, or when applying
// the same mark immediately beside it would make two runs touch.
function affectedRuns(atoms, mark, remove) {
  const affected = new Set(atoms.filter(atom => atom.selected));
  const extents = new Set();
  const include = atom => {
    affected.add(atom);
    for (const extent of atom.extents) extents.add(extentKey(extent));
  };
  for (const atom of affected) include(atom);
  for (let grew = true; grew;) {
    grew = false;
    for (let index = 0; index < atoms.length; index++) {
      const atom = atoms[index];
      if (affected.has(atom)) continue;
      const left = atoms[index - 1], right = atoms[index + 1];
      const adjacent = !remove && atom.extents.some(extent => extent.mark === mark &&
        (left && affected.has(left) && left.to === extent.from || right && affected.has(right) && extent.to === right.from));
      if (adjacent || atom.extents.some(extent => extents.has(extentKey(extent)))) {
        include(atom);
        grew = true;
      }
    }
  }
  const runs = [];
  let run;
  for (const atom of atoms) {
    if (!affected.has(atom)) run = undefined;
    else if (run) run.push(atom);
    else runs.push(run = [atom]);
  }
  return runs;
}

const extentKey = extent => `${extent.from}:${extent.to}:${extent.mark}`;

function delimiters(source, format, mark, known, attempt) {
  if (attempt && (format === "typst" || isMarkdownFamily(format) && (mark === "em" || attempt === 2))) {
    const alternative = alternativeStyleDelimiter(format, mark);
    if (alternative) return alternative;
  }
  return known ? [source.slice(known.from, known.bodyFrom), source.slice(known.bodyTo, known.to)] : styleDelimiter(format, mark);
}

export function inlineChanges(source, format, atoms, attempt, spellingsSource = source, preferred = new Map()) {
  const extents = new Map();
  const known = new Map(preferred);
  for (const atom of atoms) for (const extent of atom.extents) {
    extents.set(extentKey(extent), extent);
    if (!known.has(extent.mark)) known.set(extent.mark, extent);
  }

  const edits = new Map();
  const at = from => {
    if (!edits.has(from)) edits.set(from, { from, to: from, insert: "" });
    return edits.get(from);
  };
  for (const { from, to, bodyFrom, bodyTo } of extents.values()) {
    at(from).to = bodyFrom;
    at(bodyTo).to = to;
  }

  // Coalesce whitespace into a style run only when both adjacent text runs carry it.
  const continuous = (left, right) => {
    let pos = left.to;
    while (pos < right.from && edits.get(pos)?.to > pos) pos = edits.get(pos).to;
    return pos === right.from;
  };
  const spaces = new Map();
  for (let index = 0; index < atoms.length; index++) {
    const first = atoms[index];
    if (!first.space) continue;
    let end = index + 1;
    while (atoms[end]?.space && continuous(atoms[end - 1], atoms[end])) end++;
    const left = atoms[index - 1], right = atoms[end];
    for (const atom of atoms.slice(index, end)) {
      spaces.set(atom, atom.marks.filter(mark => !styleMarks.includes(mark) ||
        left && right && continuous(left, first) && continuous(atoms[end - 1], right) &&
        left.marks.includes(mark) && right.marks.includes(mark)));
    }
    index = end - 1;
  }

  let stack = [], previous;
  function closeTo(length) {
    while (stack.length > length) at(previous.to).insert += stack.pop().close;
  }
  for (const atom of atoms) {
    if (previous && !continuous(previous, atom)) closeTo(0);
    const wanted = (spaces.get(atom) || atom.marks).filter(mark => styleMarks.includes(mark));
    let shared = 0;
    while (shared < stack.length && wanted.includes(stack[shared].mark)) shared++;
    closeTo(shared);
    for (const mark of atom.space ? [] : wanted) {
      if (stack.some(entry => entry.mark === mark)) continue;
      const extent = atom.extents.find(item => item.mark === mark);
      const [open, close] = delimiters(spellingsSource, format, mark, extent || known.get(mark), attempt);
      at(atom.from).insert += open;
      stack.push({ mark, close });
    }
    previous = atom;
  }
  closeTo(0);
  return [...edits.values()];
}

function combineChanges(source, edits) {
  const combined = [];
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    const last = combined.at(-1);
    if (last && edit.from <= last.to) {
      last.to = Math.max(last.to, edit.to);
      last.insert += edit.insert;
    } else combined.push({ ...edit });
  }
  return combined.flatMap(({ from, to, insert }) => {
    let expected = source.slice(from, to);
    if (expected === insert) return [];
    let prefix = 0, suffix = 0;
    while (prefix < expected.length && prefix < insert.length && expected[prefix] === insert[prefix]) prefix++;
    while (suffix < expected.length - prefix && suffix < insert.length - prefix &&
        expected[expected.length - suffix - 1] === insert[insert.length - suffix - 1]) suffix++;
    expected = expected.slice(prefix, expected.length - suffix);
    return [{ from: from + prefix, to: to - suffix, expected, insert: insert.slice(prefix, insert.length - suffix) }];
  });
}

// Compare the parsed block structure, every protected inline item, and the
// native text and mark sets of text runs. Parser field breaks can move on splices.
function signature(blocks, source, planned) {
  return blocks.map(block => {
    const runs = [];
    if (block.inline) {
      const atoms = planned?.get(block) || atomsFor(block.inline, new Map(), source);
      for (const { item, from, to, marks, space } of atoms) {
        const owners = (item.extents || []).filter(extent => !extent.mark).map(extent => [
          extent.link || extent.code || extent.note || null,
          source.slice(extent.from, extent.bodyFrom), source.slice(extent.bodyTo, extent.to),
        ]);
        const value = item.value ?? source.slice(from, to);
        const shape = JSON.stringify([item.kind, item.codec, owners, space ? [] : [...new Set(marks)].sort(), item.presentation]);
        const previous = runs.at(-1);
        if (item.id && item.value == null && previous?.[0] === shape && previous[2]) previous[1] += value;
        else runs.push([shape, value, Boolean(item.id && item.value == null)]);
      }
    }
    return [block.kind, block.role, block.level, block.presentation, block.text, runs,
      block.children && signature(block.children, source, planned)];
  });
}

export function planMarkRange(snapshot, pieces, mark) {
  const { source, format } = snapshot;
  if (!styleDelimiter(format, mark)) return null;
  const selected = selection(snapshot, pieces, true);
  if (pieces.length === 1 && selected.size === 1) {
    const [[id, [from, to]]] = selected;
    const field = snapshot.fields[Number(id.slice(1))];
    if (field.codec === "embedded") {
      const text = field.text.slice(from, to);
      if (!text.trim()) return null;
      return planEdit(snapshot, { kind: "mark", id, mark,
        from: from + text.length - text.trimStart().length, to: from + text.trimEnd().length });
    }
  }
  const state = markState(snapshot, pieces);
  if (![...selected].some(([id, [from, to]]) => {
    const field = snapshot.fields[Number(id.slice(1))];
    return !whitespace(field.value ?? field.text.slice(from, to));
  })) return null;
  const planned = new Map(), runs = [];
  const remove = state.activeMarks.includes(mark);
  const visit = blocks => {
    for (const block of blocks) {
      if (block.inline?.some(item => selected.has(item.id))) {
        const atoms = atomsFor(block.inline, selected, source);
        if (atoms.some(atom => atom.selected && !atom.space)) {
          runs.push(...affectedRuns(atoms, mark, remove));
          changeMarks(atoms, mark, remove, format);
          planned.set(block, atoms);
        }
      }
      if (block.children) visit(block.children);
    }
  };
  visit(snapshot.blocks);
  const wanted = JSON.stringify(signature(snapshot.blocks, source, planned));
  let stop = 0;
  let inWord = false;
  for (const [id, [from, to]] of selected) {
    const start = snapshot.fields[Number(id.slice(1))].from;
    stop = Math.max(stop, start + to);
    inWord ||= format === "typst" && (splitsWord(source, start + from) || splitsWord(source, start + to));
  }
  // Typst's `*` and `_` are only markup at word boundaries. The editor
  // parser accepting a candidate does not make intraword markers valid Typst.
  const attempts = inWord ? [1] : [0, 1, 2];
  for (const attempt of attempts) {
    const edits = runs.flatMap(atoms => inlineChanges(source, format, atoms, attempt));
    const changes = combineChanges(source, edits);
    if (!changes.length) continue;
    let result = "", from = 0, caret = stop;
    for (const change of changes) {
      result += source.slice(from, change.from) + change.insert;
      from = change.to;
      if (change.from < stop) caret += change.insert.length - change.expected.length;
    }
    result += source.slice(from);
    const parsed = parseDocument(result, format);
    if (JSON.stringify(signature(parsed.blocks, result)) === wanted) return { source: result, changes, caret };
  }
  return null;
}
