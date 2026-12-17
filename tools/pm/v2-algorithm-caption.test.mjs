import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (/^(?:prosemirror-|@codemirror\/)/.test(specifier)) throw new Error(`Native algorithm caption imported ${specifier}`);
  return next(specifier, context);
} });
const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");
const { sourceRange } = await import("../../web/src/lib/prosemirror-v2/clipboard.js");
const bodies = "\\begin{algorithmic}[1]\n\\Require Input words\n\\State $x \\gets 0$ \\Comment{Hidden explanation}\n\\If{$x=0$}\n\\State Hidden body words\n\\EndIf\n\\end{algorithmic}";
const example = (caption = "Literal caption") => `\\begin{algorithm}[ht]\n\\caption[Short caption]{${caption}}\\label{alg:kept}\n${bodies}\n\\end{algorithm}`;
function descendants(blocks) { return blocks.flatMap(block => [block, ...descendants(block.children || [])]); }
for (const newline of ["\n", "\r\n"]) {
  test(`algorithm caption is editable while the complete pseudocode remains protected ${newline.length}`, () => {
    const source = `\\begin{document}\nBefore.\n\n${example()}\n\nFollowing.\n\\end{document}\n`.replaceAll("\n", newline);
    const snapshot = parseDocument(source, "latex"), field = snapshot.fields.find(field => field.text === "Literal caption");
    assert.equal(Boolean(field), true);
    assert.equal(snapshot.fields.some(field => /Hidden|Input|Short caption|alg:kept/.test(field.text)), false);
    const body = descendants(snapshot.blocks).find(block => block.kind === "opaque" && source.slice(block.from, block.to) === bodies.replaceAll("\n", newline));
    assert.equal(Boolean(body), true);
    const plan = planEdit(snapshot, { kind: "replace", id: field.id, from: 8, to: 15, text: "title" });
    const expected = source.replace("Literal caption", "Literal title");
    assert.equal(plan?.source, expected);
    assert.equal(plan?.changes.length, 1);
    const fresh = parseDocument(expected, "latex"), updated = fresh.fields.find(field => field.text === "Literal title");
    assert.equal(planEdit(fresh, { kind: "replace", id: updated.id, from: 7, to: 7, text: "%" })?.source, expected.replace("Literal title", "Literal\\% title"));
    assert.equal(planEdit(fresh, { kind: "split", id: updated.id, from: 3 }) === null, true);
    const freshBody = descendants(fresh.blocks).find(block => block.kind === "opaque" && expected.slice(block.from, block.to) === bodies.replaceAll("\n", newline));
    assert.equal(Boolean(freshBody), true);
    const copied = sourceRange(fresh, [{ id: updated.id, from: 0, to: updated.text.length }, { from: freshBody.from, to: freshBody.to }]);
    assert.equal(copied !== null, true);
    assert.equal(expected.slice(copied.from, copied.to).includes("Hidden body words"), true);
    const following = fresh.fields.find(field => field.text === "Following.");
    assert.equal(planEdit(fresh, { kind: "replace", id: following.id, from: 9, to: 9, text: "X" })?.source, expected.replace("Following.", "FollowingX."));
  });
}
test("unknown algorithm programs, nonliteral captions and redefined float meanings stay protected", () => {
  for (const source of [example("\\unknown{Caption}"), example().replace("algorithmic", "customcode"),
    "\\renewenvironment{algorithm}{}{}\n" + example(), "\\newfloat{algorithm}{ht}{loa}\n" + example(),
    "\\renewcommand{\\caption}[1]{#1}\n" + example(), "\\let\\label\\other\n" + example()]) {
    assert.equal(parseDocument(source, "latex").fields.some(field => /Literal caption|Hidden|Input words/.test(field.text)), false);
  }
});
