import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "prosemirror-state";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const source = String.raw`\documentclass{article}
\begin{document}
Alpha Beta.
\end{document}`;
const toDoc = value => schema.nodeFromJSON(parse(value, "latex"));

test("snapshot cache reuses one authoritative parse and map per source revision", () => {
  let parses = 0, maps = 0;
  const cache = createSnapshotCache({
    parse(value) { parses++; return toDoc(value); },
    map(doc, value) { maps++; return createPositionMap(doc, value, "latex"); },
  });
  const first = cache.get(source);
  assert.equal(cache.get(source), first);
  assert.equal(parses, 1);
  assert.equal(maps, 1);
});

test("repeated interior ASCII word typing stays equivalent without reparsing in all formats", () => {
  const fixtures = {
    latex: source,
    typst: "Alpha Beta.",
    markdown: "Alpha Beta.",
    quarto: "---\ntitle: Cached edit\n---\n\nAlpha Beta.\n",
  };
  for (const [format, initialSource] of Object.entries(fixtures)) {
    let parses = 0;
    const directParse = value => schema.nodeFromJSON(parse(value, format));
    const cache = createSnapshotCache({ parse(value) { parses++; return directParse(value); }, map: (doc, value) => createPositionMap(doc, value, format) });
    let liveDoc = cache.get(initialSource).doc;
    let currentSource = initialSource;
    let wordAt = initialSource.indexOf("Alpha") + 2;
    for (const character of ["x", "y", "z"]) {
      const base = cache.get(currentSource);
      const before = EditorState.create({ schema, doc: liveDoc });
      const visualAt = base.map.toVisual(wordAt);
      assert.notEqual(visualAt, null, format);
      const after = before.apply(before.tr.insertText(character, visualAt));
      const nextSource = currentSource.slice(0, wordAt) + character + currentSource.slice(wordAt);
      const plan = { source: nextSource, changes: [{ from: wordAt, to: wordAt, expected: "", insert: character }] };
      const next = cache.advancePlainWordEdit({ source: currentSource, plan, beforeDoc: before.doc, afterDoc: after.doc, format });
      assert.ok(next, format);
      liveDoc = after.doc;
      currentSource = nextSource;
      wordAt++;
    }
    assert.equal(parses, 1, format);

    const fast = cache.get(currentSource);
    const fresh = directParse(currentSource);
    assert.equal(serialize(fast.doc.toJSON(), format), currentSource);
    assert.equal(serialize(fresh.toJSON(), format), currentSource);
    const freshMap = createPositionMap(fresh, currentSource, format);
    for (let position = 0; position <= fast.doc.content.size; position++) {
      for (const association of [-1, 1]) assert.equal(fast.map.toSource(position, association), freshMap.toSource(position, association), format);
    }
    assert.equal(cache.get(currentSource), fast);
    assert.equal(parses, 1, format);
  }
});

test("uncertain and nonword edits decline the snapshot fast path", () => {
  const cache = createSnapshotCache({ parse: toDoc, map: (doc, value) => createPositionMap(doc, value, "latex") });
  const base = cache.get(source);
  const before = EditorState.create({ schema, doc: base.doc });
  const wordAt = source.indexOf("Alpha") + 2;
  const visualAt = base.map.toVisual(wordAt);
  const after = before.apply(before.tr.insertText(" ", visualAt));
  const nextSource = source.slice(0, wordAt) + " " + source.slice(wordAt);
  assert.equal(cache.advancePlainWordEdit({
    source,
    plan: { source: nextSource, changes: [{ from: wordAt, to: wordAt, expected: "", insert: " " }] },
    beforeDoc: before.doc,
    afterDoc: after.doc,
    format: "latex",
  }), null);
});
