import test from "node:test";
import assert from "node:assert/strict";
import { imagePositions } from "../../src/lib/compiler-visual/image-position.js";
import { mathPositions } from "../../src/lib/compiler-visual/math.js";

function image(attributes = {}) {
  return {
    localName: "img",
    namespaceURI: "http://www.w3.org/1999/xhtml",
    getAttribute: name => attributes[name] ?? null,
  };
}

test("image source positions use inclusive UTF-8 columns and retain duplicate claims", () => {
  const syntax = '![wave](wave.png "title")';
  const prefix = "🌊 ";
  const source = prefix + syntax;
  const project = { main: "main.md", texts: { "main.md": source } };
  const locate = imagePositions(project, mathPositions(project));
  const el = image({ "data-sourcepos": `1:${Buffer.byteLength(prefix) + 1}-1:${Buffer.byteLength(source)}` });
  const first = locate(el);
  assert.deepEqual(first, { file: "main.md", from: prefix.length, to: source.length,
    left: true, right: true, duplicate: false });
  assert.equal(locate(el).duplicate, true);
  assert.equal(first.duplicate, true);
  assert.equal(locate(image({ "data-sourcepos": `1:1-1:${Buffer.byteLength(source)}` })), false);
});

test("authored images use the selected body path and exact start tag", () => {
  const first = '<img src="wave.png" alt="wave > sea">';
  const second = '<IMG alt="wave > sea" src=wave.png />';
  const source = "<p>🌊</p>" + first + second;
  const project = { main: "main.html", texts: { "main.html": source } };
  const locate = imagePositions(project);
  const body = { namespaceURI: "http://www.w3.org/1999/xhtml", childNodes: [] };
  const el = Object.assign(image({ alt: "wave > sea" }), { ownerDocument: { body }, parentElement: body });
  body.childNodes.push({}, {}, el);
  assert.deepEqual(locate(el), { file: "main.html", from: source.indexOf(second), to: source.length });
  el.getAttribute = () => "other";
  assert.equal(locate(el), false);
});
