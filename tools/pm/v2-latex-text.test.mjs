import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "../../web/src/lib/compiler-visual/source/parse.js";
import { planEdit } from "../../web/src/lib/compiler-visual/source/model.js";

function edit(source, target, replacement) {
  const snapshot = parseDocument(source, "latex"), owners = snapshot.fields.filter(field => field.text.includes(target));
  assert.equal(owners.length, 1, "target has one literal owner");
  const owner = owners[0], at = owner.text.indexOf(target);
  const plan = planEdit(snapshot, { kind: "replace", id: owner.id, from: at, to: at + target.length, text: replacement });
  assert.equal(plan?.source, source.replace(target, replacement));
  return plan.source;
}
for (const command of ["textsc", "textrm", "textsf", "texttt", "textnormal", "textup", "textmd", "textsl", "underline", "enquote", "textsuperscript", "textsubscript", "emph", "textit", "textbf"]) {
  test(`LaTeX ${command} exposes its visible argument and following prose`, () => {
    const source = `\\${command}{Native target} and following prose.\n\nLater paragraph.\n`;
    const next = edit(source, "target", "word");
    const continued = edit(next, "following", "subsequent");
    assert.equal(edit(continued, "Later", "Last"), continued.replace("Later", "Last"));
  });
}
for (const prefix of [String.raw`\verb|model(x)|`, String.raw`\Verb|model(x)|`, String.raw`\lstinline[language=R]|model(x)|`, String.raw`\noindent`]) {
  test(`LaTeX known inline start preserves ${prefix} and exposes later prose`, () => {
    const source = prefix + " Ordinary prose continues.\n\nLater paragraph.\n";
    assert.equal(edit(source, "continues", "stays").startsWith(prefix), true);
  });
}
test("href exposes styled link text but never its native target or options", () => {
  const source = String.raw`\href[breaklinks=true]{https://example.org/path?q=secret}{Read \emph{Manual} and \textbf{Results}} then continue.`;
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("secret") || field.text.includes("breaklinks")), false);
  const first = edit(source, "Manual", "Guide"), next = edit(first, "Results", "Findings");
  assert.equal(edit(next, "continue", "proceed"), next.replace("continue", "proceed"));
});
test("visible arguments respect comment braces and preserve native comments on later edits", () => {
  const source = "\\enquote{First % a closing } stays a comment\nsecond word} and following prose.\n";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.fields.some(field => field.text.includes("stays a comment")), false);
  const next = edit(source, "word", "term");
  assert.equal(next.includes("% a closing } stays a comment\n"), true);
  edit(next, "following", "subsequent");
});
test("unknown and overridden text commands remain protected", () => {
  for (const source of [String.raw`\unknown{Secret text} remainder.`, "\\renewcommand{\\emph}[1]{\\unknown{#1}}\n\\emph{Secret text} remainder.\n"]) {
    const snapshot = parseDocument(source, "latex");
    assert.equal(snapshot.fields.some(field => field.text.includes("Secret text")), false);
  }
});
test("optional quote arguments stay native while nested visible prose remains editable", () => {
  const source = String.raw`\enquote[language=english]{A \textsc{Visible word} remains} after.`;
  assert.equal(edit(source, "word", "term"), source.replace("word", "term"));
});
