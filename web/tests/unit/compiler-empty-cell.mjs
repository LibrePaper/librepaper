import assert from "node:assert/strict";
import test from "node:test";
import { blankCellOffset } from "../../src/lib/compiler-visual/empty-cell.js";

for (const [format, fixture] of [
  ["markdown", "| Region | Count |\n| --- | ---: |\n| @ | 124 |\n| South | 124 |"],
  ["html", "<table><tr><td>@</td><td>124</td></tr><tr><td>South</td><td>124</td></tr></table>"],
  ["latex", "\\begin{tabular}{lr}\nRegion & Count \\\\\n@ & 124 \\\\\nSouth & 124\n\\end{tabular}"],
  ["typst", "#table(columns: 2, [Region], [Count], [@], [124], [South], [124])"],
]) {
  test(format + " blank cell belongs to the row with the verified sibling range", () => {
    const source = fixture.replace("@", "");
    const at = from => blankCellOffset(source, format, [null, { from, to: from + 3 }], 0);
    assert.equal(at(source.indexOf("124")), fixture.indexOf("@"));
    assert.equal(at(source.lastIndexOf("124")), null);
    assert.equal(blankCellOffset(source, format, [null, null], 0), null);
  });
}

test("HTML cell with hidden markup is not blank", () => {
  const source = "<table><tr><td><!-- hidden --></td><td>124</td></tr></table>";
  const from = source.indexOf("124");
  assert.equal(blankCellOffset(source, "html", [null, { from, to: from + 3 }], 0), null);
});
