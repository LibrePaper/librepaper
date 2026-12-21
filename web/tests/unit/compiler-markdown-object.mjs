import test from "node:test";
import assert from "node:assert/strict";
import { citationEnvelope, linkEnvelope } from "../../src/lib/compiler-visual/markdown-object.js";

test("inline and reference links accept a complete stamped use", () => {
  for (const syntax of ['[label](asset.md "title")', "[label][target]", "[label][]", "[label]"]) {
    const source = "📝 " + syntax + " after";
    assert.deepEqual(linkEnvelope(source, 3, 3 + syntax.length), { from: 4, to: 9 });
  }
  assert.equal(linkEnvelope("![image][target]", 1, 16), null);
  assert.equal(linkEnvelope("[label](unclosed", 0, 16), null);
  assert.equal(linkEnvelope("[label][target] extra", 0, 21), null);
});

test("a citation must account for the entire gap and every rendered key", () => {
  const gap = " [@lovelace1843; -@turing1936] ";
  const source = "left" + gap + "right";
  assert.deepEqual(citationEnvelope(source, 4, 4 + gap.length, ["lovelace1843", "turing1936"]),
    { from: 5, to: 3 + gap.length });
  assert.equal(citationEnvelope(source, 4, 4 + gap.length, ["lovelace1843"]), null);
  assert.equal(citationEnvelope("[@key] [@key]", 0, 13, ["key"]), null);
  assert.equal(citationEnvelope("extra [@key]", 0, 12, ["key"]), null);
  assert.deepEqual(citationEnvelope("@key", 0, 4, ["key"]), { from: 0, to: 4 });
});
