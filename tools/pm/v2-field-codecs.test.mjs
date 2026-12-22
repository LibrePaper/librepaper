import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function replace(source, format, word, text, choose = () => true) {
  const parsed = parseDocument(source, format), field = parsed.fields.find(field => choose(field) && field.text.includes(word));
  assert.ok(field, `missing literal ${JSON.stringify(word)}`);
  const from = field.text.indexOf(word);
  const plan = planEdit(parsed, { kind: "replace", id: field.id, from, to: from + word.length, text });
  assert.ok(plan, `refused edit of ${JSON.stringify(word)}`);
  return plan;
}
for (const format of ["markdown", "quarto"]) for (const quote of ['"', "'"]) for (const wrapper of ["**Bold**", "**_Bold_**"]) {
  test(`${format}: clear ${wrapper} in ${quote}-quoted YAML and retype twice`, () => {
    const source = `---\ntitle: ${quote}${wrapper}${quote} # retained\n---\n\nFollowing.`;
    const cleared = replace(source, format, "Bold", "");
    assert.equal(cleared.source, source.replace(wrapper, ""));
    assert.equal(cleared.caret, cleared.source.indexOf(quote + quote) + 1);
    const refilled = replace(cleared.source, format, "", "New", field => Boolean(field.yaml));
    assert.equal(refilled.source, source.replace(wrapper, "New"));
    const next = replace(refilled.source, format, "New", "Next");
    assert.equal(next.source, source.replace(wrapper, "Next"));
    assert.equal(replace(next.source, format, "Following", "Afterwards").source, next.source.replace("Following", "Afterwards"));
  });
}
for (const quote of ['"', "'"]) test(`caption: clear nested styles within ${quote} and refill`, () => {
  const source = `\x60\x60\x60{r}\n#| fig-cap: ${quote}**_Bold_**${quote}\nplot(x)\n\x60\x60\x60\n\nFollowing.`;
  const cleared = replace(source, "quarto", "Bold", "", field => Boolean(field.caption));
  assert.equal(cleared.source, source.replace("**_Bold_**", ""));
  const refilled = replace(cleared.source, "quarto", "", "New", field => Boolean(field.caption));
  assert.equal(refilled.source, source.replace("**_Bold_**", "New"));
  assert.equal(replace(refilled.source, "quarto", "New", "Next").source, source.replace("**_Bold_**", "Next"));
});
test("partial styled scalar deletion keeps nonempty outer wrappers", () => {
  const source = '---\ntitle: "**Before _Bold_ after**"\n---\n\nFollowing.';
  const plan = replace(source, "markdown", "Bold", "");
  assert.equal(plan.source, source.replace("_Bold_", ""));
  assert.equal(replace(plan.source, "markdown", "after", "next").source, source.replace("_Bold_", "").replace("after", "next"));
});
for (const [format, wrapped] of [["latex", String.raw`\textbf{Bold}`], ["typst", "*Bold*"], ["markdown", "**Bold**"], ["quarto", "**Bold**"]]) {
  test(`${format}: ordinary prose wrapper deletion remains unchanged`, () => {
    const source = `Before ${wrapped} after.\n\nFollowing.`;
    const cleared = replace(source, format, "Bold", "");
    assert.equal(cleared.source, source.replace(wrapped, ""));
    const parsed = parseDocument(cleared.source, format), field = parsed.fields.find(field => field.text.includes("Before"));
    const at = cleared.caret - field.from;
    const typed = planEdit(parsed, { kind: "replace", id: field.id, from: at, to: at, text: "New" });
    assert.equal(typed?.source, source.replace(wrapped, "New"));
  });
}
test("scalar spelling policy refuses structural and multiline operations", () => {
  for (const [format, source] of [["quarto", '---\ntitle: "**Bold**"\n---'], ["quarto", '\x60\x60\x60{r}\n#| fig-cap: "**Bold**"\nplot(x)\n\x60\x60\x60'], ["typst", '#text("Bold")']]) {
    const parsed = parseDocument(source, format), field = parsed.fields.find(field => field.text === "Bold");
    assert.ok(field);
    for (const kind of ["split", "join", "mark"]) assert.equal(planEdit(parsed, { kind, id: field.id, from: 1, to: 2, mark: "em" }), null);
    assert.equal(planEdit(parsed, { kind: "replace", id: field.id, from: 0, to: 4, text: "a\nb" }), null);
  }
});
