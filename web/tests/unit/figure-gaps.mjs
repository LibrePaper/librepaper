import assert from "node:assert/strict";
import test from "node:test";
import { figure, prepareFigureToken, typstImageStyle } from "../../src/lib/visual-markup/languages/typst/figure.ts";

function figureSource(args, name = "figure") {
  const before = `Earlier caption: Survey results.\n\n#${name}(`;
  const after = ") <fig:survey>\n\nLater prose.";
  const source = before + args + after;
  const token = { name, body: { from: before.length, to: before.length + args.length } };
  return { source, token, model: figure.parse(source, token) };
}

function replaceCaption(source, range, replacement) {
  assert.ok(range);
  return source.slice(0, range.from) + replacement + source.slice(range.to);
}

test("Typst bracket caption range excludes its delimiters and matching prose", () => {
  const { source, model } = figureSource('image("survey.svg"), caption: [Survey results], scope: "parent"');
  assert.equal(model.captionEditable, true);
  assert.equal(model.wide, true);
  assert.equal(replaceCaption(source, model.captionRange, "Revised survey"),
    'Earlier caption: Survey results.\n\n#figure(image("survey.svg"), caption: [Revised survey], scope: "parent") <fig:survey>\n\nLater prose.');
});

test("Typst caption wrapper keeps its positioning and separator during an edit", () => {
  const { source, model } = figureSource(
    'caption: figure.caption(position: top, separator: [: ], [Survey results]), image("survey.svg")',
  );
  assert.equal(model.captionPosition, "top");
  assert.equal(model.caption, "Survey results");
  assert.equal(model.captionEditable, true);
  assert.equal(replaceCaption(source, model.captionRange, "Updated"),
    'Earlier caption: Survey results.\n\n#figure(caption: figure.caption(position: top, separator: [: ], [Updated]), image("survey.svg")) <fig:survey>\n\nLater prose.');
});

test("Typst marked-up captions are displayed without exposing a plain-text edit", () => {
  const { source, model } = figureSource('image("map.svg"), caption: [Terrain: #strong[North] and #emph[South]]');
  assert.equal(source.slice(model.captionRange.from, model.captionRange.to), "Terrain: #strong[North] and #emph[South]");
  assert.equal(model.captionTypst, "Terrain: *North* and _South_");
  assert.equal(model.captionEditable, false);
});

test("Typst caption expressions have no editable content range", () => {
  const { model } = figureSource('image("map.svg"), caption: survey-caption');
  assert.equal(model.caption, "survey-caption");
  assert.equal(model.captionRange, undefined);
  assert.equal(model.captionEditable, false);
});

test("Typst subpar panel edits distinguish identical captions", () => {
  const { source, model } = figureSource(
    'columns: (auto, 1fr), figure(image("north.svg"), caption: [Map]), subfigure([#image("south.svg")], caption: [Map]), caption: [Maps]',
    "subpar.grid",
  );
  assert.deepEqual(model.tracks, ["auto", "1fr"]);
  assert.deepEqual(model.panels.map(panel => panel.images[0].src), ["north.svg", "south.svg"]);
  assert.equal(model.panels[1].captionEditable, true);
  assert.equal(replaceCaption(source, model.panels[1].captionRange, "South"),
    'Earlier caption: Survey results.\n\n#subpar.grid(columns: (auto, 1fr), figure(image("north.svg"), caption: [Map]), subfigure([#image("south.svg")], caption: [South]), caption: [Maps]) <fig:survey>\n\nLater prose.');
});

test("Typst layout expressions are excluded from CSS grid tracks", () => {
  const { model } = figureSource('grid(columns: (2cm, calc(1, 2)), image("a.svg"), image("b.svg"))');
  assert.equal(model.columns, 2);
  assert.equal(model.tracks, undefined);
  assert.deepEqual(model.panels.map(panel => panel.images[0].src), ["a.svg", "b.svg"]);
});

test("Typst stacks of images retain one column and preserve panel order", () => {
  const { model } = figureSource('stack(dir: ttb, [#image("upper.svg")], [#image("lower.svg")])');
  assert.equal(model.columns, 1);
  assert.deepEqual(model.panels.map(panel => panel.images[0].alt), ["upper.svg", "lower.svg"]);
});

test("Typst image paths keep quoted parentheses and commas", () => {
  const { model } = figureSource('image("plots/Survey (May, June).svg", width: 75%, height: 4cm)');
  assert.deepEqual(model.panels[0].images, [{
    src: "plots/Survey (May, June).svg",
    alt: "Survey (May, June).svg",
    style: "width:75%;height:4cm;object-fit:contain",
  }]);
});

test("Typst standalone images keep literal dimensions and ignore computed ones", () => {
  const { source, token } = figureSource('width: calc(100% - 2em), "plot.svg", height: 4cm', "image");
  assert.equal(typstImageStyle(source, token), "height:4cm;object-fit:contain");
});

test("Typst table figure prepares the caption token without marking the table", () => {
  const { source, token } = figureSource('grid(columns: 1, [Value]), caption: [Survey results]');
  const range = text => ({ from: source.indexOf(text, token.body.from), to: source.indexOf(text, token.body.from) + text.length });
  const table = { body: range("Value") };
  const caption = { body: range("Survey results") };
  token.children = [table, { children: [caption] }];

  prepareFigureToken(source, token);

  assert.deepEqual(token.meta, { figure: "true", figureTable: "true" });
  assert.deepEqual(caption.meta, { figureCaption: "true" });
  assert.equal(table.meta, undefined);
  assert.equal(figure.parse(source, token), null);
});
