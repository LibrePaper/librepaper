import assert from "node:assert/strict";
import test from "node:test";
import { typstFigureShape } from "../../web/src/lib/prosemirror/typst-figure-shape.js";

test("parses bounded numeric Typst circle and rectangle figure bodies", () => {
  assert.deepEqual(typstFigureShape("#figure(circle(radius: 10pt), caption: [Circle.])"), {
    kind: "circle", radius: { amount: 10, unit: "pt", css: "10pt" },
  });
  assert.deepEqual(typstFigureShape("#figure(rect(width: 60%), caption: [Rectangle.])"), {
    kind: "rect", width: { amount: 60, unit: "%", css: "60%" }, height: null,
  });
  assert.deepEqual(typstFigureShape("#figure(rect(width: 3cm, height: 2cm), caption: [Rectangle.])"), {
    kind: "rect", width: { amount: 3, unit: "cm", css: "3cm" }, height: { amount: 2, unit: "cm", css: "2cm" },
  });
});

test("declines arbitrary, malformed and out-of-range Typst figure expressions", () => {
  for (const source of [
    "#figure(circle(radius: calc(10pt)), caption: [Circle.])",
    "#figure(rect(width: 60%, fill: red), caption: [Rectangle.])",
    "#figure(rect(width: 101%), caption: [Rectangle.])",
    "#figure(circle(radius: 0pt), caption: [Circle.])",
    "#figure(circle(radius: 10pt) + rect(width: 20%), caption: [Mixed.])",
    "#figure(circle(radius: 10pt), caption: [Circle.]) trailing",
  ]) assert.equal(typstFigureShape(source), null, source);
});
