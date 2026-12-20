import assert from "node:assert/strict";
import { test } from "node:test";
import {
  previewLocationForSource,
  sourceLineForPdf,
  sourceOffsetForPreview,
  sourceTextTarget,
} from "../../src/lib/reader/preview-navigation.js";

const paths = new Map([["main", "main.tex"], ["chapter", "chapter.tex"]]);
const session = {
  pathOf: (id) => paths.get(id),
  idOf: (path) => [...paths].find(([, value]) => value === path)?.[0],
};
const passage = "The relevant passage appears near the end of the chapter";
const text = `An introductory sentence.\n${passage}\n`;
const openFile = "main";
const pdfPoint = { page: "2", x: "11.5", y: "22" };

test("an open-file PDF target takes precedence over the clicked words", () => {
  const synctex = {
    inverse(page, x, y) {
      assert.deepEqual([page, x, y], [2, 11.5, 22]);
      return { path: "main.tex", line: 1 };
    },
  };
  assert.deepEqual(sourceLineForPdf(pdfPoint, "latex", synctex, session), { id: "main", line: 1 });
  assert.equal(sourceOffsetForPreview({
    pdfPoint, docText: passage, offset: 0, text, openFile, session,
    sourceFormat: "latex", synctex, exact: true,
  }), 0);
});

test("single clicks fall back to an open-file text match when SyncTeX points elsewhere", () => {
  const synctex = { inverse: () => ({ path: "chapter.tex", line: 1 }) };
  assert.deepEqual(sourceLineForPdf(pdfPoint, "latex", synctex, session), { id: "chapter", line: 1 });
  assert.equal(sourceOffsetForPreview({
    pdfPoint, docText: passage, offset: 0, text, openFile, session,
    sourceFormat: "latex", synctex, exact: true,
  }), text.indexOf(passage));
});

test("phone reading-position replies allow nearby text while single clicks require an exact match", () => {
  const renderedOnly = "A generated running header ".padEnd(140, " ");
  const input = {
    docText: renderedOnly + passage, offset: 0, text, openFile, session,
    sourceFormat: "latex", pdfPoint: null, synctex: null,
  };
  assert.equal(sourceOffsetForPreview({ ...input, exact: true }), null);
  assert.equal(sourceOffsetForPreview({ ...input, exact: false }), text.indexOf(passage));
});

test("an explicit text jump can target a different source file", () => {
  const tree = { main: "main.tex", texts: { "main.tex": "An introductory sentence.", "chapter.tex": text } };
  assert.deepEqual(sourceTextTarget(passage, 0, tree, session, openFile), {
    id: "chapter", at: text.indexOf(passage),
  });
});

test("caret location uses PDF coordinates when available and falls back to rendered text", () => {
  const args = {
    sourceText: text, sourceOffset: text.indexOf(passage), docText: passage,
    openPath: "main.tex", format: "latex", flash: true,
  };
  const synctex = {
    forward(path, line) {
      assert.deepEqual([path, line], ["main.tex", 2]);
      return { page: 2, x: 11.5, y: 22 };
    },
  };
  assert.deepEqual(previewLocationForSource({ ...args, synctex }), {
    type: "synctex-locate", page: 2, x: 11.5, y: 22,
  });
  assert.deepEqual(previewLocationForSource({ ...args, synctex: { forward: () => null } }), {
    type: "locate", start: 0, length: passage.length, flash: true,
  });
});

test("a preview jump prefers the open file's projected collision path", () => {
  const tree = { main: "one.md", texts: { "one.md": text, "one (2).md": text } };
  const collided = {
    paths: new Map([["first", "one.md"], ["second", "one.md"]]),
    pathOf: (id) => id === "second" ? "one (2).md" : "one.md",
    idOf: (path) => path === "one (2).md" ? "second" : "first",
  };
  assert.deepEqual(sourceTextTarget(passage, 0, tree, collided, "second"), {
    id: "second", at: text.indexOf(passage),
  });
});
