import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

const specs = {
  latex: { open: "\\textbf{", close: "}", math: "$x+1$", object: "\\unknown{kept}", comment: "% hidden" },
  typst: { open: "#strong[", close: "]", math: "$x+1$", object: "#unknown(kept)", comment: "// hidden" },
  markdown: { open: "**", close: "**", math: "$x+1$", object: "$k+2$", comment: "<!-- hidden -->" },
  quarto: { open: "**", close: "**", math: "$x+1$", object: "$k+2$", comment: "<!-- hidden -->" },
};
const seeds = [2, 17, 359, 65537];
function random(seed) {
  let state = seed >>> 0;
  return limit => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % limit;
  };
}
function prose(blocks) {
  return blocks.flatMap(block => [...(block.kind === "prose" ? [block] : []), ...prose(block.children || [])]);
}
const visible = block => block.inline.map(item => item.kind === "opaque" ? "\ufffc" : item.value ?? item.text).join("");
function inspect(snapshot, parts, spec, label) {
  const paragraphs = prose(snapshot.blocks);
  assert.equal(paragraphs.some(block => visible(block) === `${parts[0]}${parts[1]} \ufffc \ufffc${parts[2]}`), true, label);
  assert.equal(paragraphs.some(block => visible(block) === parts[3]), true, label);
  const owners = paragraphs.flatMap(block => block.inline.filter(item => item.kind === "opaque")
    .map(item => snapshot.source.slice(item.from, item.to)));
  assert.equal(JSON.stringify(owners), JSON.stringify([spec.math, spec.object]), label);
  const marked = snapshot.fields.find(field => field.text === parts[1]);
  assert.equal(Boolean(marked?.marks.includes("strong")), true, label);
}
for (const [format, spec] of Object.entries(specs)) {
  for (const seed of seeds) {
    test(`${format}: reproducible guarded edit sequence seed=${seed}`, () => {
      const pick = random(seed), newline = seed % 2 ? "\r\n" : "\n";
      const parts = ["Left alpha ", "Boldword", " right omega.", "Following steady."];
      const build = () => `${parts[0]}${spec.open}${parts[1]}${spec.close} ${spec.math} ${spec.object}${parts[2]}${newline}${newline}${spec.comment}${newline}${newline}${parts[3]}`;
      const initial = build(), history = [];
      let source = initial;
      for (let step = 0; step < 280; step++) {
        const label = `${format} seed=${seed} step=${step} source=${JSON.stringify(source)}`;
        const snapshot = parseDocument(source, format), index = step % parts.length, old = parts[index];
        inspect(snapshot, parts, spec, label);
        const native = source.indexOf(old), field = snapshot.fields.find(item => item.from <= native && item.to >= native + old.length);
        assert.equal(Boolean(field), true, label);
        // Repeatedly touch the literal seams immediately after protected owners,
        // as well as styled text and the independent following paragraph.
        let local, remove, text;
        if (step < 24) {
          local = index === 2 && step % 8 === 2 ? 0 : 1 + pick(old.length - 2);
          remove = step % 3 === 0 ? 0 : 1;
          text = step % 3 === 1 ? "" : String.fromCharCode(97 + pick(26)) + (step % 5 === 0 ? "q" : "");
        } else {
          const characters = [...old], point = 1 + pick(characters.length - 2);
          local = characters.slice(0, point).join("").length;
          remove = characters.length <= 10 || step % 3 === 0 ? 0 : characters[point].length;
          text = remove && step % 3 === 1 ? "" : ["é", "漢", "😀", "λ"][pick(4)];
        }
        assert.equal(source.indexOf(old, native + 1), -1, "edit owner remains unique");
        const from = native + local, to = from + remove;
        const operation = { kind: "replace", id: field.id, from: from - field.from, to: to - field.from, text };
        const stale = source.slice(0, native) + "!" + source.slice(native + 1);
        assert.equal(planEdit({ ...snapshot, source: stale }, operation) === null, true, label);
        const plan = planEdit(snapshot, operation);
        assert.equal(plan !== null, true, label);
        const expected = source.slice(0, from) + text + source.slice(to);
        assert.equal(plan.source, expected, label);
        assert.equal(JSON.stringify(plan.changes), JSON.stringify([{ from, to, expected: source.slice(from, to), insert: text }]), label);
        assert.equal(plan.caret, from + text.length, label);
        history.push({ source, parts: [...parts], change: plan.changes[0] });
        parts[index] = old.slice(0, local) + text + old.slice(local + remove);
        source = expected;
        assert.equal(source, build(), label);
        inspect(parseDocument(source, format), parts, spec, label);
      }
      // Replay guarded native inverse patches, the same source contract used by
      // host undo, checking every intermediate reparse rather than just the end.
      for (const [step, record] of [...history].reverse().entries()) {
        const label = `${format} seed=${seed} undo=${step}`, { change } = record;
        assert.equal(source.slice(change.from, change.from + change.insert.length), change.insert, label);
        source = source.slice(0, change.from) + change.expected + source.slice(change.from + change.insert.length);
        assert.equal(source, record.source, label);
        inspect(parseDocument(source, format), record.parts, spec, label);
      }
      assert.equal(source, initial);
    });
  }
}
