import assert from "node:assert/strict";
import test from "node:test";
import { EditorState } from "prosemirror-state";
import { Schema } from "prosemirror-model";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap, safePlainEdit } from "../../web/src/lib/prosemirror/positions.js";
import { createSnapshotCache } from "../../web/src/lib/prosemirror/snapshot.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const formats = {
  latex: String.raw`\documentclass{article}
\begin{document}
Alpha Beta.
\end{document}`,
  typst: "Alpha Beta.",
  markdown: "Alpha Beta.",
  quarto: "---\ntitle: Cached edit\n---\n\nAlpha Beta.\n",
};
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

function blockSummary(map) {
  return map.blocks.map(({ from, to, start, end, projectedStart, projectedEnd, node }) => ({
    from, to, start, end, projectedStart, projectedEnd,
    type: node.type.name, raw: node.attrs?.raw, text: node.textContent,
  }));
}

function assertEquivalentMaps(doc, source, format, actual) {
  const fresh = createPositionMap(docFor(source, format), source, format);
  assert.deepEqual(actual.spans || [], fresh.spans || [], `${format} comment spans`);
  assert.deepEqual(blockSummary(actual), blockSummary(fresh), `${format} block ownership`);
  for (let offset = 0; offset <= source.length; offset++) {
    for (const assoc of [-1, 1]) {
      assert.equal(actual.toVisual(offset, assoc), fresh.toVisual(offset, assoc), `${format} source ${offset}, assoc ${assoc}`);
    }
  }
  for (let pos = 0; pos <= doc.content.size; pos++) {
    for (const assoc of [-1, 1]) {
      assert.equal(actual.toSource(pos, assoc), fresh.toSource(pos, assoc), `${format} visual ${pos}, assoc ${assoc}`);
    }
  }
}

function makeInsertion(source, format, cache, sourceOffset, insert) {
  const base = cache.get(source);
  const visual = base.map.toVisual(sourceOffset, 1);
  assert.notEqual(visual, null, `${format}: source insertion point maps into Visual mode`);
  const before = EditorState.create({ schema, doc: base.doc });
  const after = before.apply(before.tr.insertText(insert, visual));
  const nextSource = source.slice(0, sourceOffset) + insert + source.slice(sourceOffset);
  const plan = {
    source: nextSource,
    changes: [{ from: sourceOffset, to: sourceOffset, expected: "", insert }],
  };
  return { base, before, after, plan, nextSource };
}

test("snapshot cache reuses one authoritative parse and map per source revision", () => {
  let parses = 0, maps = 0;
  const cache = createSnapshotCache({
    parse(value) { parses++; return docFor(value, "latex"); },
    map(doc, value) { maps++; return createPositionMap(doc, value, "latex"); },
  });
  const first = cache.get(formats.latex);
  assert.equal(cache.get(formats.latex), first);
  assert.equal(parses, 1);
  assert.equal(maps, 1);
});

test("repeated interior ASCII word typing stays equivalent without reparsing in all formats", () => {
  for (const [format, initialSource] of Object.entries(formats)) {
    let parses = 0;
    const directParse = value => docFor(value, format);
    const cache = createSnapshotCache({ parse(value) { parses++; return directParse(value); }, map: (doc, value) => createPositionMap(doc, value, format) });
    let liveDoc = cache.get(initialSource).doc;
    let currentSource = initialSource;
    let wordAt = initialSource.indexOf("Alpha") + 2;
    for (const character of ["x", "y", "z"]) {
      const base = cache.get(currentSource);
      const before = EditorState.create({ schema, doc: liveDoc });
      const visualAt = base.map.toVisual(wordAt);
      assert.notEqual(visualAt, null, format);
      const transaction = before.tr.insertText(character, visualAt);
      const after = before.apply(transaction);
      const nextSource = currentSource.slice(0, wordAt) + character + currentSource.slice(wordAt);
      const plan = { source: nextSource, changes: [{ from: wordAt, to: wordAt, expected: "", insert: character }] };
      const next = cache.advancePlainWordEdit({ source: currentSource, plan, beforeDoc: before.doc, afterDoc: after.doc, format, transactions: [transaction] });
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
    assertEquivalentMaps(fast.doc, currentSource, format, fast.map);
    assert.equal(cache.get(currentSource), fast);
    assert.equal(parses, 1, format);
  }
});

test("word-end typing before a space advances without calling the parse or map factories", () => {
  for (const [format, source] of Object.entries(formats)) {
    let parses = 0, maps = 0;
    const cache = createSnapshotCache({
      parse(value) { parses++; return docFor(value, format); },
      map(doc, value) { maps++; return createPositionMap(doc, value, format); },
    });
    const sourceOffset = source.indexOf("Alpha") + "Alpha".length;
    const edit = makeInsertion(source, format, cache, sourceOffset, "s");
    const advanced = cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    });
    assert.ok(advanced, `${format}: a letter typed at a word end before the space uses the fast path`);
    assert.equal(advanced.source, edit.nextSource);
    assert.equal(cache.get(edit.nextSource), advanced);
    assert.equal(parses, 1, `${format}: one parse for the unchanged paragraph`);
    assert.equal(maps, 1, `${format}: the incremental map is advanced without calling the map factory`);
    assert.equal(serialize(advanced.doc.toJSON(), format), edit.nextSource);
    assertEquivalentMaps(advanced.doc, edit.nextSource, format, advanced.map);
  }
});

test("sentence commas and alphanumeric paragraph-end typing advance", () => {
  for (const [format, source] of Object.entries(formats)) {
    const cache = createSnapshotCache({ parse: value => docFor(value, format), map: (doc, value) => createPositionMap(doc, value, format) });
    const wordEnd = source.indexOf("Alpha") + "Alpha".length;
    const punctuation = makeInsertion(source, format, cache, wordEnd, ",");
    const punctuated = cache.advancePlainWordEdit({
      source, plan: punctuation.plan, beforeDoc: punctuation.before.doc, afterDoc: punctuation.after.doc, format,
    });
    assert.ok(punctuated, `${format}: comma after a word uses the exact fast path`);
    assert.equal(serialize(punctuated.doc.toJSON(), format), punctuation.nextSource);
    assertEquivalentMaps(punctuated.doc, punctuation.nextSource, format, punctuated.map);

    const endFixtures = {
      latex: String.raw`\documentclass{article}
\begin{document}
Alpha Beta
\end{document}`,
      typst: "Alpha Beta",
      markdown: "Alpha Beta",
      quarto: "---\ntitle: End edit\n---\n\nAlpha Beta\n",
    };
    const endSource = endFixtures[format];
    const end = endSource.indexOf("Alpha Beta") + "Alpha Beta".length;
    const paragraphEnd = makeInsertion(endSource, format, cache, end, "x");
    const advanced = cache.advancePlainWordEdit({
      source: endSource, plan: paragraphEnd.plan, beforeDoc: paragraphEnd.before.doc, afterDoc: paragraphEnd.after.doc, format,
    });
    assert.ok(advanced, `${format}: alphanumeric typing at the final paragraph edge uses the fast path`);
    assert.equal(serialize(advanced.doc.toJSON(), format), paragraphEnd.nextSource);
    assertEquivalentMaps(advanced.doc, paragraphEnd.nextSource, format, advanced.map);
  }
});

test("ordinary prose with sentence colons and word-internal hyphens uses the exact fast path", () => {
  const fixtures = {
    latex: String.raw`\documentclass{article}
\begin{document}
Result: a well-known method.
\end{document}`,
    typst: "Result: a well-known method.",
    markdown: "Result: a well-known method.",
    quarto: "---\ntitle: Plain prose\n---\n\nResult: a well-known method.\n",
  };
  for (const [format, initialSource] of Object.entries(fixtures)) {
    let parses = 0, maps = 0;
    const cache = createSnapshotCache({
      parse(value) { parses++; return docFor(value, format); },
      map(doc, value) { maps++; return createPositionMap(doc, value, format); },
    });
    const colon = initialSource.lastIndexOf(":") + 1;
    const colonEdit = makeInsertion(initialSource, format, cache, colon, "xy");
    const afterColon = cache.advancePlainWordEdit({
      source: initialSource, plan: colonEdit.plan, beforeDoc: colonEdit.before.doc, afterDoc: colonEdit.after.doc, format,
    });
    assert.ok(afterColon, `${format}: insertion after sentence colon advances`);
    assert.equal(serialize(afterColon.doc.toJSON(), format), colonEdit.nextSource);
    assertEquivalentMaps(afterColon.doc, colonEdit.nextSource, format, afterColon.map);

    const hyphenOffset = colonEdit.nextSource.indexOf("well-known") + "well-".length + 1;
    const hyphenEdit = makeInsertion(colonEdit.nextSource, format, cache, hyphenOffset, "x");
    const afterHyphen = cache.advancePlainWordEdit({
      source: colonEdit.nextSource, plan: hyphenEdit.plan, beforeDoc: hyphenEdit.before.doc, afterDoc: hyphenEdit.after.doc, format,
    });
    assert.ok(afterHyphen, `${format}: insertion inside a word-internal hyphenated phrase advances`);
    assert.equal(serialize(afterHyphen.doc.toJSON(), format), hyphenEdit.nextSource);
    assertEquivalentMaps(afterHyphen.doc, hyphenEdit.nextSource, format, afterHyphen.map);
    assert.equal(parses, 1, `${format}: both safe edits reuse the initial parse`);
    assert.equal(maps, 1, `${format}: both safe edits advance the initial map`);
  }
});

test("URLs, Typst emoji, Markdown fences, and hard breaks keep the parse fallback", () => {
  const fixtures = [
    ["markdown", "Read https://example.test/docs now.", "https://"],
    ["typst", "A plain emoji 😀 remains outside the ASCII fast path.", "emoji"],
    ["markdown", "```text\nAlpha Beta\n```", "Alpha"],
    ["markdown", "Alpha  \nBeta.", "Alpha"],
  ];
  for (const [format, source, needle] of fixtures) {
    const cache = createSnapshotCache({ parse: value => docFor(value, format), map: (doc, value) => createPositionMap(doc, value, format) });
    const sourceOffset = source.indexOf(needle) + Math.min(2, needle.length);
    const edit = makeInsertion(source, format, cache, sourceOffset, "x");
    assert.equal(cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    }), null, `${format}: ${JSON.stringify(source)} declines fast advancement`);
  }
});

test("one internal prose space before existing whitespace uses the fast path in all formats", () => {
  const fixtures = {
    latex: String.raw`\documentclass{article}
\begin{document}
Chapter line 1: session-001
\end{document}`,
    typst: "Chapter line 1: session-001",
    markdown: "Chapter line 1: session-001",
    quarto: "---\ntitle: Space edit\n---\n\nChapter line 1: session-001\n",
  };
  for (const [format, source] of Object.entries(fixtures)) {
    let parses = 0, maps = 0;
    const cache = createSnapshotCache({
      parse(value) { parses++; return docFor(value, format); },
      map(doc, value) { maps++; return createPositionMap(doc, value, format); },
    });
    const sourceOffset = source.lastIndexOf("Chapter line 1:") + "Chapter line 1:".length;
    const edit = makeInsertion(source, format, cache, sourceOffset, " ");
    const advanced = cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    });
    assert.ok(advanced, `${format}: one space can be inserted before an existing space`);
    assert.equal(advanced.source, edit.nextSource);
    assert.equal(serialize(advanced.doc.toJSON(), format), edit.nextSource);
    assertEquivalentMaps(advanced.doc, edit.nextSource, format, advanced.map);
    assert.equal(parses, 1, `${format}: no reparse for a single prose space`);
    assert.equal(maps, 1, `${format}: no full map rebuild for a single prose space`);
  }
});

test("a pending word-final hyphen is safe before whitespace and resolves on the next letter", () => {
  const fixtures = {
    latex: String.raw`\documentclass{article}
\begin{document}
Chapter line 1: session 001
\end{document}`,
    typst: "Chapter line 1: session 001",
    markdown: "Chapter line 1: session 001",
    quarto: "---\ntitle: Hyphen edit\n---\n\nChapter line 1: session 001\n",
  };
  for (const [format, source] of Object.entries(fixtures)) {
    let parses = 0, maps = 0;
    const cache = createSnapshotCache({
      parse(value) { parses++; return docFor(value, format); },
      map(doc, value) { maps++; return createPositionMap(doc, value, format); },
    });
    const phrase = "Chapter line 1: session";
    const hyphenAt = source.lastIndexOf(phrase) + phrase.length;
    const hyphen = makeInsertion(source, format, cache, hyphenAt, "-");
    const afterHyphen = cache.advancePlainWordEdit({
      source, plan: hyphen.plan, beforeDoc: hyphen.before.doc, afterDoc: hyphen.after.doc, format,
    });
    assert.ok(afterHyphen, `${format}: a single pending word hyphen before whitespace advances`);
    assert.equal(serialize(afterHyphen.doc.toJSON(), format), hyphen.nextSource);
    assertEquivalentMaps(afterHyphen.doc, hyphen.nextSource, format, afterHyphen.map);

    const after = makeInsertion(hyphen.nextSource, format, cache, hyphenAt + 1, "x");
    const completed = cache.advancePlainWordEdit({
      source: hyphen.nextSource, plan: after.plan, beforeDoc: after.before.doc, afterDoc: after.after.doc, format,
    });
    assert.ok(completed, `${format}: the first following letter resolves the temporary hyphen`);
    assert.equal(serialize(completed.doc.toJSON(), format), after.nextSource);
    assertEquivalentMaps(completed.doc, after.nextSource, format, completed.map);
    assert.equal(parses, 1, `${format}: both hyphen keystrokes reuse the initial parse`);
    assert.equal(maps, 1, `${format}: both hyphen keystrokes advance the initial map`);
  }
});

test("space and hyphen edits at paragraph edges or hard breaks stay on the fallback path", () => {
  const fixtures = [
    ["markdown", "Alpha Beta", "Alpha Beta".length, " "],
    ["markdown", "Alpha  \nBeta.", "Alpha".length, "-"],
    ["markdown", "well-known phrase", "well".length + 1, " "],
    ["markdown", "word  \n", "word".length, "-"],
    ["typst", "ordinary text here", "ordinary".length + 1, "–"],
  ];
  for (const [format, source, offset, insert] of fixtures) {
    const cache = createSnapshotCache({ parse: value => docFor(value, format), map: (doc, value) => createPositionMap(doc, value, format) });
    const edit = makeInsertion(source, format, cache, offset, insert);
    assert.equal(cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    }), null, `${format}: ${JSON.stringify(insert)} at ${JSON.stringify(source)} declines fast advancement`);
  }
});

test("uncertain and whitespace edits decline the snapshot fast path", () => {
  for (const [format, source] of Object.entries(formats)) {
    const cache = createSnapshotCache({ parse: value => docFor(value, format), map: (doc, value) => createPositionMap(doc, value, format) });
    const sourceOffset = source.indexOf("Alpha") + 2;
    const edit = makeInsertion(source, format, cache, sourceOffset, "  ");
    assert.equal(cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    }), null, `${format}: whitespace typing declines the word-only fast path`);
  }
});

test("incremental maps retain spans and block ownership across sibling styles, comments, emoji and repeats", () => {
  const fixtures = {
    latex: String.raw`\documentclass{article}
\begin{document}
Alpha Beta.

Sibling \textbf{bold} and \emph{emphasis} same. % hidden review note

Emoji 😀 repeats same same.
\end{document}`,
    typst: "Alpha Beta.\n\nSibling *bold* and _emphasis_ same. // hidden review note\n\nEmoji 😀 repeats same same.",
    markdown: "Alpha Beta.\n\nSibling **bold** and *emphasis* same. <!-- hidden review note -->\n\nEmoji 😀 repeats same same.",
    quarto: "---\ntitle: Map comparison\n---\n\nAlpha Beta.\n\nSibling **bold** and *emphasis* same. <!-- hidden review note -->\n\nEmoji 😀 repeats same same.\n",
  };
  for (const [format, source] of Object.entries(fixtures)) {
    const cache = createSnapshotCache({ parse: value => docFor(value, format), map: (doc, value) => createPositionMap(doc, value, format) });
    const snapshot = cache.get(source);
    assert.ok(snapshot.map.spans?.length, `${format}: hidden comments retain native/projected spans`);
    const edit = makeInsertion(source, format, cache, source.indexOf("Alpha") + 2, "x");
    const advanced = cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    });
    assert.ok(advanced, `${format}: editing a plain paragraph before complex siblings uses the fast path`);
    assert.equal(serialize(advanced.doc.toJSON(), format), edit.nextSource);
    assert.match(serialize(advanced.doc.toJSON(), format), /hidden review note/);
    assertEquivalentMaps(advanced.doc, edit.nextSource, format, advanced.map);
  }
});

test("a long word-end edit sequence remains equivalent to fresh maps without recursive map growth", () => {
  const length = 64;
  for (const [format, initialSource] of Object.entries(formats)) {
    let parses = 0, maps = 0;
    const cache = createSnapshotCache({
      parse(value) { parses++; return docFor(value, format); },
      map(doc, value) { maps++; return createPositionMap(doc, value, format); },
    });
    let source = initialSource;
    let liveDoc = cache.get(source).doc;
    let sourceOffset = source.indexOf("Alpha") + "Alpha".length;
    for (let index = 0; index < length; index++) {
      const base = cache.get(source);
      const before = EditorState.create({ schema, doc: liveDoc });
      const visual = base.map.toVisual(sourceOffset, 1);
      assert.notEqual(visual, null, `${format} step ${index}: word end maps`);
      const transaction = before.tr.insertText("x", visual);
      const after = before.apply(transaction);
      const nextSource = source.slice(0, sourceOffset) + "x" + source.slice(sourceOffset);
      const plan = { source: nextSource, changes: [{ from: sourceOffset, to: sourceOffset, expected: "", insert: "x" }] };
      const next = cache.advancePlainWordEdit({ source, plan, beforeDoc: before.doc, afterDoc: after.doc, format, transactions: [transaction] });
      assert.ok(next, `${format} sequence step ${index} advances`);
      assert.equal(cache.get(nextSource), next);
      assertEquivalentMaps(next.doc, nextSource, format, next.map);
      assert.equal(serialize(next.doc.toJSON(), format), nextSource);
      source = nextSource;
      liveDoc = after.doc;
      sourceOffset++;
    }
    assert.equal(parses, 1, `${format}: the long sequence did not reparse`);
    assert.equal(maps, 1, `${format}: the long sequence did not call the full map factory`);
  }
});

test("commented, marked, and non-ASCII paragraphs fall back instead of using the plain fast path", () => {
  const fixtures = {
    latex: [formats.latex.replace("Alpha Beta.", String.raw`Alpha \textbf{Beta}. % note`), "Alpha"],
    typst: ["Alpha *Beta* and 😀.", "Alpha"],
    markdown: ["Alpha **Beta** and 😀.", "Alpha"],
    quarto: ["---\ntitle: Marked\n---\n\nAlpha **Beta** and 😀.\n", "Alpha"],
  };
  for (const [format, [source, needle]] of Object.entries(fixtures)) {
    const cache = createSnapshotCache({ parse: value => docFor(value, format), map: (doc, value) => createPositionMap(doc, value, format) });
    const sourceOffset = source.indexOf(needle) + needle.length;
    const edit = makeInsertion(source, format, cache, sourceOffset, "x");
    assert.equal(cache.advancePlainWordEdit({
      source, plan: edit.plan, beforeDoc: edit.before.doc, afterDoc: edit.after.doc, format,
    }), null, `${format}: syntax, comments or Unicode prevent the plain ASCII fast path`);
  }
});

test("repeated insertion at the start of an identical-letter run stays exact without reparsing", () => {
  const variants = {
    latex: {
      plain: String.raw`\documentclass{article}
\begin{document}
Alphaxxxxx Beta.

Sibling \textbf{bold} and \emph{emphasis} same.

Emoji 😀 repeats same same.
\end{document}`,
      commented: String.raw`\documentclass{article}
\begin{document}
Alphaxxxxx Beta.

Sibling paragraph. % sibling note

Tail paragraph.
\end{document}`,
    },
    typst: {
      plain: "Alphaxxxxx Beta.\n\nSibling *bold* and _emphasis_ same.\n\nEmoji 😀 repeats same same.",
      commented: "Alphaxxxxx Beta.\n\nSibling paragraph. // sibling note\n\nTail paragraph.",
    },
    markdown: {
      plain: "Alphaxxxxx Beta.\n\nSibling **bold** and *emphasis* same.\n\nEmoji 😀 repeats same same.",
      commented: "Alphaxxxxx Beta.\n\nSibling paragraph. <!-- sibling note -->\n\nTail paragraph.",
    },
    quarto: {
      plain: "---\ntitle: Repeated run\n---\n\nAlphaxxxxx Beta.\n\nSibling **bold** and *emphasis* same.\n\nEmoji 😀 repeats same same.\n",
      commented: "---\ntitle: Repeated run\n---\n\nAlphaxxxxx Beta.\n\nSibling paragraph. <!-- sibling note -->\n\nTail paragraph.\n",
    },
  };
  const repetitions = 20;
  for (const [format, examples] of Object.entries(variants)) {
    for (const [variant, initialSource] of Object.entries(examples)) {
      let parses = 0, maps = 0;
      const cache = createSnapshotCache({
        parse(value) { parses++; return docFor(value, format); },
        map(doc, value) { maps++; return createPositionMap(doc, value, format); },
      });
      let source = initialSource;
      let liveDoc = cache.get(source).doc;
      const sourceOffset = source.indexOf("Alpha") + "Alpha".length;
      for (let index = 0; index < repetitions; index++) {
        const base = cache.get(source);
        const before = EditorState.create({ schema, doc: liveDoc });
        const visual = base.map.toVisual(sourceOffset, 1);
        assert.notEqual(visual, null, `${format}/${variant} step ${index}: insertion boundary maps`);
        const after = before.apply(before.tr.insertText("x", visual));
        const nextSource = source.slice(0, sourceOffset) + "x" + source.slice(sourceOffset);
        const plan = { source: nextSource, changes: [{ from: sourceOffset, to: sourceOffset, expected: "", insert: "x" }] };
        const next = cache.advancePlainWordEdit({ source, plan, beforeDoc: before.doc, afterDoc: after.doc, format });
        assert.ok(next, `${format}/${variant} step ${index}: identical text does not obscure the splice position`);
        assert.equal(next.source, nextSource);
        assert.equal(serialize(next.doc.toJSON(), format), nextSource);
        assert.equal(cache.get(nextSource), next);
        assertEquivalentMaps(next.doc, nextSource, format, next.map);
        source = nextSource;
        liveDoc = after.doc;
      }
      assert.equal(parses, 1, `${format}/${variant}: repeated identical insertions never reparse`);
      assert.equal(maps, 1,
        `${format}/${variant}: untouched comment spans and literal offsets advance without rebuilding the position map`);
      assert.equal(source.slice(sourceOffset, sourceOffset + repetitions + 5), "x".repeat(repetitions + 5));
      assert.ok(source.includes("Sibling"), `${format}/${variant}: later source blocks stay in place`);
      if (variant === "plain") {
        assert.ok(source.includes("bold") && source.includes("emphasis") && source.includes("😀"),
          `${format}: sibling typography and emoji stay byte exact while the first paragraph grows`);
      }
    }
  }
});

for (const [name, corrupt] of [
  ['prefix', plan => ({...plan, source:'Z'+plan.source.slice(1)})],
  ['suffix', plan => ({...plan, source:plan.source.slice(0,-1)+'!'})],
  ['inserted segment', plan => ({...plan, source:plan.source.replace('Alpxha','Alpyha')})],
  ['extra length', plan => ({...plan, source:plan.source+'x'})],
  ['wrong expected', plan => ({...plan, changes:[{...plan.changes[0],expected:'x'}]})],
  ['non-string insertion', plan => ({...plan, changes:[{...plan.changes[0],insert:1}]})],
  ['string offset', plan => ({...plan, changes:[{...plan.changes[0],from:String(plan.changes[0].from)}]})],
]) test(`plain snapshot segment verification rejects ${name}`, () => {
  const source='Alpha Beta.\n\nFollowing paragraph.';
  const cache=createSnapshotCache({parse:value=>docFor(value,'markdown'),map:(doc,value)=>createPositionMap(doc,value,'markdown')});
  const edit=makeInsertion(source,'markdown',cache,3,'x');
  assert.equal(cache.advancePlainWordEdit({source,plan:corrupt(edit.plan),beforeDoc:edit.before.doc,afterDoc:edit.after.doc,format:'markdown'}),null);
  const valid=cache.advancePlainWordEdit({source,plan:edit.plan,beforeDoc:edit.before.doc,afterDoc:edit.after.doc,format:'markdown'});
  assert.equal(valid?.source,edit.nextSource,'a rejected supplied result does not poison a valid subsequent advance');
});

for (const insert of ['', 'p', 'longer']) test(`single-splice snapshot verifies replacement ${JSON.stringify(insert)}`,()=>{
  const source='Alpha Beta.\n\nFollowing paragraph.';
  const cache=createSnapshotCache({parse:value=>docFor(value,'markdown'),map:(doc,value)=>createPositionMap(doc,value,'markdown')});
  const base=cache.get(source),before=EditorState.create({schema,doc:base.doc});
  const from=2,to=4;
  const transaction=before.tr.insertText(insert,base.map.toVisual(from),base.map.toVisual(to));
  const after=before.apply(transaction);
  const expected=source.slice(0,from)+insert+source.slice(to);
  const plan={source:expected,changes:[{from,to,expected:source.slice(from,to),insert}]};
  const next=cache.advancePlainWordEdit({source,plan,beforeDoc:before.doc,afterDoc:after.doc,format:'markdown',transactions:[transaction]});
  assert.equal(next?.source,expected);
  assert.equal(next.doc.textContent,docFor(expected,'markdown').textContent);
});

const styledFixture = (format, style) => {
  const wrap = value => format === 'latex' ? `\\${style === 'bold' ? 'textbf' : 'emph'}{${value}}`
    : format === 'typst' ? `${style === 'bold' ? '*' : '_'}${value}${style === 'bold' ? '*' : '_'}`
      : `${style === 'bold' ? '**' : '*'}${value}${style === 'bold' ? '**' : '*'}`;
  const body=`Before ${wrap('Middleword')} beside ${wrap('Neighborword')} after.\n\nUntouched suffix paragraph.\n\nLast suffix paragraph.`;
  return format === 'latex' ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`
    : format === 'quarto' ? `---\ntitle: Styled snapshot\n---\n\n${body}\n` : body;
};
const snapshotComparableJSON = doc => {
  const json=doc.toJSON();
  // Cache documents deliberately invalidate only the root's original-source
  // shortcut. Compare every child attribute, mark attribute and source byte.
  json.attrs={...json.attrs,original:null};
  return json;
};
for(const format of ['latex','typst','markdown','quarto'])for(const style of ['bold','italic']) {
  test(`${format} ${style}: strictly interior word typing advances styled snapshots repeatedly`,()=>{
    let parses=0,maps=0;
    const cache=createSnapshotCache({parse:value=>{parses++;return docFor(value,format);},map:(doc,value)=>{maps++;return createPositionMap(doc,value,format);}});
    let source=styledFixture(format,style);
    let live=cache.get(source).doc;
    const initialSuffix=[];
    live.forEach(node=>{if(node.textContent.includes('suffix paragraph'))initialSuffix.push(JSON.stringify(node.toJSON()));});
    let word='Middleword';
    for(const letter of ['a','B','z','Q']) {
      const offset=source.indexOf(word)+3;
      const base=cache.get(source),before=EditorState.create({schema,doc:live});
      const visual=base.map.toVisual(offset,1);
      assert.equal(typeof visual,'number');
      const transaction=before.tr.insertText(letter,visual);
      const after=before.apply(transaction);
      const expected=source.slice(0,offset)+letter+source.slice(offset);
      const plan={source:expected,changes:[{from:offset,to:offset,expected:'',insert:letter}]};
      const next=cache.advancePlainWordEdit({source,plan,beforeDoc:before.doc,afterDoc:after.doc,format,transactions:[transaction]});
      assert.ok(next,'eligible marked word uses snapshot advancement');
      assert.equal(parses,1,'no full reparse');
      assert.equal(maps,1,'no full mapping');
      const fresh=docFor(expected,format);
      assert.deepEqual(snapshotComparableJSON(next.doc),snapshotComparableJSON(fresh));
      assert.equal(serialize(next.doc.toJSON(),format),expected);
      assertEquivalentMaps(next.doc,expected,format,next.map);
      const suffix=[];
      next.doc.forEach(node=>{if(node.textContent.includes('suffix paragraph'))suffix.push(JSON.stringify(node.toJSON()));});
      assert.deepEqual(suffix,initialSuffix,'suffix attributes and content remain untouched');
      assert.equal(next.doc.textContent.includes('Neighborword'),true);
      source=expected;live=after.doc;word=word.slice(0,3)+letter+word.slice(3);
    }
  });
  for(const corruption of ['prefix','suffix','expected','insert','offset'])test(`${format} ${style}: marked fast path rejects invalid ${corruption}`,()=>{
    const source=styledFixture(format,style);
    const cache=createSnapshotCache({parse:value=>docFor(value,format),map:(doc,value)=>createPositionMap(doc,value,format)});
    const base=cache.get(source),offset=source.indexOf('Middleword')+3;
    const before=EditorState.create({schema,doc:base.doc});
    const transaction=before.tr.insertText('x',base.map.toVisual(offset,1));
    const after=before.apply(transaction);
    const plan={source:source.slice(0,offset)+'x'+source.slice(offset),changes:[{from:offset,to:offset,expected:'',insert:'x'}]};
    if(corruption==='prefix')plan.source='!'+plan.source.slice(1);
    if(corruption==='suffix')plan.source=plan.source.slice(0,-1)+'!';
    if(corruption==='expected')plan.changes[0].expected='wrong';
    if(corruption==='insert')plan.changes[0].insert='y';
    if(corruption==='offset'){plan.changes[0].from++;plan.changes[0].to++;}
    assert.equal(cache.advancePlainWordEdit({source,plan,beforeDoc:before.doc,afterDoc:after.doc,format,transactions:[transaction]}) === null,true);
  });
}

for(const [text,at,insert,accepted] of [
  ['Alpha Beta',5,',',true],['Alpha Beta',5,'.',true],['Alpha',5,'.',true],
  ["A name",1,".",false],["III name",3,".",false],
  ['123 next',3,'.',false],['1 next',1,'.',false],['AlphaBeta',5,'.',false],
  ['Alpha.',5,'.',false],['Alpha Beta',5,'..',false],['www',3,'.',false],
  ['3Alpha next',6,'.',false],['Alpha Beta',5,';',false],
])test(`sentence punctuation fast path ${JSON.stringify([text,at,insert])}`,()=>{
  const next=text.slice(0,at)+insert+text.slice(at);
  assert.equal(safePlainEdit(text,next,{expected:'',insert},at,at),accepted);
});
for(const format of ['latex','typst','markdown','quarto'])test(`${format}: final word period advances with exact fresh mapping`,()=>{
  const source=format==='latex'?'\\begin{document}\nAlpha Beta\n\\end{document}':'Alpha Beta';
  const cache=createSnapshotCache({parse:value=>docFor(value,format),map:(doc,value)=>createPositionMap(doc,value,format)});
  const edit=makeInsertion(source,format,cache,source.indexOf('Beta')+4,'.');
  const next=cache.advancePlainWordEdit({source,plan:edit.plan,beforeDoc:edit.before.doc,afterDoc:edit.after.doc,format});
  assert.ok(next);
  assert.equal(serialize(next.doc.toJSON(),format),edit.nextSource);
  assertEquivalentMaps(next.doc,edit.nextSource,format,next.map);
});

for (const format of ['latex','typst','markdown','quarto']) {
  for (const style of ['plain','bold','italic']) for (const count of [1,2]) for (const eol of ['\n','\r\n']) {
    test(`${format}/${style}: ${count} untouched comment paragraphs, ${eol.length === 2 ? 'CRLF' : 'LF'} incremental mapping`,()=>{
      const styled = word => style === 'plain' ? word
        : format === 'latex' ? `\\${style === 'bold' ? 'textbf' : 'emph'}{${word}}`
          : format === 'typst' ? `${style === 'bold' ? '*' : '_'}${word}${style === 'bold' ? '*' : '_'}`
            : `${style === 'bold' ? '**' : '*'}${word}${style === 'bold' ? '**' : '*'}`;
      const middle = Array.from({length:count},(_,index)=> {
        const comment = format === 'latex' ? `% hidden note ${index+1}\nContinued middle prose.`
          : format === 'typst' ? `// hidden note ${index+1}\nContinued middle prose.`
            : `<!-- hidden note ${index+1} --> continued middle prose.`;
        return `Middle context ${index+1}. ${comment}`;
      }).join('\n\n');
      const body=`Earlier ${styled('Beforeword')} remains.\n\n${middle}\n\nLater ${styled('Afterword')} remains.\n\nFinal untouched suffix.`;
      let source=(format === 'latex' ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n` : body+'\n').replaceAll('\n',eol);
      let parses=0,maps=0;
      const cache=createSnapshotCache({parse:value=>{parses++;return docFor(value,format);},map:(doc,value)=>{maps++;return createPositionMap(doc,value,format);}});
      let live=cache.get(source).doc;
      assert.equal(cache.get(source).map.spans.length >= count,true,'actual hidden comments are present');
      const words={before:'Beforeword',after:'Afterword'};
      const initialSuffix=JSON.stringify(live.lastChild.toJSON());
      // Repeated edits on each side followed by alternation exercise shifts
      // of both native and projected offsets around untouched hidden spans.
      for(const [index,side] of ['before','before','after','after','before','after'].entries()) {
        const word=words[side],letter=String.fromCharCode(97+index);
        const offset=source.indexOf(word)+4;
        const base=cache.get(source);
        const before=EditorState.create({schema,doc:live});
        const transaction=before.tr.insertText(letter,base.map.toVisual(offset,1));
        const after=before.apply(transaction);
        const expected=source.slice(0,offset)+letter+source.slice(offset);
        const plan={source:expected,changes:[{from:offset,to:offset,expected:'',insert:letter}]};
        const next=cache.advancePlainWordEdit({source,plan,beforeDoc:before.doc,afterDoc:after.doc,format,transactions:[transaction]});
        assert.equal(Boolean(next),true,`${side} edit ${index} advances`);
        assert.equal(parses,1,'no full parse through cache');
        assert.equal(maps,1,'no full map through cache');
        const fresh=docFor(expected,format);
        assert.equal(JSON.stringify(snapshotComparableJSON(next.doc)),JSON.stringify(snapshotComparableJSON(fresh)),'all projected attributes/content match fresh parsing');
        assert.equal(serialize(next.doc.toJSON(),format),expected,'native comment spelling and CRLF remain exact');
        assertEquivalentMaps(next.doc,expected,format,next.map);
        const freshMap=createPositionMap(fresh,expected,format);
        assert.equal(JSON.stringify(next.map.spans),JSON.stringify(freshMap.spans),'native/projected hidden comment spans match');
        for(let native=0;native<=expected.length;native++)for(const assoc of [-1,1]) {
          assert.equal(next.map.toVisualCaret(native,assoc),freshMap.toVisualCaret(native,assoc),`caret native offset ${native}/${assoc}`);
        }
        assert.equal(JSON.stringify(next.doc.lastChild.toJSON()),initialSuffix,'untouched suffix attributes remain exact');
        words[side]=word.slice(0,4)+letter+word.slice(4);
        source=expected;live=after.doc;
      }
    });
  }
}
