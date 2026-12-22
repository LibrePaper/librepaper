import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../src/lib/compiler-visual/source/model.js";

for (const format of ["quarto", "markdown"]) {
  test(format + " Enter after a heading creates an editable prose paragraph", () => {
    for (const suffix of ["", "\n", "\nBody", "\n\nBody", "\r\nBody"]) {
      const title = "## Field notes";
      const before = parseDocument(title + suffix, format);
      const field = before.fields[0];
      const split = offset => planEdit(before, { id: field.id, kind: "split", from: offset });
      assert.equal(split(2), null);
      const plan = split(field.text.length);
      assert.ok(plan);
      const after = parseDocument(plan.source, format);
      const empty = after.fields.find(f => f.from === plan.caret && f.to === plan.caret && f.kind === "prose");
      assert.ok(empty);
      const typed = planEdit(after, { id: empty.id, kind: "replace", from: 0, to: 0, text: "New" });
      const separator = suffix.startsWith("\r") ? "\r\n\r\n" : "\n\n";
      assert.equal(typed.source, title + separator + "New" + (suffix.endsWith("Body") ? separator + "Body" : suffix));
    }
  });
}
