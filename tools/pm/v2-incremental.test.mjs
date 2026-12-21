import assert from "node:assert/strict";
import test from "node:test";
import { incrementalSnapshot } from "../../web/tests/fixtures/legacy-visual/incremental.js";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { incrementalProjection, projection } from "../../web/tests/fixtures/legacy-visual/projection.js";
import { buildDocument } from "./v2-workload.mjs";

const plainSource = buildDocument("markdown", 512).source;
const plainAt = plainSource.indexOf("Plain 1 stays here as ordinary text.");

function apply(source, from, to, insert) {
  return {
    from, to, insert, expected: source.slice(from, to),
    source: source.slice(0, from) + insert + source.slice(to),
  };
}

function assertEquivalent(snapshot, projected, source) {
  const fresh = parseDocument(source, "markdown");
  const full = projection(fresh);
  assert.equal(snapshot.source, source);
  assert.deepEqual(snapshot.fields, fresh.fields);
  assert.deepEqual(snapshot.blocks, fresh.blocks);
  assert.deepEqual(snapshot.commentSpans, fresh.commentSpans);
  assert.deepEqual(projected.objects, full.objects);
  assert.deepEqual(projected.nativeFields, full.nativeFields);
  assert.deepEqual(projected.visualFields, full.visualFields);
  for (const entry of projected.nativeFields) {
    assert.equal(entry.field.source, source);
    assert.equal(snapshot.fields.find(field => field.id === entry.field.id), entry.field);
    assert.equal(source.slice(entry.field.from, entry.field.to), entry.field.text);
  }
  assert.deepEqual(projected.tasks, full.tasks);
  assert.equal(projected.context, full.context);
  assert.ok(projected.doc.eq(full.doc));
}

test("ordinary letter insertion and deletion incrementally match full Markdown parses", () => {
  let source = plainSource;
  let snapshot = parseDocument(source, "markdown");
  let projected = projection(snapshot);
  const at = plainAt + "Plain 1 s".length;
  for (const insert of ["x", ""]) {
    const change = apply(source, at, at + (insert ? 0 : 1), insert);
    const oldSource = source;
    const oldSnapshot = snapshot;
    const oldProjection = projected;
    const result = incrementalSnapshot(snapshot, change.source, change);
    assert.ok(result, "ordinary single-letter edit should use the incremental path");
    const nextProjection = incrementalProjection(projected, result.snapshot, result.index, change);
    assert.ok(nextProjection, "ordinary single-letter edit should project incrementally");
    assertEquivalent(oldSnapshot, oldProjection, oldSource);
    source = change.source;
    snapshot = result.snapshot;
    projected = nextProjection;
    assertEquivalent(snapshot, projected, source);
  }
});

test("repeated edits at distinct plain blocks preserve CRLF parses and projections", () => {
  let source = "# Heading\r\n\r\nFirst plain block.\r\n\r\nSecond plain block.\r\n\r\nThird plain block.\r\n\r\nTail.";
  let snapshot = parseDocument(source, "markdown");
  let projected = projection(snapshot);
  for (const [needle, offset, insert] of [["First", 3, "x"], ["Second", 3, " "], ["Third", 3, "z"]]) {
    const at = source.indexOf(needle) + offset;
    for (const edit of [insert, ""]) {
      const change = apply(source, at, edit ? at : at + 1, edit);
      const oldSource = source;
      const oldSnapshot = snapshot;
      const oldProjection = projected;
      const result = incrementalSnapshot(snapshot, change.source, change);
      assert.ok(result, "typing in an ordinary plain block should use the incremental path");
      const nextProjection = incrementalProjection(projected, result.snapshot, result.index, change);
      assert.ok(nextProjection, "ordinary plain block typing should project incrementally");
      assertEquivalent(oldSnapshot, oldProjection, oldSource);
      source = change.source;
      snapshot = result.snapshot;
      projected = nextProjection;
      assertEquivalent(snapshot, projected, source);
    }
  }
});

test("structural edits, other formats, and table cell edits fall back", () => {
  const markdown = parseDocument(plainSource, "markdown");
  const paragraphEnd = plainSource.indexOf("\n\n", plainAt);
  const structural = apply(plainSource, paragraphEnd, paragraphEnd, "\n");
  assert.equal(incrementalSnapshot(markdown, structural.source, structural), null);

  const typstSource = buildDocument("typst", 512).source;
  const typst = parseDocument(typstSource, "typst");
  const typstEdit = apply(typstSource, typstSource.indexOf("Plain 1") + 7, typstSource.indexOf("Plain 1") + 7, "x");
  assert.equal(incrementalSnapshot(typst, typstEdit.source, typstEdit), null);

  const cellAt = plainSource.indexOf("A1 | 1.0 |");
  assert.ok(cellAt >= 0);
  const cellEdit = apply(plainSource, cellAt + 1, cellAt + 1, "x");
  assert.equal(incrementalSnapshot(markdown, cellEdit.source, cellEdit), null);
});
test("edits before a hidden comment preserve Markdown link ownership and shifted offsets", () => {
  let source = "# Title\n\nA plain paragraph stays.\n\n<!-- hidden note -->\n\nRead [**bold** and *soft*](https://example.test).";
  let snapshot = parseDocument(source, "markdown");
  let projected = projection(snapshot);
  const comment = snapshot.commentSpans[0];
  assert.ok(comment);
  const initialCommentFrom = comment.from;
  const at = source.indexOf("plain") + 3;

  for (const insert of ["x", ""]) {
    const change = apply(source, at, at + (insert ? 0 : 1), insert);
    const result = incrementalSnapshot(snapshot, change.source, change);
    assert.ok(result, "ordinary edit before the comment should use the incremental path");
    const nextProjection = incrementalProjection(projected, result.snapshot, result.index, change);
    assert.ok(nextProjection);
    source = change.source;
    snapshot = result.snapshot;
    projected = nextProjection;
    assertEquivalent(snapshot, projected, source);

    const nextComment = snapshot.commentSpans[0];
    assert.equal(nextComment.from, initialCommentFrom + (insert ? 1 : 0));
    const linkMarks = [];
    projected.doc.descendants(node => node.marks.forEach(mark => {
      if (mark.type.name === "source_link") linkMarks.push(mark);
    }));
    assert.ok(linkMarks.length >= 2, "link spans multiple formatted fields");
    assert.equal(new Set(linkMarks.map(mark => mark.attrs.owner)).size, 1, "link keeps one literal owner");
    assert.equal([...projected.objects.keys()].filter(id => id === linkMarks[0].attrs.owner).length, 1);
  }
});

test("a multiline LaTeX environment name can change the surrounding Markdown blocks", () => {
  const source = "\\begin{\n\nWord\n\n}\n\\end{\n\nWorld\n\n}";
  const snapshot = parseDocument(source, "markdown");
  const change = apply(source, source.indexOf("Wor") + 3, source.indexOf("Wor") + 3, "l");
  assert.equal(incrementalSnapshot(snapshot, change.source, change), null);
  const fresh = parseDocument(change.source, "markdown");
  assert.deepEqual(fresh.blocks.map(block => block.kind), ["opaque"]);
});

test("plain edits after padded Markdown table cells fall back and hide exposed padding", () => {
  const source = "| left | right   |\n| --- | --- |\n| a | b   |\n\nPlain paragraph.\n\nTail.";
  const snapshot = parseDocument(source, "markdown", { caret: source.indexOf("b   |") + 3 });
  assert.ok(projection(snapshot).nativeFields.some(({ field }) => field.text === "b  "));
  const at = source.indexOf("paragraph") + 3;
  const change = apply(source, at, at, "x");
  assert.equal(incrementalSnapshot(snapshot, change.source, change), null);
  const fresh = projection(parseDocument(change.source, "markdown"));
  assert.ok(fresh.nativeFields.some(({ field }) => field.text === "b"));
  assert.ok(!fresh.nativeFields.some(({ field }) => field.text === "b  "));
});

test("a space that turns prose into a Roman numeral list requires full parsing", () => {
  const source = "# Title\n\nIII.Text\n\nTail.";
  const before = parseDocument(source, "markdown");
  const at = source.indexOf("Text");
  const change = apply(source, at, at, " ");
  assert.equal(before.blocks[1].kind, "prose");
  assert.equal(incrementalSnapshot(before, change.source, change), null);
  assert.equal(parseDocument(change.source, "markdown").blocks[1].kind, "item");
});
