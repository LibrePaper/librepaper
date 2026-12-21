import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/prosemirror-v2/parse.js";
import { projection } from "../../web/tests/fixtures/legacy-visual/projection.js";

for (const format of ["markdown", "quarto"]) {
  test(`${format} task boxes own a single source character and add no projected text`, () => {
    const source = "- [ ] Draft **notes** <!-- keep -->\r\n  *  [X]\tNested\r\n3. [/] Review\r\n- [-]\r\n- Plain\r\n\r\n```md\r\n- [x] Code\r\n```";
    const { doc, tasks } = projection(parseDocument(source, format));
    assert.equal(tasks.length, 4);
    assert.deepEqual(doc.content.content.slice(0, 5).map(node => node.textContent.trim()), [
      "Draft notes", "Nested", "Review", "", "Plain",
    ]);
    assert.deepEqual(tasks.map(({ box }) => box), [" ", "X", "/", "-"]);
    for (const { box, boxAt } of tasks) {
      assert.equal(source.slice(boxAt - 1, boxAt + 2), `[${box}]`);
    }
  });
}
