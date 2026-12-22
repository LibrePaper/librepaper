import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";
const { parseDocument } = await import("../../web/src/lib/compiler-visual/source/parse.js");
const { planEdit } = await import("../../web/src/lib/compiler-visual/source/model.js");
function checkExit(source, format) {
  const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.kind === "item" && item.text === "");
  assert.equal(Boolean(field), true, "empty item has an owned field");
  const plan = planEdit(snapshot, { kind: "split", id: field.id, from: 0 });
  assert.equal(plan !== null, true, source);
  let written = source;
  for (const change of [...plan.changes].reverse()) {
    assert.equal(written.slice(change.from, change.to), change.expected);
    written = written.slice(0, change.from) + change.insert + written.slice(change.to);
  }
  assert.equal(written, plan.source);
  const fresh = parseDocument(plan.source, format), empty = fresh.fields.find(item => item.kind === "prose" && item.from === plan.caret && item.to === plan.caret && !item.gap);
  assert.equal(Boolean(empty), true, "exit caret owns a real empty prose paragraph");
  const typed = planEdit(fresh, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Saved" });
  assert.equal(typed?.source, plan.source.slice(0, plan.caret) + "Saved" + plan.source.slice(plan.caret));
  assert.equal(typed.source.includes("One"), true);
  if (source.includes("Following.")) assert.equal(typed.source.includes("Following."), true);
  return plan;
}
for (const format of ["markdown", "quarto", "typst"]) {
  for (const newline of ["\n", "\r\n"]) {
    for (const marker of ["- ", "1. ", "1) "]) {
      for (const tail of ["", `${newline}${newline}Following.`]) {
        test(`${format}: final empty ${marker} exits locally ${JSON.stringify([newline, tail])}`, () => {
          const source = `${marker}One${newline}${marker}${tail}`, plan = checkExit(source, format);
          assert.equal(plan.changes.length, 1);
          assert.equal(plan.changes[0].expected, marker);
          assert.equal(plan.source.startsWith(`${marker}One${newline}`), true);
        });
      }
    }
  }
  test(`${format}: two Enter operations leave a final item before following prose`, () => {
    const source = "- One\n\nFollowing.", snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.text === "One");
    const first = planEdit(snapshot, { kind: "split", id: field.id, from: 3 });
    assert.equal(first?.source, "- One\n- \n\nFollowing.");
    checkExit(first.source, format);
  });
}
for (const environment of ["itemize", "enumerate"]) {
  for (const document of [false, true]) {
    test(`latex: final empty ${environment} exits ${document ? "in document" : "standalone"}`, () => {
      const list = `\\begin{${environment}}\n\\item One\n\\item \n\\end{${environment}}`;
      const source = document ? `\\begin{document}\n${list}\n\nFollowing.\n\\end{document}\n` : list;
      const plan = checkExit(source, "latex");
      assert.equal(plan.source.includes(`\\item One\n\\end{${environment}}`), true);
      assert.equal(plan.changes.some(change => change.expected.includes("\\end{")), false);
    });
  }
}
test("middle and nested empty items decline exit", () => {
  for (const [format, source] of [["markdown", "- One\n- \n- Three"], ["markdown", "- Parent\n  - One\n  - "],
    ["latex", "\\begin{itemize}\n\\item One\n\\item \n\\item Three\n\\end{itemize}"]]) {
    const snapshot = parseDocument(source, format), field = snapshot.fields.find(item => item.kind === "item" && item.text === "");
    assert.equal(Boolean(field), true);
    assert.equal(planEdit(snapshot, { kind: "split", id: field.id, from: 0 }) === null, true);
  }
});


test("latex: CRLF final empty item preserves closers and following prose", () => {
  const source = "\\begin{document}\r\n\\begin{itemize}\r\n\\item One\r\n\\item \r\n\\end{itemize}\r\n\r\nFollowing.\r\n\\end{document}\r\n";
  const plan = checkExit(source, "latex");
  assert.equal(plan.source.includes("\\item One\r\n\\end{itemize}"), true);
  assert.equal(plan.source.replaceAll("\r\n", "").includes("\n"), false);
});

test("latex: hidden trailing bytes are never removed to exit an item", () => {
  const source = "\\begin{itemize}\n\\item One\n\\item \n% retained\n\\end{itemize}";
  const snapshot = parseDocument(source, "latex");
  assert.equal(snapshot.source.includes("% retained"), true);
  const items = snapshot.fields.filter(item => item.kind === "item");
  assert.equal(items.length > 0, true);
  for (const field of items) {
    const plan = planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length });
    if (plan) {
      assert.equal(plan.source.includes("% retained"), true);
      assert.equal(plan.changes.some(change => change.expected.includes("% retained")), false);
    }
  }
});


for (const format of ["markdown", "quarto", "typst"]) {
  for (const newline of ["\n", "\r\n"]) test(`${format}: list exit gives exactly one blank paragraph before following prose ${newline.length}`, () => {
    const source = `- One${newline}- ${newline}${newline}Following.`;
    const plan = checkExit(source, format);
    assert.equal(plan.source, `- One${newline.repeat(4)}Following.`);
    const fresh = parseDocument(plan.source, format), field = fresh.fields.find(item => item.from === plan.caret && item.text === "" && item.kind === "prose");
    assert.equal(planEdit(fresh, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" })?.source,
      `- One${newline.repeat(2)}New${newline.repeat(2)}Following.`);
  });
}
for (const newline of ["\n", "\r\n"]) test(`latex: exact exit spacing retains closer indentation ${newline.length}`, () => {
  const source = ["\\begin{document}", "\\begin{itemize}", "\\item One", "\\item ", "  \\end{itemize}", "", "Following.", "\\end{document}"].join(newline);
  const plan = checkExit(source, "latex");
  const expected = ["\\begin{document}", "\\begin{itemize}", "\\item One", "  \\end{itemize}"].join(newline) + newline.repeat(4) + "Following." + newline + "\\end{document}";
  assert.equal(plan.source, expected);
  const fresh = parseDocument(plan.source, "latex"), field = fresh.fields.find(item => item.from === plan.caret && item.text === "" && item.kind === "prose");
  assert.equal(planEdit(fresh, { kind: "replace", id: field.id, from: 0, to: 0, text: "New" })?.source,
    expected.replace(newline.repeat(4), newline.repeat(2) + "New" + newline.repeat(2)));
});

for (const [format, before, task, next, after] of [
  ["markdown", "- Parent\r\n", "  - [X] Done", "  - [ ] ", "\r\n\r\nFollowing."],
  ["quarto", "", "- [x] Done", "- [ ] ", "\n\nFollowing."],
  ["typst", "", "- [x] Done", "- [ ] ", "\n\nFollowing."],
  ["latex", "\\begin{itemize}\n", "  \\item{} [x] Done", "  \\item{} [ ] ", "\n\\end{itemize}"],
]) {
  test(`${format}: Enter after a checked item inserts an unchecked editable sibling`, () => {
    const source = before + task + after;
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const at = before.length + task.length;
    const snapshot = parseDocument(source, format);
    const field = snapshot.fields.find(item => item.kind === "item" && item.text === "Done");
    assert.ok(field);
    const plan = planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length });
    const insert = newline + next;
    assert.deepEqual(plan?.changes, [{ from: at, to: at, expected: "", insert }]);
    assert.equal(plan.caret, at + insert.length);
    assert.equal(plan.source, before + task + insert + after);
    const fresh = parseDocument(plan.source, format);
    const empty = fresh.fields.find(item => item.kind === "item" && item.text === "" && item.from === plan.caret);
    assert.ok(empty, "the new checkbox has an editable item field");
    const typed = planEdit(fresh, { kind: "replace", id: empty.id, from: 0, to: 0, text: "Next task" });
    assert.equal(typed?.source, before + task + insert + "Next task" + after);
  });
}

test("latex: Enter in an ordinary item inserts a sibling before an indented closer", () => {
  const source = "\\begin{itemize}\n    \\item One\n  \\end{itemize}\n";
  const snapshot = parseDocument(source, "latex");
  const field = snapshot.fields.find(item => item.kind === "item" && item.text === "One");
  assert.ok(field);
  const at = source.indexOf("One") + "One".length;
  const insert = "\n    \\item ";
  const plan = planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length });
  assert.deepEqual(plan?.changes, [{ from: at, to: at, expected: "", insert }]);
  assert.equal(plan.source, "\\begin{itemize}\n    \\item One\n    \\item \n  \\end{itemize}\n");
  assert.equal(plan.caret, at + insert.length);
});

test("markdown: Enter at the end of a styled list item preserves its closing delimiter", () => {
  const source = "- Draft **notes**\n\nFollowing.";
  const snapshot = parseDocument(source, "markdown");
  const field = snapshot.fields.find(item => item.text === "notes");
  assert.ok(field);
  const at = source.indexOf("\n");
  const plan = planEdit(snapshot, { kind: "split", id: field.id, from: field.text.length });
  assert.deepEqual(plan?.changes, [{ from: at, to: at, expected: "", insert: "\n- " }]);
  assert.equal(plan.source, "- Draft **notes**\n- \n\nFollowing.");
  assert.equal(plan.caret, at + "\n- ".length);
});
