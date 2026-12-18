import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { joinBlocks } from "../../web/src/lib/prosemirror-shared/native.js";

const fixture = readFileSync(new URL("../../web/tests/fixtures/visual-tokens/edge/edge.md", import.meta.url), "utf8");
const first = "[^1]: The first footnote.\n";
const second = "[^note]: A longer note\n    with a continuation line.\n";
assert.ok(fixture.includes(`${first}${second}`), "fixture contains adjacent footnote definitions and continuation");

function definition(raw, leading) {
  return { type: "paragraph", attrs: { raw, original: "original-fingerprint", leading } };
}

test("adjacent Markdown and Quarto footnote definitions retain one newline", () => {
  const nodes = [definition(first, "[^1]: "), definition(second, "[^note]: ")];
  for (const format of ["markdown", "quarto"]) {
    assert.equal(joinBlocks(node => node.attrs.raw, nodes, format), `${first}${second}`);
  }
});

test("edited footnote definitions keep their native prefix and continuation line", () => {
  const nodes = [
    definition("[^1]: Updated first note.\n", "[^1]: "),
    definition(second, "[^note]: "),
  ];
  const output = joinBlocks((node, format) => `${node.attrs.leading}${node.attrs.raw.slice(node.attrs.leading.length)}`, nodes, "markdown");
  assert.equal(output, `[^1]: Updated first note.\n${second}`);
  assert.ok(output.includes("    with a continuation line."));
});
