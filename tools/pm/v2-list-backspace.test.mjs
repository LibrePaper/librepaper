import "./v2-native-core.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const { parseDocument } = await import("../../web/src/lib/prosemirror-v2/parse.js");
const { planEdit } = await import("../../web/src/lib/prosemirror-v2/model.js");

function fixture(format, newline, body) {
  const latex = format === "latex";
  const marker = latex ? "\\item " : "- ";
  const prefix = latex ? ["\\begin{itemize}", marker + "First item"] : [marker + "First item"];
  const suffix = ["Following prose."];
  return {
    source: [...prefix, marker + body, ...(latex ? ["\\end{itemize}"] : []), "", ...suffix].join(newline),
    retainedList: [...prefix, ...(latex ? ["\\end{itemize}"] : [])].join(newline),
  };
}

function checkChanges(source, plan, newline) {
  let previousEnd = 0;
  let rebuilt = "";
  for (const change of plan.changes) {
    assert.ok(change.from >= previousEnd && change.to >= change.from && change.to <= source.length);
    assert.equal(source.slice(change.from, change.to), change.expected);
    rebuilt += source.slice(previousEnd, change.from) + change.insert;
    previousEnd = change.to;
  }
  assert.equal(rebuilt + source.slice(previousEnd), plan.source);
  if (newline === "\r\n") assert.doesNotMatch(plan.source.replaceAll(newline, ""), /[\r\n]/);
}

for (const format of ["markdown", "quarto", "typst", "latex"]) {
  for (const newline of ["\n", "\r\n"]) {
    const lineEnding = newline === "\n" ? "LF" : "CRLF";
    for (const checkbox of ["", "[X] "]) {
      test(`${format} ${lineEnding}: Backspace turns a ${checkbox ? "checked" : "plain"} bullet into prose`, () => {
        const { source, retainedList } = fixture(format, newline, (format === "latex" && checkbox ? "{} " : "") + checkbox + "Second item");
        const snapshot = parseDocument(source, format);
        const item = snapshot.fields.find(field => field.kind === "item" && field.text === "Second item");
        assert.ok(item);
        const plan = planEdit(snapshot, { kind: "join", id: item.id, from: 0, to: 0 });
        assert.ok(plan);
        checkChanges(source, plan, newline);
        assert.ok(plan.source.startsWith(retainedList + newline));
        assert.ok(plan.source.endsWith(newline + "Following prose."));
        assert.equal(plan.source.includes("[X]"), false);

        const fresh = parseDocument(plan.source, format);
        const prose = fresh.fields.find(field => field.kind === "prose" && field.text === "Second item");
        assert.ok(prose);
        assert.equal(plan.caret, prose.from);
        assert.deepEqual(fresh.fields.filter(field => field.kind === "item").map(field => field.text), ["First item"]);
      });
    }

    test(`${format} ${lineEnding}: Backspace on a final empty bullet uses list exit`, () => {
      const { source, retainedList } = fixture(format, newline, "");
      const snapshot = parseDocument(source, format);
      const item = snapshot.fields.find(field => field.kind === "item" && field.text === "");
      assert.ok(item);
      const operation = { id: item.id, from: 0, to: 0 };
      const plan = planEdit(snapshot, { kind: "join", ...operation });
      assert.ok(plan);
      assert.deepEqual(plan, planEdit(snapshot, { kind: "split", ...operation }));
      checkChanges(source, plan, newline);
      assert.ok(plan.source.startsWith(retainedList + newline));
      assert.ok(plan.source.endsWith(newline + "Following prose."));
      const fresh = parseDocument(plan.source, format);
      assert.ok(fresh.fields.some(field => field.kind === "prose" && !field.gap &&
        field.from === plan.caret && field.to === plan.caret));
    });
  }
}

for (const format of ["markdown", "quarto", "typst", "latex"]) {
  const latex = format === "latex";
  const marker = latex ? "\\item " : "- ";
  const list = items => [
    ...(latex ? ["\\begin{itemize}"] : []),
    ...items.map(item => marker + item),
    ...(latex ? ["\\end{itemize}"] : []),
  ].join("\n");

  for (const [target, remaining] of [["First item", ["Middle item", "Last item"]], ["Middle item", ["First item", "Last item"]]]) {
    test(`${format}: Backspace lifts ${target} without editing its siblings`, () => {
      const source = list(["First item", "Middle item", "Last item"]);
      const snapshot = parseDocument(source, format);
      const item = snapshot.fields.find(field => field.kind === "item" && field.text === target);
      assert.ok(item);
      const plan = planEdit(snapshot, { kind: "join", id: item.id, from: 0, to: 0 });
      assert.ok(plan);
      checkChanges(source, plan, "\n");
      const fresh = parseDocument(plan.source, format);
      const fields = fresh.fields.filter(field => field.kind === "item" || field.text === target);
      assert.deepEqual(fields.map(field => field.text), ["First item", "Middle item", "Last item"]);
      assert.deepEqual(fields.filter(field => field.kind === "item").map(field => field.text), remaining);
      const prose = fields.find(field => field.kind === "prose" && field.text === target);
      assert.ok(prose);
      assert.equal(plan.caret, prose.from);
    });
  }

  for (const lines of [["", "Last"], ["First", "", "Last"]]) {
    test(`${format}: removing an empty bullet before Last leaves exactly one blank`, () => {
      const snapshot = parseDocument(list(lines), format);
      const item = snapshot.fields.find(field => field.kind === "item" && field.text === "");
      const plan = planEdit(snapshot, { kind: "join", id: item.id, from: 0, to: 0 });
      assert.ok(plan);
      const fresh = parseDocument(plan.source, format);
      assert.deepEqual(fresh.fields.map(field => field.text), lines);
      assert.equal(fresh.fields.find(field => field.from === plan.caret)?.kind, "prose");
    });
  }

  test(`${format}: Backspace on a sole empty bullet leaves one editable paragraph`, () => {
    const snapshot = parseDocument(list([""]), format);
    const item = snapshot.fields.find(field => field.kind === "item" && field.text === "");
    assert.ok(item);
    const operation = { id: item.id, from: 0, to: 0 };
    const plan = planEdit(snapshot, { kind: "join", ...operation });
    assert.ok(plan);
    const fresh = parseDocument(plan.source, format);
    assert.deepEqual(fresh.fields.map(f => [f.kind, f.text, f.from]), [["prose", "", plan.caret]]);
  });
}

test("LaTeX enumerate inside the document body reuses its delimiters when lifting a middle item", () => {
  const newline = "\r\n";
  const source = [
    "\\begin{document}",
    "\\begin{enumerate}",
    "\\item First item",
    "\\item Middle item",
    "\\item Last item",
    "\\end{enumerate}",
    "\\end{document}",
  ].join(newline);
  const snapshot = parseDocument(source, "latex");
  const item = snapshot.fields.find(field => field.kind === "item" && field.text === "Middle item");
  assert.ok(item);
  const plan = planEdit(snapshot, { kind: "join", id: item.id, from: 0, to: 0 });
  assert.ok(plan);
  checkChanges(source, plan, newline);
  assert.equal(plan.source, [
    "\\begin{document}",
    "\\begin{enumerate}",
    "\\item First item",
    "\\end{enumerate}",
    "",
    "Middle item",
    "",
    "\\begin{enumerate}",
    "\\item Last item",
    "\\end{enumerate}",
    "\\end{document}",
  ].join(newline));
  assert.equal(plan.caret, plan.source.indexOf("Middle item"));
});
