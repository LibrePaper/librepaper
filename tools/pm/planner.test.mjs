import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { history, undo, redo } from "prosemirror-history";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const cases = [
  ["latex", String.raw`\documentclass{article}
\begin{document}
Alpha beta.
\end{document}`],
  ["typst", "#set text(lang: \"en\")\n\n= Title\n\nAlpha beta."],
  ["markdown", "---\ntitle: A paper\n---\n\n# Title\n\nAlpha beta."],
  ["quarto", "---\ntitle: A paper\nformat: html\n---\n\n# Title\n\nAlpha beta."],
];

function docFor(source, format) { return schema.nodeFromJSON(parse(source, format)); }

function textAt(doc, needle, occurrence = 0) {
  let found = null, seen = 0;
  doc.descendants((node, pos) => {
    if (found || !node.isText) return;
    let offset = -1, from = 0;
    while ((offset = node.text.indexOf(needle, from)) >= 0) {
      if (seen++ === occurrence) { found = { from: pos + offset, to: pos + offset + needle.length, node, offset }; return; }
      from = offset + Math.max(needle.length, 1);
    }
  });
  assert.ok(found, `missing visual text ${JSON.stringify(needle)} occurrence ${occurrence}`);
  return found;
}

const sourceOnlyAttrs = new Set([
  "raw", "original", "originalValue", "source", "sourceRanges", "sourceRange",
  "sourceOpen", "sourceClose", "sourceId", "sourceOrder", "format",
  "prefix", "suffix", "leading", "trailing", "offsets", "bodyStart", "bodyEnd",
]);
function semanticTree(node) {
  const attrs = Object.fromEntries(Object.entries(node.attrs || {})
    .filter(([key]) => !sourceOnlyAttrs.has(key))
    .sort(([a], [b]) => a.localeCompare(b)));
  if (attrs.listRanges) attrs.listRanges = attrs.listRanges.map(({ kind }) => kind);
  const marks = (node.marks || []).map(mark => ({
    type: mark.type.name,
    attrs: Object.fromEntries(Object.entries(mark.attrs || {})
      .filter(([key]) => !sourceOnlyAttrs.has(key))
      .sort(([a], [b]) => a.localeCompare(b))),
  })).sort((a, b) => a.type.localeCompare(b.type));
  return {
    type: node.type.name,
    ...(node.isText ? { text: node.text } : {}),
    ...(Object.keys(attrs).length ? { attrs } : {}),
    ...(marks.length ? { marks } : {}),
    ...(node.childCount ? { content: Array.from({ length: node.childCount }, (_, index) => semanticTree(node.child(index))) } : {}),
  };
}

function nthIndex(source, needle, occurrence) {
  let at = -1;
  for (let index = 0; index <= occurrence; index++) {
    at = source.indexOf(needle, at + 1);
    assert.notEqual(at, -1, `missing native text ${JSON.stringify(needle)} occurrence ${occurrence}`);
  }
  return at;
}

function runPlan(source, format, buildTransaction, before = null) {
  const initial = before || EditorState.create({ schema, doc: docFor(source, format) });
  const tr = buildTransaction(initial);
  const after = initial.apply(tr);
  const map = createPositionMap(docFor(source, format), source, format);
  const result = planTransaction({ before: initial, after, source, format, map, transactions: [tr] });
  return { result, before: initial, after, tr, map };
}

function expectPlan(source, format, buildTransaction, expected) {
  const { result } = runPlan(source, format, buildTransaction);
  assert.equal(result.source, expected);
  assert.ok(Array.isArray(result.changes));
  const rebuilt = [...result.changes].sort((a, b) => b.from - a.from).reduce((value, change) => {
    assert.equal(value.slice(change.from, change.to), change.expected, `${format} source guard [${change.from}, ${change.to})`);
    return value.slice(0, change.from) + change.insert + value.slice(change.to);
  }, source);
  assert.equal(rebuilt, expected, `${format} source splices reproduce planner output`);
  return result;
}

test("position maps resolve ordinary prose in all four native formats", () => {
  for (const [format, source] of cases) {
    const doc = docFor(source, format);
    const target = textAt(doc, "Alpha beta.");
    const sourceAt = source.indexOf("Alpha beta.");
    const map = createPositionMap(doc, source, format);
    assert.ok(Array.isArray(map.blocks), `${format} exposes block ownership`);
    for (let offset = 0; offset <= "Alpha beta.".length; offset++) {
      assert.equal(map.toSource(target.from + offset), sourceAt + offset, `${format} visual offset ${offset}`);
      assert.equal(map.toVisual(sourceAt + offset), target.from + offset, `${format} source offset ${offset}`);
    }
  }
});

test("position maps distinguish repeated words and retain exact inline atom ownership", () => {
  const source = String.raw`\begin{document}
Same \textbf{same}, then \unknown[wide]{nested {argument}} same.
\end{document}`;
  const doc = docFor(source, "latex");
  const map = createPositionMap(doc, source, "latex");
  const first = textAt(doc, "Same");
  const marked = textAt(doc, "same", 0);
  const last = textAt(doc, "same", 1);
  assert.equal(map.toSource(first.from), source.indexOf("Same"));
  assert.equal(map.toSource(marked.from), source.indexOf("same", source.indexOf("\\textbf")));
  assert.equal(map.toSource(last.from), source.lastIndexOf("same"));
  let opaque = null;
  doc.descendants((node, pos) => { if (node.type.name === "raw_inline") opaque = {node, pos}; });
  assert.ok(opaque, "unknown macro is one source-owned inline atom");
  const rawAt = source.indexOf(opaque.node.attrs.value);
  assert.equal(map.toSource(opaque.pos, -1), rawAt);
  assert.equal(map.toSource(opaque.pos + opaque.node.nodeSize, 1), rawAt + opaque.node.attrs.value.length);
  assert.equal(map.toVisual(rawAt), opaque.pos);
  assert.equal(map.toVisual(rawAt + opaque.node.attrs.value.length), opaque.pos + opaque.node.nodeSize);
});

test("localized typing plans against one owner in a long document", () => {
  const paragraphs = Array.from({ length: 1531 }, (_, index) => `Chapter line ${index + 1}: stable prose for mapping.`);
  const target = "PERFEDITTARGET editable warm-typing sentence.";
  const source = [`# Performance fixture`, "Stable unaffected paragraph.", target, ...paragraphs].join("\n\n");
  const insertion = target.indexOf("warm") + 2;
  const expected = source.replace(target, target.slice(0, insertion) + "X" + target.slice(insertion));
  expectPlan(source, "markdown", state => {
    const text = textAt(state.doc, target);
    return state.tr.insertText("X", text.from + insertion);
  }, expected);
});

test("editing a shortcut reference label makes its destination explicit", () => {
  for (const format of ["markdown", "quarto"]) {
    const source = format === "quarto"
      ? '---\ntitle: References\n---\n\nRead [Pandoc] for details.\n\n[Pandoc]: https://pandoc.org/MANUAL.html "Manual"\n'
      : 'Read [Pandoc] for details.\n\n[Pandoc]: https://pandoc.org/MANUAL.html "Manual"\n';
    for (const [build, label, expected] of [
      [state => {
        const target = textAt(state.doc, "Pandoc");
        return state.tr.replaceWith(target.from, target.to, schema.text("Zebra", target.node.marks));
      }, "Zebra", source.replace("[Pandoc]", "[Zebra][Pandoc]")],
      [state => {
        const target = textAt(state.doc, "Pandoc");
        return state.tr.insertText("Z", target.from + 1);
      }, "PZandoc", source.replace("[Pandoc]", "[PZandoc][Pandoc]")],
    ]) {
      expectPlan(source, format, build, expected);
      const rebuilt = docFor(expected, format);
      const edited = textAt(rebuilt, label);
      const link = edited.node.marks.find(mark => mark.type.name === "link");
      assert.equal(link?.attrs.destination, "https://pandoc.org/MANUAL.html");
      assert.equal(serialize(rebuilt.toJSON(), format), expected);
    }
  }
});

test("position mapping refuses positions inside grapheme clusters", () => {
  const source = "Cafe\u0301 😀 family 👩‍👩‍👧‍👦 end";
  const doc = docFor(source, "markdown");
  const map = createPositionMap(doc, source, "markdown");
  const text = textAt(doc, "Cafe\u0301 😀 family 👩‍👩‍👧‍👦 end");
  const combiningBoundary = source.indexOf("e\u0301") + 1;
  const surrogateBoundary = source.indexOf("😀") + 1;
  const joinerBoundary = source.indexOf("👩‍👩") + 2;
  assert.equal(map.toVisual(combiningBoundary), null);
  assert.equal(map.toVisual(surrogateBoundary), null);
  assert.equal(map.toVisual(joinerBoundary), null);
  assert.equal(map.toSource(text.from + combiningBoundary), null);
  assert.equal(map.toSource(text.from + surrogateBoundary), null);
  assert.equal(map.toSource(text.from + joinerBoundary), null);
  assert.equal(map.toVisual(source.indexOf("family")), text.from + source.indexOf("family"));
});

test("direct prose edits are minimal and preserve front matter and syntax in four formats", () => {
  for (const [format, source] of cases) {
    const target = textAt(docFor(source, format), "Alpha");
    const expected = source.replace("Alpha", "Omega");
    expectPlan(source, format, state => state.tr.insertText("Omega", target.from, target.to), expected);
  }
});

test("intermediate transactions map disjoint edits back to one source snapshot", () => {
  const source = String.raw`\begin{document}
Alpha and beta.
\end{document}`;
  const before = EditorState.create({schema, doc: docFor(source, "latex")});
  const alpha = textAt(before.doc, "Alpha");
  const first = before.tr.insertText("!", alpha.to);
  const middle = before.apply(first);
  const beta = textAt(middle.doc, "beta");
  const second = middle.tr.insertText("?", beta.to);
  const after = middle.apply(second);
  const result = planTransaction({
    before, after, source, format: "latex",
    map: createPositionMap(docFor(source, "latex"), source, "latex"),
    transactions: [first, second],
  });
  assert.equal(result.source, source.replace("Alpha and beta.", "Alpha! and beta?."));
  assert.equal(result.changes.length, 2);
});

test("LaTeX punctuation is escaped or the planner declines before committing", () => {
  const source = String.raw`\begin{document}
Percent here.
\end{document}`;
  const target = textAt(docFor(source, "latex"), "here");
  const {result} = runPlan(source, "latex", state => state.tr.insertText("%", target.from));
  if (typeof result.reason === "string") {
    assert.equal(result.source, undefined);
  } else {
    assert.equal(result.source, source.replace("here", String.raw`\%here`));
  }
});

test("section 5 active marks, mark boundaries, and spanning deletion keep delimiters", () => {
  const source = String.raw`\begin{document}
The \textbf{estimate} matters.
The \textbf{estimated effect} is significant.
\end{document}`;
  const doc = docFor(source, "latex");
  const estimate = textAt(doc, "estimate");
  expectPlan(source, "latex", state => state.tr.insertText("s", estimate.to), source.replace("estimate}", "estimates}"));

  const outside = textAt(doc, " matters.");
  expectPlan(source, "latex", state => state.tr.insert(outside.from, schema.text("s")), source.replace("estimate} matters", "estimate}s matters"));

  const deletionSource = String.raw`\begin{document}
The \textbf{estimated effect} is significant.
\end{document}`;
  const deletionDoc = docFor(deletionSource, "latex");
  const from = textAt(deletionDoc, "effect").from;
  const to = textAt(deletionDoc, "significant").to;
  expectPlan(deletionSource, "latex", state => state.tr.delete(from, to), String.raw`\begin{document}
The \textbf{estimated }.
\end{document}`);
});

test("hard-wrapped LaTeX editing retains semantic source whitespace", () => {
  const source = String.raw`\begin{document}
one
  two
\end{document}`;
  const target = textAt(docFor(source, "latex"), "two");
  expectPlan(source, "latex", state => state.tr.insertText("three", target.from, target.to), source.replace("two", "three"));
});

test("heading demotion changes only its native command and retains optional title and label", () => {
  const source = String.raw`\begin{document}
\section[Short]{Long}\label{sec:x}
\end{document}`;
  const doc = docFor(source, "latex");
  const headingPos = 0;
  const heading = doc.nodeAt(headingPos);
  assert.equal(heading.type.name, "heading");
  expectPlan(source, "latex", state => state.tr.setNodeMarkup(headingPos, undefined, { ...heading.attrs, level: 2, command: "subsection" }), source.replace("\\section", "\\subsection"));
});

test("editing a Typst display expression retains its label and adjacent prose", () => {
  const source = "Before.\n\n$\n  x &= y \\\n    &= w\n$ <eq-a>\n\nAfter.";
  const doc = docFor(source, "typst");
  let entry;
  doc.forEach((node, offset) => { if (node.type.name === "math_display") entry = {node, offset}; });
  assert.ok(entry);
  expectPlan(source, "typst", state => state.tr.setNodeMarkup(entry.offset, undefined, { ...entry.node.attrs, value: "x &= z \\\n    &= w" }), source.replace("x &= y", "x &= z"));
});

test("repeated macro output and literal formatted text keep distinct source owners", () => {
  const source = String.raw`\newcommand{\foo}{\textbf{same}}
\begin{document}
\foo{} and \textbf{same}.
\end{document}`;
  const doc = docFor(source, "latex");
  const literal = textAt(doc, "same");
  const macroStart = source.indexOf("\\foo{}");
  const literalStart = source.lastIndexOf("\\textbf{same}");
  const expected = source.slice(0, literalStart) + "\\textbf{other}" + source.slice(literalStart + "\\textbf{same}".length);
  expectPlan(source, "latex", state => state.tr.insertText("other", literal.from, literal.to), expected);
  assert.equal(source.slice(macroStart, macroStart + "\\foo{}".length), "\\foo{}");
});

test("joining a paragraph seam creates one word space and preserves the full undo source", () => {
  const source = "A\n\n\n\nB";
  const doc = docFor(source, "markdown");
  assert.equal(doc.childCount, 2);
  const boundary = doc.child(0).nodeSize;
  const result = runPlan(source, "markdown", state => state.tr.join(boundary)).result;
  assert.equal(result.source, "A B");
  let shift = 0;
  const inverses = [...result.changes].sort((a, b) => a.from - b.from).map(change => {
    const inverse = {from: change.from + shift, to: change.from + shift + change.insert.length, insert: change.expected, expected: change.insert};
    shift += change.insert.length - (change.to - change.from);
    return inverse;
  });
  const undoSource = inverses.sort((a, b) => b.from - a.from).reduce((value, change) => {
    assert.equal(value.slice(change.from, change.to), change.expected);
    return value.slice(0, change.from) + change.insert + value.slice(change.to);
  }, result.source);
  assert.equal(undoSource, source);
});

test("planner declines joins across source comments without changing their bytes", () => {
  const source = "A\n\n% keep this comment\n\nB";
  const doc = docFor(source, "latex");
  const after = schema.nodes.doc.create(doc.attrs, schema.nodes.paragraph.create(null, schema.text("A B")));
  const before = EditorState.create({schema, doc});
  const afterState = EditorState.create({schema, doc: after});
  const map = createPositionMap(doc, source, "latex");
  const result = planTransaction({before, after: afterState, source, format: "latex", map, transactions: [before.tr.replaceWith(0, doc.content.size, after.content)]});
  assert.equal(typeof result.reason, "string");
  assert.equal(result.source, undefined);
  assert.match(source, /% keep this comment/);
});

const sequenceCount = Number(process.env.PM_SEQUENCE_COUNT || 0);
test("seeded edit sequences plan, reparse, undo and redo around syntax and interleavings", {skip: !sequenceCount}, async t => {
  let sequences = 0;
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    let seed = 0x5eed + format.length * 977;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    const choose = () => random() >>> 16;
    for (let index = 0; index < sequenceCount; index++) {
      const suffix = (random() >>> 0).toString(36).slice(0, 5);
      const targetWord = `Echo-${suffix}`;
      const variant = choose() % 5;
      const prefix = format === "latex" ? String.raw`\begin{document}`
        : format === "quarto" ? `---\ntitle: Fuzz ${suffix}\n---`
          : "";
      const wrapLatex = body => `${prefix}\n${body}\n\\end{document}`;
      const wrapBody = body => format === "latex" ? wrapLatex(body)
        : format === "quarto" ? `${prefix}\n\n${body}` : body;
      const paragraph = format === "latex"
        ? `Alpha \\textbf{${targetWord}} ${targetWord} gamma.`
        : format === "typst" ? `Alpha *${targetWord}* ${targetWord} gamma.`
          : `Alpha **${targetWord}** ${targetWord} gamma.`;
      let body;
      if (variant === 0) {
        // Keep the original short marked-text family in the rotation.
        body = `Lead. ${paragraph}\nNested ${targetWord}. Tail.`;
      } else if (variant === 1) {
        // Repeated identical targets in nested structures exercise nth ownership.
        body = format === "latex"
          ? `\\begin{quote}\nLead. \\textbf{${targetWord}} ${targetWord} gamma.\nNested \\emph{${targetWord}} ${targetWord}. Tail.\n\\end{quote}`
          : format === "typst"
            ? `+ Lead. *${targetWord}* ${targetWord} gamma.\n  + Nested _${targetWord}_ ${targetWord}. Tail.`
            : `- Lead. **${targetWord}** ${targetWord} gamma.\n  - Nested *${targetWord}* ${targetWord}. Tail.`;
      } else if (variant === 2) {
        // Retain a hidden comment adjacent to, but outside, the edit target.
        const comment = format === "latex" ? "% keep this comment"
          : format === "typst" ? "// keep this comment" : "<!-- keep this comment -->";
        body = `${comment}\n\nLead. ${paragraph}\nNested ${targetWord}. Tail.`;
      } else {
        // Exercise prose before and after an unfinished expression.
        const malformed = format === "latex" ? String.raw`\unknown{unfinished`
          : format === "typst" ? "#unknown(unfinished"
            : "[unfinished link";
        const prose = `Lead. ${paragraph}\nNested ${targetWord}. Tail.`;
        body = variant === 3 ? `${prose}\n\n${malformed}` : `${malformed}\n\n${prose}`;
      }
      const initialSource = wrapBody(body);
      let source = initialSource;
      let state = EditorState.create({schema, doc: docFor(source, format), plugins: [history()]});
      const occurrence = choose() % (variant === 1 ? 4 : 3);
      const target = textAt(state.doc, targetWord, occurrence);
      const at = choose() % targetWord.length;
      const removedLength = 1 + choose() % Math.min(4, targetWord.length - at);
      const originalText = targetWord.slice(at, at + removedLength);
      const replacementLength = choose() % 7;
      let replacement = Array.from({length: replacementLength}, () => String.fromCharCode(97 + choose() % 26)).join("");
      if (replacement === originalText) replacement += "x";
      const localSourceAt = nthIndex(initialSource, targetWord, occurrence) + at;
      const expectedLocal = initialSource.slice(0, localSourceAt) + replacement + initialSource.slice(localSourceAt + removedLength);
      const firstResult = runPlan(source, format, current => current.tr.insertText(replacement, target.from + at, target.from + at + removedLength), state);
      assert.equal(typeof firstResult.result.reason, "undefined", `${format} sequence ${index} local edit rejected`);
      source = firstResult.result.source;
      assert.equal(source, expectedLocal, `${format} sequence ${index} local source`);
      state = firstResult.after;

      const fresh = docFor(source, format);
      fresh.check();
      assert.equal(serialize(fresh.toJSON(), format), source, `${format} sequence ${index} fresh parse`);
      assert.deepEqual(semanticTree(state.doc), semanticTree(fresh), `${format} sequence ${index} live/fresh semantic tree after local edit`);

      const remoteBefore = Boolean(choose() & 1);
      const anchor = textAt(state.doc, remoteBefore ? "Lead." : "Tail.");
      const anchorText = remoteBefore ? "Lead." : "Tail.";
      // Locate the authored anchor independently in the source for each stage:
      // a length-changing local edit shifts the trailing anchor only.
      const anchorStart = value => remoteBefore ? value.indexOf(anchorText) : value.lastIndexOf(anchorText);
      const remoteKind = index % 3; // Keep the prior insertion case in rotation.
      // Consume exactly one random draw as in the original insertion suite,
      // keeping all local targets and malformed inputs reproducible by index.
      const sample = choose();
      const unicode = ["e\u0301", "😀", "אבג", "عربي", "e\u0301😀אב", "👩🏽‍🔬", "🇨🇦"];
      const remoteText = remoteKind === 0 ? "!".repeat(1 + sample % 7)
        : remoteKind === 1 ? "" : unicode[sample % unicode.length].repeat(1 + (sample >>> 4) % 3);
      const remoteFrom = remoteKind === 0 ? anchorText.length : 0;
      const remoteTo = remoteKind === 0 ? anchorText.length : anchorText.length - 1;
      const expectedFirstRemote = value => {
        const at = anchorStart(value);
        return value.slice(0, at + remoteFrom) + remoteText + value.slice(at + remoteTo);
      };
      const expectedRemote = expectedFirstRemote(expectedLocal);
      const remoteTr = state.tr.insertText(remoteText, anchor.from + remoteFrom, anchor.from + remoteTo).setMeta("addToHistory", false);
      const remoteAfter = state.apply(remoteTr);
      const remoteMap = createPositionMap(docFor(source, format), source, format);
      const remotePlan = planTransaction({before: state, after: remoteAfter, source, format, map: remoteMap, transactions: [remoteTr]});
      assert.equal(typeof remotePlan.reason, "undefined", `${format} sequence ${index} interleaved edit rejected`);
      source = remotePlan.source;
      assert.equal(source, expectedRemote, `${format} sequence ${index} remote source`);
      state = remoteAfter;
      const remoteFresh = docFor(source, format);
      assert.equal(serialize(remoteFresh.toJSON(), format), source, `${format} sequence ${index} interleaving reparse`);
      assert.deepEqual(semanticTree(state.doc), semanticTree(remoteFresh), `${format} sequence ${index} live/fresh semantic tree after remote edit`);

      let undone;
      assert(undo(state, transaction => { undone = transaction; }), `${format} sequence ${index} undo available`);
      const undoAfter = state.apply(undone);
      const undoMap = createPositionMap(docFor(source, format), source, format);
      const undoPlan = planTransaction({before: state, after: undoAfter, source, format, map: undoMap, transactions: [undone]});
      assert.equal(typeof undoPlan.reason, "undefined", `${format} sequence ${index} undo rejected`);
      source = undoPlan.source;
      const expectedUndo = expectedFirstRemote(initialSource);
      assert.equal(source, expectedUndo, `${format} sequence ${index} independent undo result`);
      state = undoAfter;

      const undoFresh = docFor(source, format);
      assert.equal(serialize(undoFresh.toJSON(), format), source, `${format} sequence ${index} undo fresh parse`);
      assert.deepEqual(semanticTree(state.doc), semanticTree(undoFresh), `${format} sequence ${index} live/fresh semantic tree after undo`);

      // A second disjoint remote edit arrives after undo but before redo.
      // It must map through the history branch without clearing redo.
      const secondText = unicode[(sample >>> 8) % unicode.length];
      const secondAnchorText = remoteBefore ? "Tail." : "Lead.";
      const secondAnchor = textAt(state.doc, secondAnchorText);
      const expectedSecondRemote = value => {
        const at = remoteBefore ? value.lastIndexOf(secondAnchorText) : value.indexOf(secondAnchorText);
        return value.slice(0, at) + secondText + value.slice(at + secondAnchorText.length - 1);
      };
      const secondTr = state.tr.insertText(secondText, secondAnchor.from, secondAnchor.to - 1).setMeta("addToHistory", false);
      const secondAfter = state.apply(secondTr);
      const secondPlan = planTransaction({before: state, after: secondAfter, source, format,
        map: createPositionMap(docFor(source, format), source, format), transactions: [secondTr]});
      assert.equal(typeof secondPlan.reason, "undefined", `${format} sequence ${index} second remote edit rejected`);
      assert.equal(secondPlan.source, expectedSecondRemote(expectedUndo), `${format} sequence ${index} second remote source`);
      source = secondPlan.source;
      state = secondAfter;
      const secondFresh = docFor(source, format);
      assert.equal(serialize(secondFresh.toJSON(), format), source, `${format} sequence ${index} second remote reparse`);
      assert.deepEqual(semanticTree(state.doc), semanticTree(secondFresh), `${format} sequence ${index} semantic equality between undo and redo`);

      let redone;
      assert(redo(state, transaction => { redone = transaction; }), `${format} sequence ${index} redo available`);
      const redoAfter = state.apply(redone);
      const redoMap = createPositionMap(docFor(source, format), source, format);
      const redoPlan = planTransaction({before: state, after: redoAfter, source, format, map: redoMap, transactions: [redone]});
      assert.equal(typeof redoPlan.reason, "undefined", `${format} sequence ${index} redo rejected`);
      source = redoPlan.source;
      const expectedRedo = expectedSecondRemote(expectedFirstRemote(expectedLocal));
      assert.equal(source, expectedRedo, `${format} sequence ${index} independent redo result`);
      state = redoAfter;
      const redoFresh = docFor(source, format);
      assert.equal(serialize(redoFresh.toJSON(), format), source, `${format} sequence ${index} redo fresh parse`);
      assert.deepEqual(semanticTree(state.doc), semanticTree(redoFresh), `${format} sequence ${index} live/fresh semantic tree after redo`);
      sequences++;
    }
    assert.equal(sequences % sequenceCount, 0);
  }
  t.diagnostic(`${sequences} deterministic multi-step sequences across 4 formats`);
});
