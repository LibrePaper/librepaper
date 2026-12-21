import assert from "node:assert/strict";
import test from "node:test";
import { projectFrameSource } from "../../src/lib/compiler-visual/html-frame.js";

const project = {
  main: "guide/main.html",
  texts: {
    "guide/main.html": "<p>Guide</p>",
    "guide/sections/rendering.html": "<table><tr><td>Browser client</td></tr></table>",
    "appendix old.htm": "<p>Appendix</p>",
    "guide/notes.md": "# Notes",
  },
};

test("Visual resolves HTML frame source relative to the authored document", () => {
  assert.equal(projectFrameSource("sections/rendering.html", project),
    project.texts["guide/sections/rendering.html"]);
  assert.equal(projectFrameSource("../appendix%20old.htm?view=print#start", project),
    project.texts["appendix old.htm"]);
});

test("Visual resolves only project-owned relative HTML frame URLs", () => {
  for (const url of [
    null, "", "#start", "/appendix old.htm", "//external.test/x.html",
    "https://external.test/x.html", "%68ttps%3a//external.test/x.html",
    "sections%5crendering.html", "sections/%00.html", "sections/%xx.html",
    "../../outside.html", "missing.html", "notes.md",
  ]) {
    assert.equal(projectFrameSource(url, project), null, url);
  }

  const inherited = Object.create({ "guide/hidden.html": "<p>Inherited</p>" });
  assert.equal(projectFrameSource("hidden.html", { ...project, texts: inherited }), null);
});
