import assert from "node:assert/strict";
import test from "node:test";
import { loadTypstSyntaxForTests } from "../helpers/typst-syntax.mjs";
import { typstImageTargets } from "../../src/lib/compiler-visual/typst-image.js";

await loadTypstSyntaxForTests();

const file = "main.typ";
const figureSource = '#figure(image("librepaper-icon.png", width: 24%), caption: [The LibrePaper icon, loaded as a relative project asset.])';
const source = "Title\r\n\r\n" + figureSource + "\r\nTail";
const figurePos = "0:3:2-0:3:119";
const imagePos = "0:3:9-0:3:49";

function fixture({ figureStamp = figurePos, imageStamp = imagePos, duplicate = false } = {}) {
  const images = [];
  const figure = { getAttribute: () => figureStamp, querySelectorAll: () => images.slice(0, 1) };
  const image = { getAttribute: () => imageStamp, closest: () => figure };
  images.push(image);
  if (duplicate) images.push({ ...image });
  const doc = { querySelectorAll: selector => selector.startsWith("figure") ? [figure, ...images] : images };
  return { doc, figure, image };
}

test("compiler spans address the entire figure for either rich projection", () => {
  const { doc, figure, image } = fixture();
  const targets = typstImageTargets(doc, { main: file, texts: { [file]: source } });
  for (const element of [figure, image]) {
    const { from, to } = targets.get(element);
    assert.equal(source.slice(from, to), figureSource);
    assert.equal(source.slice(0, from) + source.slice(to), "Title\r\n\r\n\r\nTail");
  }
});

test("ambiguous, partial and included Typst image spans do not own source", () => {
  const project = { main: file, texts: { [file]: source } };
  for (const input of [
    { duplicate: true },
    { figureStamp: "0:3:2-0:3:118" },
    { imageStamp: "0:3:9-0:3:48" },
    { imageStamp: "1:3:9-1:3:49" },
  ]) {
    assert.equal(typstImageTargets(fixture(input).doc, project).size, 0);
  }
  assert.equal(typstImageTargets(fixture().doc, { ...project, active: "other.typ" }).size, 0);
});

test("standalone Typst images use scalar columns to address the markup hash", () => {
  const raw = '#image("icon.png", width: 24%)';
  const text = "🙂 " + raw;
  const image = {
    getAttribute: () => "0:1:4-0:1:" + ([...text].length + 1),
    closest: () => null,
  };
  const doc = { querySelectorAll: () => [image] };
  const target = typstImageTargets(doc, { main: file, texts: { [file]: text } }).get(image);
  assert.equal(text.slice(target.from, target.to), raw);
});
