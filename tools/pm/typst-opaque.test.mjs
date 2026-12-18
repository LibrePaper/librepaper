import assert from "node:assert/strict";
import test from "node:test";
import { scanUnknownInline, supportedTypstCommands } from "../../web/src/lib/prosemirror-shared/inline-scanner.js";

const unknown = source => scanUnknownInline(source, "typst", supportedTypstCommands).map(item => item.value);

test("unknown Typst method chains belong to one opaque native object", () => {
  assert.deepEqual(unknown("#values.filter(calc.odd)"), ["#values.filter(calc.odd)"]);
  assert.deepEqual(unknown('#datetime.today().display("[year]")'), ['#datetime.today().display("[year]")']);
  assert.deepEqual(unknown("#values.map(calc.abs) and #values.last()"), ["#values.map(calc.abs)", "#values.last()"]);
});

test("Typst expression embeds and context expressions own their full syntax", () => {
  assert.deepEqual(unknown('#"hello".len()'), ['#"hello".len()']);
  assert.deepEqual(unknown("#(2 + 3)"), ["#(2 + 3)"]);
  assert.deepEqual(unknown("#context text.lang"), ["#context text.lang"]);
});

test("unknown calls include consecutive content arguments and attached labels", () => {
  assert.deepEqual(unknown("#render(data)[First][Second] <fig-result>"), ["#render(data)[First][Second] <fig-result>"]);
});

test("simple known inline styles remain outside opaque scanning", () => {
  assert.equal(supportedTypstCommands.has("strong"), true);
  assert.equal(supportedTypstCommands.has("emph"), true);
  assert.deepEqual(unknown("#strong[bold] and #emph[italic]"), []);
});

test("layout spacing commands stay opaque instead of leaking their syntax", () => {
  assert.deepEqual(unknown("#h(2em)"), ["#h(2em)"]);
});
