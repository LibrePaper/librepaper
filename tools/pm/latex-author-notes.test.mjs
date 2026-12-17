import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { parse, serialize, nodeSpecs, markSpecs } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const commands = ["todo", "TODO", "fixme", "FIXME", "placeholder"];
function nth(source, text, occurrence) {
  let at = -1;
  for (let index = 0; index < occurrence; index++) at = source.indexOf(text, at + 1);
  return at;
}

function replaceProse(source, needle, replacement, spelling, occurrence = 1) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (let at = node.text.indexOf(needle); at >= 0; at = node.text.indexOf(needle, at + needle.length)) matches.push(pos + at);
  });
  const from = matches[occurrence - 1];
  assert.equal(typeof from, "number", `literal prose occurrence ${occurrence} of ${needle}`);
  const native = nth(source, needle, occurrence);
  assert.ok(native >= 0);
  const map = createPositionMap(doc, source, "latex");
  assert.equal(map.toSource(from, 1), native, "repeated prose has exact native ownership");
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, from + needle.length);
  const plan = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(plan.reason, undefined);
  const expected = source.slice(0, native) + spelling + source.slice(native + needle.length);
  assert.equal(plan.source, expected);
  const fresh = schema.nodeFromJSON(parse(expected, "latex"));
  assert.equal(serialize(fresh.toJSON(), "latex"), expected);
  return expected;
}

function ownsSource(doc, invocation) {
  let owns = false;
  doc.descendants(node => {
    if (["raw_inline", "raw_block"].includes(node.type.name) && String(node.attrs.value).includes(invocation)) owns = true;
  });
  return owns;
}

for (const command of commands) {
  for (const options of ["", "[author={Editor},color=blue]"]) {
    for (const example of [false, true]) {
      for (const eol of ["\n", "\r\n"]) {
        test(`${command}${options} ${example ? "ltgexample" : "paragraph"} ${eol.length === 2 ? "CRLF" : "LF"} literal editing`, () => {
          let body = `Shared note before \\${command}${options}{Shared note} after Shared note.`;
          if (example) body = `\\begin{ltgexample}\n${body}\n\\end{ltgexample}`;
          let source = `\\documentclass{article}\n\\begin{document}\n\nBefore stays.\n\n${body}\n\nAfter stays.\n\\end{document}\n`.replaceAll("\n", eol);
          source = replaceProse(source, "Shared note", "Revised 50% note", "Revised 50\\% note", 2);
          source = replaceProse(source, "Revised", "Updated", "Updated");
          source = replaceProse(source, "After stays.", "After remains.", "After remains.");
          assert.equal(source.includes(`\\${command}${options}{Updated 50\\% note}`), true, "wrapper and options remain exact");
          assert.equal(source.includes("Shared note before"), true);
          assert.equal(source.includes("after Shared note."), true);
        });
      }
    }
  }
}

for (const command of commands) {
  test(`${command} unsafe argument preserves exact native fallback`, () => {
    for (const argument of [String.raw`Text \unknown{computed}`, String.raw`Text $x$`, String.raw`Text {group}`, String.raw`Text #1`]) {
      const invocation = `\\${command}[author=Editor]{${argument}}`;
      const source = `Before stays. ${invocation} After stays.`;
      const doc = schema.nodeFromJSON(parse(source, "latex"));
      assert.equal(serialize(doc.toJSON(), "latex"), source);
      assert.equal(ownsSource(doc, invocation), true, "unsupported argument stays in complete native source");
    }
  });

  test(`${command} missing or empty argument remains safe`, () => {
    for (const invocation of [`\\${command}`, `\\${command}{}`, `\\${command}[inline]{}`]) {
      const source = `Before stays. ${invocation} After stays.`;
      const doc = schema.nodeFromJSON(parse(source, "latex"));
      assert.equal(serialize(doc.toJSON(), "latex"), source);
      assert.equal(replaceProse(source, "After stays.", "After remains.", "After remains."), source.replace("After stays.", "After remains."));
    }
  });
}

test("unknown note-like macro stays opaque while adjacent prose edits remain exact", () => {
  const invocation = String.raw`\mytodo[author=Editor]{Private payload}`;
  const source = `Before stays. ${invocation} After stays.`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(doc.textContent.includes("Private payload"), false);
  assert.equal(ownsSource(doc, invocation), true);
  assert.equal(replaceProse(source, "After stays.", "After remains.", "After remains."), source.replace("After stays.", "After remains."));
});

test("user-defined todo remains opaque instead of exposing an assumed literal argument", () => {
  const definition = String.raw`\renewcommand{\todo}[1]{Generated #1 twice: #1}`;
  const invocation = String.raw`\todo{Private payload}`;
  const source = `\\documentclass{article}\n${definition}\n\\begin{document}\nBefore stays. ${invocation} After stays.\n\\end{document}\n`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(doc.textContent.includes("Private payload"), false);
  assert.equal(doc.textContent.includes("Generated"), false);
  assert.equal(ownsSource(doc, invocation), true);
  assert.equal(replaceProse(source, "After stays.", "After remains.", "After remains."), source.replace("After stays.", "After remains."));
});
