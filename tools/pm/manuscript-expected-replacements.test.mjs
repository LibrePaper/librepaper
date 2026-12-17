import assert from "node:assert/strict";
import test from "node:test";
import { manuscriptExpectedReplacements as expected } from "./manuscript-expected-replacements.mjs";
const source = String.raw`This file is \LaTeX.`;
const ranges = [{lineNo: 1, from: 19, to: 20}];
const entry = {position: [1, 19], original: ".", replacement: "{}X"};
test("explicit logo punctuation replacement retains the control-word delimiter", () => {
  const replacements = expected(source, ranges, [entry]);
  assert.equal(replacements.get("1:19"), "{}X");
  assert.equal(source.slice(0, 19) + replacements.get("1:19"), String.raw`This file is \LaTeX{}X`);
  assert.equal(expected(source, ranges).size, 0);
});
for (const entries of [[{...entry,position: [0,19]}], [{...entry,position:[1,19,20]}], [{...entry,position:[1,1.5]}], [{...entry,position:[1,20]}], [{...entry,position:[1,18]}], [{...entry,original:"!"}], [{...entry,replacement:""}], [entry,entry]]) {
  test(`invalid expected replacement ${JSON.stringify(entries)}`, () => assert.throws(() => expected(source,ranges,entries)));
}
test("positions cannot split a surrogate pair", () => {
  assert.throws(() => expected("😀", [{lineNo:1,from:0,to:2}], [{position:[1,1],original:"x",replacement:"X"}]));
});
