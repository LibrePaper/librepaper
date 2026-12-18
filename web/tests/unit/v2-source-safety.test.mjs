import assert from "node:assert/strict";
import test from "node:test";
import { planEdit } from "../../src/lib/prosemirror-v2/model.js";
import { parseDocument } from "../../src/lib/prosemirror-v2/parse.js";
import { loadOrgSyntaxForTests } from "../helpers/org-syntax.mjs";

await loadOrgSyntaxForTests();

const fence = "```\nprotected payload\n```";
const fixtures = {
  markdown: ["`inline`", "**bold**", fence],
  quarto: ["`inline`", "**bold**", fence],
  typst: ["`inline`", "*bold*", fence],
  latex: ["\\verb|inline|", "\\textbf{bold}", "\\begin{verbatim}\nprotected payload\n\\end{verbatim}"],
  org: ["=inline=", "*bold*", "#+begin_example\nprotected payload\n#+end_example"],
};

const samples = ["x", "é", "🦉", "e\u0301", "東京", "  "];

function randomIndex(seed) {
  return length => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * length);
  };
}

function applyPatch(source, { from, to, expected, insert }) {
  assert.equal(source.slice(from, to), expected, "native patch guard");
  return source.slice(0, from) + insert + source.slice(to);
}

const seeds = Number(process.env.LIBREPAPER_PM_V2_SOURCE_SEEDS ?? 1);
assert.ok(Number.isSafeInteger(seeds) && seeds > 0);
for (let seed = 404; seed < 404 + seeds; seed++) for (const [format, [code, bold, protectedBlock]] of Object.entries(fixtures)) {
  test(`${format} seed ${seed} prose edits preserve neighboring native syntax`, () => {
    const prefix = "Start 🦉Z", suffix = `Q ${code} and ${bold}.\n\n${protectedBlock}\n\nEnd.\n`;
    const pick = randomIndex(seed);
    const parts = ["e\u0301", " ", "東京"];
    let source = prefix + parts.join("") + suffix;

    for (let step = 0; step < 64; step++) {
      const label = `${format}, seed ${seed}, step ${step}`;
      const before = source;
      const snapshot = parseDocument(before, format);
      const field = snapshot.fields.find(item => item.from === 0 && item.text.startsWith(prefix));
      assert.ok(field, label);

      const protectedAt = before.indexOf("protected payload");
      assert.ok(protectedAt >= 0, label);
      assert.ok(!snapshot.fields.some(item => item.from <= protectedAt && item.to > protectedAt), label);
      const replace = (from, to, text) => planEdit(snapshot, { kind: "replace", id: field.id, from, to, text });
      assert.equal(replace(prefix.indexOf("🦉") + 1, prefix.indexOf("🦉") + 1, "x"), null, label);
      assert.equal(replace(prefix.length, protectedAt + 1, "x"), null, label);
      assert.equal(snapshot.source, before, label);

      const start = pick(parts.length + 1);
      const count = Math.min(parts.length - start, parts.length > 12 ? 2 : pick(3));
      const insert = count && pick(3) === 0 ? "" : samples[pick(samples.length)];
      const from = prefix.length + parts.slice(0, start).join("").length;
      const expected = parts.slice(start, start + count).join("");
      const to = from + expected.length;
      if (expected === insert) continue;
      parts.splice(start, count, ...(insert ? [insert] : []));
      const want = prefix + parts.join("") + suffix;

      const plan = replace(from, to, insert);
      assert.ok(plan, label);
      assert.deepEqual(plan.changes, [{ from, to, expected, insert }], label);
      source = applyPatch(before, plan.changes[0]);
      assert.equal(source, want, label);
      assert.equal(plan.source, want, label);
      const patch = plan.changes[0];
      assert.equal(applyPatch(source, {
        from: patch.from, to: patch.from + patch.insert.length, expected: patch.insert, insert: patch.expected,
      }), before, label);
    }
  });
}
