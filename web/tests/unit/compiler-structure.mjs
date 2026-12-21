import assert from "node:assert/strict";
import test from "node:test";
import { structure } from "../../src/lib/compiler-visual/structure.js";

function edit(file, source, caret, action) {
  return structure({ main: file, texts: { [file]: source } }, file, caret, action);
}

for (const file of ["a.md", "a.typ", "a.tex"]) {
  test(file + " split, Backspace and Delete restore the same native paragraph", () => {
    const split = edit(file, "CaféWorld", 4, "split");
    assert.equal(split.source, "Café\n\nWorld");
    for (const [action, at] of [["join", split.caret], ["next", 4]]) {
      const joined = edit(file, split.source, at, action);
      assert.equal(joined.source, "CaféWorld");
      assert.equal(joined.caret, 4);
    }
    const empty = edit(file, "Café\n\n", 6, "join");
    assert.equal(empty.source, "Café");
    assert.equal(empty.caret, 4);
  });

  test(file + " Enter, Backspace twice restores list and caret", () => {
    const latex = file.endsWith(".tex");
    const marker = latex ? "\\item " : "- ";
    const source = (latex ? "\\begin{itemize}\n" : "") + marker + "First\n" + marker + "Second" +
      (latex ? "\n\\end{itemize}" : "");
    const at = source.indexOf("\n" + marker + "Second");
    const added = edit(file, source, at, "split");
    assert.equal(added.source, source.slice(0, at) + "\n" + marker + source.slice(at));
    const blank = edit(file, added.source, added.caret, "join");
    assert.equal(blank.result, "paragraph");
    const rejoined = edit(file, blank.source, blank.caret, "join");
    assert.equal(rejoined.result, "mergeList");
    assert.equal(rejoined.source, source);
    assert.equal(rejoined.caret, at);
  });
}
