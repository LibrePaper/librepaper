import test from "node:test";
import assert from "node:assert/strict";
import { equationClipboard, equationPaste } from "../../src/lib/prosemirror-shared/equation-clipboard.js";
import { mathmlPositions, presentationMathML } from "../../src/lib/compiler-visual/mathml.js";

test("only the complete MathML at the selected body path is writable", () => {
  const formula = '<math display="block"><mi>x</mi></math>';
  const source = "<p>🌊</p>" + formula + formula;
  const body = { namespaceURI: "http://www.w3.org/1999/xhtml", childNodes: [] };
  const el = { localName: "math", namespaceURI: "http://www.w3.org/1998/Math/MathML",
    ownerDocument: { body }, parentElement: body };
  body.childNodes.push({}, {}, el);
  const range = mathmlPositions(source, "main.html")(el);
  assert.equal(range.from, source.lastIndexOf(formula));
  assert.equal(range.to, source.length);
  assert.equal(mathmlPositions(source.slice(0, -7), "main.html")(el), false);
  assert.ok(presentationMathML(formula));
  for (const text of [formula + "<p>bad</p>", "<math><script>bad()</script></math>",
    '<math onclick="bad()"></math>', "<math><mtext><img src=x></mtext></math>"])
    assert.equal(presentationMathML(text), false);
});

test("native equation paste requires the copying editor and an empty paragraph", () => {
  const fields = new Map();
  const data = { getData: k => fields.get(k), setData: (k, v) => fields.set(k, v) };
  const clipboard = equationClipboard();
  const text = "$$\nx+7\n$$";
  assert.ok(clipboard.write({ clipboardData: data, preventDefault() {} }, text, "markdown"));
  assert.equal(clipboard.read(data, "markdown"), text);
  assert.equal(clipboard.read(data, "typst"), null);
  assert.equal(equationClipboard().read(data, "markdown"), null);
  data.setData("text/plain", "different");
  assert.equal(clipboard.read(data, "markdown"), null);
  assert.equal(equationPaste("Alpha", 1, text, false), null);
  assert.equal(equationPaste("A\n\n\n\nB", 3, text, false).insert, text);
  assert.deepEqual(equationPaste("<p></p>", 3, "<math></math>", true),
    { from: 0, to: 7, expected: "<p></p>", insert: "<math></math>" });
});
