import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./corpus-report.mjs";

const mapped = {
  name: "document",
  editor: "mapped",
  rawParity: true,
  editorRawParity: true,
  wrongRange: 0,
};

function rawFailure(error, editor = "compile-failed") {
  return { name: "document", stage: "raw", error, editor };
}

for (const reason of [
  "parse", "q-2-3", "q-2-26", "q-2-55", "q-2-56", "q-2-62", "remote-csl", "unsupported-filter",
]) {
  test(`reports a warning for unsupported raw input (${reason})`, () => {
    const { error, warning, recovered, ...rest } = classify(rawFailure(reason));
    assert.equal(warning, reason);
    assert.equal(error, undefined);
    assert.equal(recovered, undefined);
    assert.deepEqual(rest, { name: "document", stage: "raw", editor: "compile-failed" });
  });
}

for (const reason of ["q-2-3", "q-2-55", "q-2-56", "q-2-62"]) {
  test(`reports recovery when the editor maps text despite ${reason}`, () => {
    const { error, warning, recovered } = classify({
      ...rawFailure(reason, "mapped"),
      wrongRange: 0,
    });
    assert.equal(recovered, reason);
    assert.equal(error, undefined);
    assert.equal(warning, undefined);
  });
}

test("preserves a wrong range despite recovery from a raw failure", () => {
  const { error, recovered } = classify({
    ...rawFailure("q-2-55", "mapped"),
    wrongRange: 1,
  });
  assert.equal(error, "wrong-range");
  assert.equal(recovered, undefined);
});

for (const input of [
  rawFailure("unclassified"),
  rawFailure("missing-resource"),
  rawFailure("wasm-trap"),
  { ...rawFailure("parse"), stage: "capture" },
]) {
  test(`preserves ${input.stage} failure (${input.error})`, () => {
    const { error, warning, recovered } = classify(input);
    assert.equal(error, input.error);
    assert.equal(warning, undefined);
    assert.equal(recovered, undefined);
  });
}

for (const [name, input] of [
  ["an incorrect writable range", { wrongRange: 1 }],
  ["different editor HTML", { editorRawParity: false }],
  ["different captured HTML", { rawParity: false }],
  ["missing editor map after raw success", { editor: "missing-map", editorRawParity: undefined }],
]) {
  test(`reports a hard error for ${name}`, () => {
    const { error, warning, recovered } = classify({ ...mapped, ...input });
    assert.ok(error);
    assert.equal(warning, undefined);
    assert.equal(recovered, undefined);
  });
}

test("preserves a clean mapped success", () => {
  assert.deepEqual(classify(mapped), mapped);
});
