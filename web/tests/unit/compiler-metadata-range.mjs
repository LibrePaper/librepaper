import assert from "node:assert/strict";
import test from "node:test";
import { metadataRange } from "../../src/lib/compiler-visual/metadata-range.js";

const span = (source, range) => range && source.slice(range.from, range.to);

test("HTML metadata is only an explicit head and leaves body untouched", () => {
  const source = "<!doctype html>\n<html><head>\n<title>Hi</title>\n</head><body>Body</body></html>";
  const range = metadataRange("html", source);
  assert.equal(span(source, range), "<head>\n<title>Hi</title>\n</head>");
  assert.equal(metadataRange("html", "<title>implicit</title><p>Body</p>"), null);
});

test("Org setup keywords form one leading metadata range", () => {
  const source = "#+TITLE: Paper\r\n#+AUTHOR: Ada\r\n#+BIBLIOGRAPHY: refs.bib\r\n\r\n* Intro\r\nText\r\n";
  const range = metadataRange("org", source);
  assert.equal(span(source, range), "#+TITLE: Paper\r\n#+AUTHOR: Ada\r\n#+BIBLIOGRAPHY: refs.bib");
});

test("Org affiliated keywords, prose, and source blocks are not metadata", () => {
  assert.equal(metadataRange("org", "#+NAME: fig\n#+CAPTION: Figure\n[[file:x.png]]"), null);
  const code = "#+TITLE: Paper\n#+begin_src org\n#+AUTHOR: hidden\n#+end_src\n";
  assert.equal(span(code, metadataRange("org", code)), "#+TITLE: Paper");
  const source = "#+TITLE: Paper\n#+NAME: fig\n#+CAPTION: Figure\ntext\n";
  assert.equal(span(source, metadataRange("org", source)), "#+TITLE: Paper");
});

test("unsupported formats have no metadata range", () => {
  assert.equal(metadataRange("markdown", "---\ntitle: x\n---\nBody"), null);
  assert.equal(metadataRange("org", "Body\n#+TITLE: late"), null);
});
