import assert from "node:assert/strict";
import test from "node:test";
import { supportsFormat } from "../../src/lib/prosemirror-shared/formats.js";
import { compilerEnabled } from "../../src/lib/compiler-visual/engine.js";

test("all builds route supported Visual formats to their editor", () => {
  for (const format of ["latex", "typst", "markdown", "html", "org"]) {
    assert.equal(supportsFormat(format), true, format);
    assert.equal(compilerEnabled(format), true, format);
  }
  assert.equal(supportsFormat("quarto"), true);
  assert.equal(compilerEnabled("quarto"), false);
  for (const format of ["unknown", "text", "Markdown", "", null, undefined]) {
    assert.equal(supportsFormat(format), false, String(format));
    assert.equal(compilerEnabled(format), false, String(format));
  }
});
