import test from "node:test";
import assert from "node:assert/strict";
import { sha256Hex } from "../../src/lib/digest.js";
import { resolveImageAssets } from "../../src/lib/compiler-visual/image-assets.js";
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

test("Quarto figure overlays resolve the exact source line from the active caption", async () => {
  const syntax = '![The LibrePaper icon](icon.png){#fig-icon fig-alt="An icon" width=24%}';
  const prefix = "🌊\r\n\r\n";
  const source = prefix + syntax + "\r\n\r\n" + syntax;
  const project = { main: "main.qmd", texts: { "main.qmd": source } };
  const attributes = { src: "icon.png", alt: "An icon" };
  const el = image(attributes);
  el.setAttribute = (name, value) => { attributes[name] = value; };
  const doc = { body: { querySelectorAll: () => [el] } };
  await resolveImageAssets(doc, project.main, { "icon.png": "digest" },
    async () => ({ assets: { "icon.png": Uint8Array.of(1) } }));
  assert.match(attributes.src, /^data:image\/png;base64,/);
  const text = { data: "Figure 1: The LibrePaper icon" };
  const caption = { contains: () => false };
  let images = [el];
  el.closest = () => ({
    querySelectorAll: () => images,
    querySelector: () => caption,
    ownerDocument: {
      createTreeWalker() {
        let node = text;
        return { nextNode() { const next = node; node = null; return next; } };
      },
    },
  });
  const from = source.lastIndexOf(syntax);
  const run = { file: "main.qmd", from: from + 2, to: from + 21, start: 10, end: 29, editable: true };
  const locate = imagePositions(project, () => false, undefined, new Map([[text, [run]]]));
  const target = locate(el);
  assert.deepEqual(target, { file: "main.qmd", from, to: source.length, sourceObject: "md-image", raw: syntax });
  assert.equal(locate(el).duplicate, true);
  assert.equal(target.duplicate, true);
  images = [el, image()];
  assert.equal(locate(el), false);
  images = [el];
  run.editable = false;
  assert.equal(locate(el), false);
});

test("verified image bytes are encoded once across redraws", async () => {
  const calls = [];
  const makeDoc = () => {
    const attrs = { src: "wave.png" };
    const el = image(attrs);
    el.setAttribute = (name, value) => { attrs[name] = value; };
    return { body: { querySelectorAll: () => [el] }, attrs };
  };
  const first = makeDoc();
  const bytes = Uint8Array.of(1, 2, 3);
  const assets = async wanted => {
    calls.push(wanted);
    return { assets: { "wave.png": bytes } };
  };
  const digest = await sha256Hex(bytes);
  await resolveImageAssets(first, "main.md", { "wave.png": digest }, assets);
  const second = makeDoc();
  await resolveImageAssets(second, "main.md", { "wave.png": digest }, assets);
  assert.equal(calls.length, 1);
  assert.equal(second.attrs.src, first.attrs.src);
});

test("encoded image cache is scoped to its asset loader", async () => {
  const bytes = Uint8Array.of(4, 5, 6);
  const digest = await sha256Hex(bytes);
  const makeDoc = () => {
    const attrs = { src: "wave.png" };
    const el = image(attrs);
    el.setAttribute = (name, value) => { attrs[name] = value; };
    return { body: { querySelectorAll: () => [el] } };
  };
  let firstCalls = 0, secondCalls = 0;
  const first = async () => { firstCalls++; return { assets: { "wave.png": bytes } }; };
  const second = async () => { secondCalls++; return { assets: { "wave.png": bytes } }; };
  await resolveImageAssets(makeDoc(), "main.md", { "wave.png": digest }, first);
  await resolveImageAssets(makeDoc(), "main.md", { "wave.png": digest }, second);
  assert.equal(firstCalls, 1);
  assert.equal(secondCalls, 1);
});
