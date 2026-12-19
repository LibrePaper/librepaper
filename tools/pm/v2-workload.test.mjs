import assert from "node:assert/strict";
import test from "node:test";
import { unit, buildDocument, workloadTargets } from "./v2-workload.mjs";

const expected = {
  latex: "\\section{Section 7}\n\nParagraph 7 opens here with prose, math $x_7^2 + y$ and \\textbf{bold 7} text that keeps going.\n\nPlain 7 stays here as ordinary text.\n\n\\begin{itemize}\n\\item First item 7\n\\item Second item 7\n\\end{itemize}\n\n\\begin{tabular}{lr}\nGroup & Mean \\\\\nA7 & 1.0 \\\\\n\\end{tabular}",
  typst: "= Section 7\n\nParagraph 7 opens here with prose, math $x_7^2 + y$ and *bold 7* text that keeps going.\n\nPlain 7 stays here as ordinary text.\n\n- First item 7\n- Second item 7\n\n#table(columns: 2, [Group], [Mean], [A7], [1.0])",
  markdown: "## Section 7\n\nParagraph 7 opens here with prose, math $x_7^2 + y$ and **bold 7** text that keeps going.\n\nPlain 7 stays here as ordinary text.\n\n- First item 7\n- Second item 7\n\n| Group | Mean |\n| --- | ---: |\n| A7 | 1.0 |",
  org: "* Section 7\n\nParagraph 7 opens here with prose, code ~x_7~ and *bold 7* text that keeps going.\n\nPlain 7 stays here as ordinary text.\n\n- First item 7\n- Second item 7\n\n| Group | Mean |\n|-------+------|\n| A7 | 1.0 |",
};
expected.quarto = expected.markdown;
for (const format of ["latex", "typst", "markdown", "quarto", "org"]) {
  test(`${format}: extracted unit keeps its original native spelling`, () => {
    assert.equal(unit(format, 7), expected[format]);
  });
  test(`${format}: shared dense source, formula count and markers agree`, () => {
    for (const bytes of [512, 4096]) {
      const doc = buildDocument(format, bytes), repeat = buildDocument(format, bytes);
      assert.equal(JSON.stringify(doc), JSON.stringify(repeat));
      assert.equal(doc.source.length >= bytes, true);
      assert.equal(Buffer.byteLength(doc.source, "utf8"), doc.source.length);
      const targets = workloadTargets(doc);
      const formulas = [...doc.source.matchAll(/\$x_\d+\^2 \+ y\$/g)];
      assert.equal(targets.formulas, formulas.length);
      assert.equal(targets.formulas, format === "org" ? 0 : doc.paragraphs);
      assert.equal(targets.middle, Math.ceil(doc.paragraphs / 2));
      for (const marker of Object.values(targets.markers)) {
        assert.equal(doc.source.split(marker).length - 1, 1, marker);
      }
      assert.equal(doc.source.includes(`First item ${doc.paragraphs}`), true);
      assert.equal(doc.source.includes(`A${doc.paragraphs}`), true);
      assert.equal(doc.source.includes(`Section ${doc.paragraphs + 1}`), false);
      const last = unit(format, doc.paragraphs);
      assert.equal(doc.source.includes(last), true);
      assert.equal(doc.source.length - last.length - (doc.paragraphs > 1 ? 2 : 0) < bytes, true,
        "the preceding complete workload was smaller than requested");
    }
    const one = buildDocument(format, 128);
    assert.equal(one.source.startsWith(format === "latex" ? "\\documentclass{article}\n\\begin{document}\n" : format === "quarto" ? '---\ntitle: "Typing bench"\n---\n\n' : ""), true);
    assert.equal(one.source.endsWith(format === "latex" ? "\n\\end{document}\n" : "\n"), true);
  });
  test(`${format}: a one-byte request still has one complete unit and valid markers`, () => {
    const doc = buildDocument(format, 1);
    assert.equal(doc.paragraphs, 1);
    assert.ok(doc.source.includes(unit(format, 1)));
    const { middle, markers } = workloadTargets(doc);
    assert.equal(middle, 1);
    for (const marker of Object.values(markers)) assert.ok(doc.source.includes(marker));
  });
}
