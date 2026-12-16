import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const VOCAB = ["echo", "echoes", "ech", "choe"];
const md = w => `${w[0]} **${w[1]} *${w[2]}* ${w[3]}** ${w[4]} *${w[5]}* end.`;
const renders = {
  latex: w => `\\documentclass{article}\n\\begin{document}\n${w[0]} \\textbf{${w[1]} \\emph{${w[2]}} ${w[3]}} ${w[4]} \\emph{${w[5]}} end.\n\\end{document}`,
  typst: w => `${w[0]} *${w[1]} _${w[2]}_ ${w[3]}* ${w[4]} _${w[5]}_ end.`,
  markdown: md,
  quarto: w => `---\ntitle: Repeats\n---\n\n${md(w)}\n`,
};
const lcg = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
function pick(word, rng) {
  const roll = rng();
  if (roll < 1 / 3) {
    const choices = VOCAB.filter(v => v !== word);
    return { off: 0, len: word.length, text: choices[Math.floor(rng() * choices.length)] };
  }
  if (roll < 2 / 3 || word.length < 4) return { off: 1 + Math.floor(rng() * (word.length - 1)), len: 0, text: "echo"[Math.floor(rng() * 4)] };
  return { off: 1 + Math.floor(rng() * (word.length - 2)), len: 1, text: "" };
}
const visibleOf = words => `${words.join(" ")} end.`;
const offsetOf = (words, i) => words.slice(0, i).reduce((sum, w) => sum + w.length + 1, 0);
function findParagraph(doc, text) {
  let found = null;
  doc.descendants((node, pos) => { if (!found && node.isTextblock && node.textContent === text) found = { node, start: pos + 1 }; });
  return found;
}
function charPos(para, k) {
  let seen = 0;
  let found = null;
  para.node.descendants((child, pos) => {
    if (found === null && child.isText && k < seen + child.text.length) found = para.start + pos + (k - seen);
    if (child.isText) seen += child.text.length;
  });
  return found ?? assert.fail(`no text node holds visible offset ${k}`);
}
for (const format of Object.keys(renders)) {
  test(`${format} repeated words inside nested styles change only the chosen occurrence`, () => {
    const rng = lcg(1000 + format.length);
    for (let seq = 0; seq < 60; seq++) {
      let words = Array(6).fill("echo");
      let source = renders[format](words);
      for (let step = 0; step < 5; step++) {
        const doc = schema.nodeFromJSON(parse(source, format));
        const state = EditorState.create({ schema, doc });
        const para = findParagraph(doc, visibleOf(words));
        assert(para, `${format} sequence ${seq} step ${step}: missing paragraph`);
        const i = Math.floor(rng() * 6);
        const start = offsetOf(words, i);
        const { off, len, text } = pick(words[i], rng);
        const from = charPos(para, start + off);
        const to = len ? charPos(para, start + off + len - 1) + 1 : from;
        const tr = text ? state.tr.insertText(text, from, to) : state.tr.delete(from, to);
        const after = state.apply(tr);
        const next = words[i].slice(0, off) + text + words[i].slice(off + len);
        const nextWords = words.map((w, k) => (k === i ? next : w));
        const where = `${format} sequence ${seq} step ${step} word ${i} off ${off} len ${len} text "${text}"`;
        const result = planTransaction({ before: state, after, source, format, map: createPositionMap(doc, source, format), transactions: [tr] });
        assert.equal(result.reason, undefined, `${where}: planner rejected edit`);
        assert.equal(result.source, renders[format](nextWords), `${where}: source differs from oracle`);
        const reparsed = schema.nodeFromJSON(parse(result.source, format));
        assert.equal(serialize(reparsed.toJSON(), format), result.source, `${where}: serialize round trip`);
        for (const [label, doc2] of [["reparsed", reparsed], ["state", after.doc]]) {
          const target = findParagraph(doc2, visibleOf(nextWords));
          assert(target, `${where}: ${label} lacks paragraph`);
          const marks = doc2.nodeAt(charPos(target, offsetOf(nextWords, 2))).marks.map(m => m.type.name).sort();
          assert.deepEqual(marks, ["em", "strong"], `${where}: ${label} word 2 marks`);
        }
        words = nextWords;
        source = result.source;
      }
    }
  });
}
