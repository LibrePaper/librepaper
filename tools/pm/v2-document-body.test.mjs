import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const wrap = body => `\\documentclass{article}\n\\begin{document}${body}\\end{document}\n`;
const body = snapshot => snapshot.blocks.find(block => snapshot.source.startsWith("\\begin{document}", block.from)).children;
const empties = snapshot => body(snapshot).filter(block => block.kind === "prose" && block.from === block.to);

// "◊" marks the caret in the sources below.
for (const newline of ["\n", "\r\n"]) {
  const native = text => text.replaceAll("\n", newline), name = `LaTeX body ${newline.length}`;
  const parse = text => parseDocument(native(wrap(text)), "latex");
  test(`${name}: blank lines between blocks count as at top level`, () => {
    for (const block of ["Before.", "\\[x^2\\]", "\\begin{verbatim}\nkept\n\\end{verbatim}", "\\maketitle"])
      for (const [count, expected] of [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2]])
        assert.equal(empties(parse(`\n${block}${"\n".repeat(count)}After.\n`)).length, expected, `${block} ${count}`);
  });
  test(`${name}: the lines of begin and end are not blank lines`, () => {
    for (const [count, expected] of [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2]])
      assert.equal(empties(parse(`${"\n".repeat(count)}Text.\n`)).length, expected, `start ${count}`);
    for (const [count, expected] of [[0, 0], [1, 0], [2, 0], [3, 1], [4, 1], [5, 2]])
      assert.equal(empties(parse(`\nText.${"\n".repeat(count)}`)).length, expected, `end ${count}`);
    for (const text of ["\n\nText.\n\n", "\nText.\n  ", "\n% note\n\nText.\n\n% note\n"])
      assert.deepEqual(body(parse(text)).map(block => block.kind), ["prose"], JSON.stringify(text));
  });
  test(`${name}: other environments are unchanged`, () => {
    const [quote] = body(parse("\n\\begin{quote}\nA.\n\n\n\nB.\n\\end{quote}\n"));
    assert.deepEqual(quote.children.map(block => block.inline[0].text), ["A.", "B."]);
  });
  test(`${name}: Enter puts the caret in the new paragraph`, () => {
    for (const [before, after, joins] of [
      ["\nText.◊\n", "\nText.\n\n◊\n", true],
      ["\nText.◊\n\n", "\nText.\n\n◊\n\n", true],
      ["\nText.◊", "\nText.\n\n◊\n\n", false],
      ["\nAlpha.◊\n\nBeta.\n", "\nAlpha.\n\n◊\n\nBeta.\n", true],
      ["\nAl◊pha.\n", "\nAl\n\n◊pha.\n", true],
    ]) {
      const marked = native(wrap(before)), wanted = native(wrap(after)), at = marked.indexOf("◊"), source = marked.replace("◊", "");
      const snapshot = parseDocument(source, "latex"), field = snapshot.fields.find(item => item.from < at && at <= item.to);
      const split = planEdit(snapshot, { kind: "split", id: field.id, from: at - field.from });
      assert.deepEqual([split?.source, split?.caret], [wanted.replace("◊", ""), wanted.indexOf("◊")], JSON.stringify(before));
      const fresh = parseDocument(split.source, "latex"), next = fresh.fields.find(item => item.from === split.caret);
      assert.equal(planEdit(fresh, { kind: "replace", id: next?.id, from: 0, to: 0, text: "M" })?.source, wanted.replace("◊", "M"), JSON.stringify(before));
      if (joins) assert.equal(planEdit(fresh, { kind: "join", id: next.id })?.source, source, JSON.stringify(before));
    }
  });
  test(`${name}: an empty body offers one place to type`, () => {
    for (const [before, after] of [
      ["", "\n\nT◊\n\n"], ["\n", "\n\nT◊\n\n"], ["\n\n", "\n\nT◊\n\n"], ["  ", "  \n\nT◊\n\n"], ["\n  \n", "\n  \n\nT◊\n\n"],
      ["\n% note\n", "\n% note\n\nT◊\n\n"], ["\n% note\n\n", "\n% note\n\nT◊\n\n"], ["\n% one\n\n% two\n", "\n% one\n\n% two\n\nT◊\n\n"],
    ]) {
      const snapshot = parse(before), [place, ...more] = body(snapshot), wanted = native(wrap(after)), label = JSON.stringify(before);
      assert.equal(more.length, 0, label);
      const plan = planEdit(snapshot, { kind: "replace", id: place.inline[0].id, from: 0, to: 0, text: "T" });
      assert.deepEqual([plan?.source, plan?.caret], [wanted.replace("◊", ""), wanted.indexOf("◊")], label);
      assert.equal(plan.changes.length, 1, label);
      assert.deepEqual([plan.changes[0].to, plan.changes[0].expected], [plan.changes[0].from, ""], label);
      assert.deepEqual(body(parseDocument(plan.source, "latex")).map(block => block.inline[0].text), ["T"], label);
    }
  });
}
