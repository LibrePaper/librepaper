import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse } from "../../web/src/lib/prosemirror/core.js";
import { applySourceChanges, joinChangesAtSameStart } from "../../web/src/lib/prosemirror-shared/native.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { applyProjectionUpdate, transactionChangesContextDefinition } from "../../web/src/lib/prosemirror/context-reconcile.js";
import { exposeCommittedTableSpaces } from "../../web/src/lib/prosemirror/table-spaces.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

// Visible text and mark names of every text block, as one string.
function outline(doc) {
  const blocks = [];
  doc.descendants(node => {
    if (!node.isTextblock) return;
    const runs = [];
    node.forEach(child => runs.push(`${child.isText ? child.text : child.type.name}<${child.marks.map(mark => mark.type.name).sort().join(",")}>`));
    blocks.push(runs.join(""));
  });
  return blocks.join("|");
}

// The ordering and checks of fromVisual in web/src/components/ProseMirrorPane.svelte, which applies
// every plan to the shared source. Returns the new source, or null where fromVisual refuses the plan.
function applyAsFromVisual(old, plan) {
  const changes = [...plan.changes].sort((a, b) => a.from - b.from);
  let end = -1;
  for (const change of changes) {
    if (!Number.isInteger(change.from) || !Number.isInteger(change.to) || change.from < end || change.to < change.from ||
        change.to > old.length || old.slice(change.from, change.to) !== change.expected || typeof change.insert !== "string") return null;
    end = change.to;
  }
  const result = [...changes].sort((a, b) => b.from - a.from).reduce((text, change) =>
    text.slice(0, change.from) + change.insert + text.slice(change.to), old);
  return result === plan.source ? result : null;
}

// Consecutive edits as in editor.js: the live state carries on as `before`, and each map comes
// from a fresh parse of the new source, with the live cell-edge spaces exposed again. An edit
// that changes hidden source updates the live document from the same kind of parse
// (reconcileAfterCommit), so a cleared cell keeps its own split of the padding.
function session(source, format) {
  const snapshot = live => {
    const json = parse(source, format);
    exposeCommittedTableSpaces(json, live);
    return schema.nodeFromJSON(json);
  };
  let state = EditorState.create({ schema, doc: docFor(source, format) });
  const commit = transactions => {
    const before = state;
    const after = transactions.reduce((current, transaction) => current.apply(transaction), before);
    const map = createPositionMap(snapshot(before.doc), source, format);
    const result = planTransaction({ before, after, source, format, map, transactions });
    assert.equal(result.reason, undefined, `planner declined an edit of ${JSON.stringify(source)}`);
    assert.equal(applyAsFromVisual(source, result), result.source, `the host refused an edit of ${JSON.stringify(source)}`);
    state = after;
    source = result.source;
    if (transactionChangesContextDefinition(transactions, format)) {
      state = state.apply(applyProjectionUpdate(state.tr, snapshot(state.doc)));
    }
    return source;
  };
  return {
    get state() { return state; },
    edit: build => commit([build(state.tr)]),
    commit,
    matchesReparse: () => assert.equal(outline(docFor(source, format)), outline(state.doc)),
    find(text) {
      let found = null;
      state.doc.descendants((node, pos) => {
        if (found || !node.isText || !node.text.includes(text)) return;
        const from = pos + node.text.indexOf(text);
        found = { from, to: from + text.length, marks: node.marks };
      });
      assert.ok(found, `missing text ${text}`);
      return found;
    },
  };
}

const pipe = content => `| Item   | ${content} | Note |\n|:-------|------:|---|\n| Tea    | 2     | ok |`;
const latex = content => String.raw`\begin{document}
\begin{tabular}{lll}
Item & ${content} & Note \\
Tea & 2 & ok \\
\end{tabular}
\end{document}`;
const typst = content => `#table(\n  columns: 3,\n  [Item], [${content}], [Note],\n  [Tea], [2], [ok],\n)`;
const pipeCells = ["**Price**", "__Price__", "*Price*", "~~Price~~", "`Price`{.r}", "***Price***", "~~**Price**~~",
  "[Price](https://example.org)", "[**Price**](https://example.org)"];
const cases = [
  ...["markdown", "quarto"].flatMap(format => pipeCells.map(cell => [format, pipe, cell])),
  ...[String.raw`\textbf{Price}`, String.raw`\emph{Price}`, String.raw`\texttt{Price}`, String.raw`\sout{Price}`,
    String.raw`\textbf{\emph{Price}}`, String.raw`\emph{\textbf{Price}}`, String.raw`\href{https://example.org}{Price}`,
  ].map(cell => ["latex", latex, cell]),
  ...["*Price*", "_Price_", "#strong[Price]", "#emph[Price]", "#strike[Price]", "_*Price*_",
    '#link("https://example.org")[Price]'].map(cell => ["typst", typst, cell]),
];

for (const [format, table, cell] of cases) {
  test(`${format}: deleting all of ${cell} empties the cell and it can be retyped`, () => {
    for (const keepMarks of [true, false]) {
      const edits = session(table(cell), format);
      const { from, to, marks } = edits.find("Price");
      assert.equal(edits.edit(tr => tr.delete(from, to)), table(""));
      edits.matchesReparse();
      const typed = edits.edit(tr => tr.insert(from, schema.text("X", keepMarks ? marks : [])));
      assert.equal(typed, table(keepMarks ? cell.replace("Price", "X") : "X"));
      edits.matchesReparse();
    }
  });

  test(`${format}: deleting ${cell} one character at a time reaches the same source`, () => {
    const edits = session(table(cell), format);
    const { from, to } = edits.find("Price");
    for (let end = to; end > from; end--) {
      const left = "Price".slice(0, end - 1 - from);
      assert.equal(edits.edit(tr => tr.delete(end - 1, end)), table(left ? cell.replace("Price", left) : ""));
    }
    edits.matchesReparse();
  });

  test(`${format}: typing over all of ${cell} keeps its wrapper`, () => {
    const edits = session(table(cell), format);
    const { from, to } = edits.find("Price");
    assert.equal(edits.edit(tr => tr.insertText("Cost", from, to)), table(cell.replace("Price", "Cost")));
    edits.matchesReparse();
  });
}

test("the exact source of an emptied bold cell", () => {
  for (const [format, source, expected] of [
    ["markdown", "| **Price** | Note |\n|:--|--:|\n| 2 | ok |", "|\x20\x20| Note |\n|:--|--:|\n| 2 | ok |"],
    ["markdown", "|**Price**|Note|\n|---|---|\n|2|ok|", "||Note|\n|---|---|\n|2|ok|"],
    ["latex", "\\begin{document}\n\\begin{tabular}{ll}\n\\textbf{Price} & Note \\\\\n2 & ok \\\\\n\\end{tabular}\n\\end{document}",
      "\\begin{document}\n\\begin{tabular}{ll}\n\x20& Note \\\\\n2 & ok \\\\\n\\end{tabular}\n\\end{document}"],
    ["typst", "#table(\n  columns: 2,\n  [*Price*], [Note],\n  [2], [ok],\n)", "#table(\n  columns: 2,\n  [], [Note],\n  [2], [ok],\n)"],
  ]) {
    const edits = session(source, format);
    const { from, to, marks } = edits.find("Price");
    assert.equal(edits.edit(tr => tr.delete(from, to)), expected);
    edits.matchesReparse();
    assert.equal(edits.edit(tr => tr.insert(from, schema.text("X", marks))), source.replace("Price", "X"));
    edits.matchesReparse();
  }
});

test("deleting only the marked part of a cell keeps the spaces around it", () => {
  for (const [format, table, cell] of [
    ["markdown", pipe, "a **Price** c"],
    ["quarto", pipe, "a **Price** c"],
    ["latex", latex, String.raw`a \textbf{Price} c`],
    ["typst", typst, "a *Price* c"],
    ["typst", typst, "a #strong[Price] c"],
  ]) {
    for (const keepMarks of [true, false]) {
      const edits = session(table(cell), format);
      const target = edits.find("Price");
      assert.equal(edits.edit(tr => tr.delete(target.from, target.to)), table("a\x20\x20c"));
      edits.matchesReparse();
      const typed = edits.edit(tr => tr.insert(target.from, schema.text("X", keepMarks ? target.marks : [])));
      assert.equal(typed, table(keepMarks ? cell.replace("Price", "X") : "a X c"));
      edits.matchesReparse();
    }
  }
});

test("an inner wrapper is removed without touching the outer one", () => {
  const edits = session(pipe("**all *Price* here**"), "markdown");
  const { from, to } = edits.find("Price");
  assert.equal(edits.edit(tr => tr.delete(from, to)), pipe("**all\x20\x20here**"));
  edits.matchesReparse();
});

test("a deletion that crosses a wrapper's edge removes the whole wrapper", () => {
  const edits = session(pipe("a **Price** c"), "markdown");
  const { from } = edits.find("Price");
  assert.equal(edits.edit(tr => tr.delete(from, from + "Price c".length)), pipe("a\x20"));
});

test("uneven cell padding survives emptying and retyping, and typing goes on", () => {
  const source = "| Item |  **Price**   |\n|------|-------------:|\n| Tea  |            2 |";
  const edits = session(source, "markdown");
  const { from, to, marks } = edits.find("Price");
  assert.equal(edits.edit(tr => tr.delete(from, to)), source.replace("**Price**", ""));
  assert.equal(edits.edit(tr => tr.insert(from, schema.text("X", marks))), source.replace("Price", "X"));
  assert.equal(edits.edit(tr => tr.insertText("y", from + 1)), source.replace("Price", "Xy"));
  edits.matchesReparse();
});

test("a batch of deletions that empties a wrapper also removes it", () => {
  const edits = session(pipe("**Price**"), "markdown");
  const { from, to } = edits.find("Price");
  const first = edits.state.tr.delete(to - 1, to);
  const second = edits.state.apply(first).tr.delete(from, to - 1);
  assert.equal(edits.commit([first, second]), pipe(""));
  edits.matchesReparse();
});

// Clear "Price", edit another cell and a later block, then retype X and go on typing.
function clearThenEditElsewhere(table, { cleared, retyped }) {
  const after = text => text.replace("Tea", "Teas") + "\n\nLaters.";
  for (const [marked, format] of [[false, "markdown"], [true, "markdown"], [true, "quarto"]]) {
    const wrap = text => marked ? `**${text}**` : text;
    const edits = session(table.replace("@", wrap("Price")) + "\n\nLater.", format);
    const { from, to, marks } = edits.find("Price");
    assert.equal(edits.edit(tr => tr.delete(from, to)), cleared + "\n\nLater.");
    edits.matchesReparse();
    assert.equal(edits.edit(tr => tr.insertText("s", edits.find("Tea").to)), cleared.replace("Tea", "Teas") + "\n\nLater.");
    edits.matchesReparse();
    assert.equal(edits.edit(tr => tr.insertText("s", edits.find("Later").to)), after(cleared));
    edits.matchesReparse();
    // An edit in an earlier cell of the document moves the cleared cell.
    const at = edits.find("Teas").from < from ? from + 1 : from;
    assert.equal(edits.edit(tr => tr.insert(at, schema.text("X", marks))), after(retyped.replace("@", wrap("X"))));
    edits.matchesReparse();
    assert.equal(edits.edit(tr => tr.insertText("y", at + 1)), after(retyped.replace("@", wrap("Xy"))));
    edits.matchesReparse();
  }
}

test("clearing an end cell adds only the outer pipe its own row leaves out", () => {
  for (const [table, cleared, retyped] of [
    // No outer pipes at all: last header cell, first header cell, last and first body cells.
    ["Name | @\n--- | ---\nTea | 2", "Name | |\n--- | ---\nTea | 2", "Name | @|\n--- | ---\nTea | 2"],
    ["@ | Name\n--- | ---\nTea | 2", "| | Name\n--- | ---\nTea | 2", "| @| Name\n--- | ---\nTea | 2"],
    ["Name | B\n--- | ---\nTea | @", "Name | B\n--- | ---\nTea | |", "Name | B\n--- | ---\nTea | @|"],
    ["Tea | B\n--- | ---\n@ | 2", "Tea | B\n--- | ---\n| | 2", "Tea | B\n--- | ---\n| @| 2"],
    // The header has outer pipes and the row does not.
    ["| Tea | B |\n|---|---|\n@ | y", "| Tea | B |\n|---|---|\n| | y", "| Tea | B |\n|---|---|\n| @| y"],
    ["| Tea | B |\n|---|---|\nx | @", "| Tea | B |\n|---|---|\nx | |", "| Tea | B |\n|---|---|\nx | @|"],
    // The header has none and the row has both, or only one.
    ["Tea | B\n--- | ---\n| @ | y |", "Tea | B\n--- | ---\n|\x20\x20| y |", "Tea | B\n--- | ---\n| @ | y |"],
    ["Tea | B\n--- | ---\n| @ | y", "Tea | B\n--- | ---\n|\x20\x20| y", "Tea | B\n--- | ---\n| @ | y"],
    ["Tea | B\n--- | ---\n| x | @", "Tea | B\n--- | ---\n| x | |", "Tea | B\n--- | ---\n| x | @|"],
    ["Tea | B\n--- | ---\n@ | y |", "Tea | B\n--- | ---\n| | y |", "Tea | B\n--- | ---\n| @| y |"],
    ["Tea | B\n--- | ---\nx | @ |", "Tea | B\n--- | ---\nx |\x20\x20|", "Tea | B\n--- | ---\nx | @ |"],
    // A middle cell needs no pipe.
    ["Tea | @ | C\n--- | --- | ---\n1 | 2 | 3", "Tea |\x20\x20| C\n--- | --- | ---\n1 | 2 | 3", "Tea | @ | C\n--- | --- | ---\n1 | 2 | 3"],
  ]) clearThenEditElsewhere(table, { cleared, retyped });
});

test("deleting the last character of an end cell is saved", () => {
  const table = row => `A | B\n--- | ---\n${row}`;
  for (const [row, text, cleared, retyped] of [
    ["x | y", "x", "| | y", "| X| y"],
    ["**x** | y", "x", "| | y", "| **X**| y"],
    ["xz | y", "xz", "| | y", "| X| y"],
    ["**xz** | y", "xz", "| | y", "| **X**| y"],
    ["x | y", "y", "x | |", "x | X|"],
    ["x | **y**", "y", "x | |", "x | **X**|"],
    ["| x | y |", "x", "|\x20\x20| y |", "| X | y |"],
  ]) {
    const edits = session(table(row), "markdown");
    const { from, to, marks } = edits.find(text);
    for (let end = to; end > from + 1; end--) {
      assert.equal(edits.edit(tr => tr.delete(end - 1, end)), table(row.replace(text, text.slice(0, end - 1 - from))));
    }
    assert.equal(edits.edit(tr => tr.delete(from, from + 1)), table(cleared));
    edits.matchesReparse();
    assert.equal(edits.edit(tr => tr.insert(from, schema.text("X", marks))), table(retyped));
    edits.matchesReparse();
  }
});

test("splices that start at one offset are joined in the order they apply", () => {
  const source = "**x** | y";
  const splice = (from, to, insert) => ({ from, to, expected: source.slice(from, to), insert });
  const show = changes => changes.map(({ from, to, expected, insert }) => `${from}-${to} ${expected}>${insert}`).join("; ");
  for (const [changes, joined, result] of [
    // An insertion and a deletion, in either order.
    [[splice(0, 0, "|"), splice(0, 5, "")], "0-5 **x**>|", "| | y"],
    [[splice(0, 5, ""), splice(0, 0, "|")], "0-5 **x**>|", "| | y"],
    // Two insertions keep their order, also before a deletion.
    [[splice(5, 5, "a"), splice(5, 5, "b")], "5-5 >ab", "**x**ab | y"],
    [[splice(0, 0, "a"), splice(0, 0, "b"), splice(0, 5, "c")], "0-5 **x**>abc", "abc | y"],
    // One ends where the next starts: already safe, left separate.
    [[splice(5, 5, "a"), splice(0, 5, "")], "0-5 **x**>; 5-5 >a", "a | y"],
    [[splice(0, 2, ""), splice(2, 3, "z")], "0-2 **>; 2-3 x>z", "z** | y"],
  ]) {
    const actual = joinChangesAtSameStart(changes);
    assert.equal(show(actual), joined);
    assert.equal(applySourceChanges(source, changes), result);
    assert.equal(applySourceChanges(source, actual), result);
    assert.equal(applyAsFromVisual(source, { changes: actual, source: result }), result);
  }
});

test("clearing both cells of a row without outer pipes keeps two columns", () => {
  const edits = session("A | B\n--- | ---\n**one** | **two**", "markdown");
  const one = edits.find("one");
  assert.equal(edits.edit(tr => tr.delete(one.from, one.to)), "A | B\n--- | ---\n| | **two**");
  const two = edits.find("two");
  assert.equal(edits.edit(tr => tr.delete(two.from, two.to)), "A | B\n--- | ---\n| | |");
  edits.matchesReparse();
  assert.equal(edits.edit(tr => tr.insertText("X", two.from)), "A | B\n--- | ---\n| | X|");
  assert.equal(edits.edit(tr => tr.insertText("Y", one.from)), "A | B\n--- | ---\n| Y| X|");
  edits.matchesReparse();
});

test("clearing an end cell across a wrapper's edge adds the pipe too", () => {
  const edits = session("A | B\n--- | ---\na **Price** c | y", "markdown");
  const from = edits.find("a ").from;
  assert.equal(edits.edit(tr => tr.delete(from, from + "a Price c".length)), "A | B\n--- | ---\n| | y");
  edits.matchesReparse();
});

test("paragraphs drop an emptied formatting wrapper but keep an anchor", () => {
  for (const [format, source, expected] of [
    ["markdown", "Some **Price** text.", "Some\x20\x20text."],
    ["quarto", "Some ***Price*** text.", "Some\x20\x20text."],
    ["latex", String.raw`Some \textbf{Price} text.`, "Some\x20\x20text."],
    ["typst", "Some *Price* text.", "Some\x20\x20text."],
    ["latex", String.raw`Some \hypertarget{a}{Price} text.`, String.raw`Some \hypertarget{a}{} text.`],
  ]) {
    const edits = session(source, format);
    const { from, to } = edits.find("Price");
    assert.equal(edits.edit(tr => tr.delete(from, to)), expected);
  }
});

// Delete "Price", then type X there, plain and with the old marks, and check the source after each edit.
function clearAndRetype(source, format, { cleared, plain, marked }) {
  for (const [keepMarks, typed] of [[false, plain], [true, marked]]) {
    const edits = session(source, format);
    const { from, to, marks } = edits.find("Price");
    assert.equal(edits.edit(tr => tr.delete(from, to)), cleared);
    edits.matchesReparse();
    assert.equal(edits.edit(tr => tr.insert(from, schema.text("X", keepMarks ? marks : []))), typed);
    edits.matchesReparse();
  }
}

test("emptied prose wrappers can be retyped in place", () => {
  for (const [format, wrapped] of [["markdown", "**Price**"], ["quarto", "~~Price~~"], ["latex", String.raw`\textbf{Price}`], ["typst", "*Price*"]]) {
    clearAndRetype(`Some ${wrapped} text.`, format, {
      cleared: "Some\x20\x20text.", plain: "Some X text.", marked: `Some ${wrapped.replace("Price", "X")} text.`,
    });
  }
});

test("an emptied wrapper never joins text to the LaTeX command before it", () => {
  clearAndRetype("\\noindent\\textbf{Price}\n\nAfter.", "latex", {
    cleared: "\\noindent\n\nAfter.", plain: "\\noindent X\n\nAfter.", marked: "\\noindent\\textbf{X}\n\nAfter.",
  });
  clearAndRetype("\\noindent\\textbf{Price}", "latex", {
    cleared: "\\noindent", plain: "\\noindent X", marked: "\\noindent\\textbf{X}",
  });
  clearAndRetype("\\noindent\\textbf{Price}x here.", "latex", {
    cleared: "\\noindent x here.", plain: "\\noindent Xx here.", marked: "\\noindent \\textbf{X}x here.",
  });
  clearAndRetype("Set \\quad\\textbf{Price}x here.", "latex", {
    cleared: "Set \\quad{}x here.", plain: "Set \\quad{}Xx here.", marked: "Set \\quad{}\\textbf{X}x here.",
  });
  clearAndRetype("Set \\quad\\textbf{Price} here.", "latex", {
    cleared: "Set \\quad here.", plain: "Set \\quad{}X here.", marked: "Set \\quad\\textbf{X} here.",
  });
});

test("an emptied first cell keeps its padding and stays apart from the rule before it", () => {
  const table = row => `\\begin{document}\n\\begin{tabular}{ll}\n${row} & Note \\\\\n2 & ok \\\\\n\\end{tabular}\n\\end{document}`;
  clearAndRetype(table("\\hline\\textbf{Price}"), "latex", {
    cleared: table("\\hline"), plain: table("\\hline X"), marked: table("\\hline\\textbf{X}"),
  });
  clearAndRetype(table("\\hline\n\\textbf{Price}"), "latex", {
    cleared: table("\\hline\n"), plain: table("\\hline\nX"), marked: table("\\hline\n\\textbf{X}"),
  });
  clearAndRetype(table("\\hline\\textbf{Price}x"), "latex", {
    cleared: table("\\hline x"), plain: table("\\hline Xx"), marked: table("\\hline \\textbf{X}x"),
  });
  clearAndRetype(table("a\\quad\\textbf{Price}x"), "latex", {
    cleared: table("a\\quad{}x"), plain: table("a\\quad{}Xx"), marked: table("a\\quad{}\\textbf{X}x"),
  });
  clearAndRetype(table("  \\textbf{Price}"), "latex", {
    cleared: table("\x20\x20"), plain: table("  X"), marked: table("  \\textbf{X}"),
  });
});

test("a cleared LaTeX cell keeps its padding through edits elsewhere", () => {
  for (const row of ["Item & @ & Note", "@ & Item & Note", "\\hline @ & Item & Note", "\\hline\n  @ & Item & Note", "@\n  & Item & Note"]) {
    for (const newline of ["\n", "\r\n"]) {
      for (const marked of [true, false]) {
        const wrap = text => marked && text ? `\\textbf{${text}}` : text;
        const table = (cell, note = "Note", last = "ok") =>
          `\\begin{tabular}{lll}\n${row.replace("Note", note).replace("@", wrap(cell))} \\\\\nTea & 2 & ${last} \\\\\n\\end{tabular}`.replaceAll("\n", newline);
        const edits = session(table("Price"), "latex");
        const { from, to, marks } = edits.find("Price");
        for (let end = to; end > from; end--) {
          assert.equal(edits.edit(tr => tr.delete(end - 1, end)), table("Price".slice(0, end - 1 - from)));
        }
        assert.equal(edits.edit(tr => tr.insertText("s", edits.find("Note").to)), table("", "Notes"));
        // Clearing a second cell updates the live table from a fresh parse.
        const last = edits.find("ok");
        assert.equal(edits.edit(tr => tr.delete(last.from, last.to)), table("", "Notes", ""));
        edits.matchesReparse();
        assert.equal(edits.edit(tr => tr.insert(from, schema.text("X", marks))), table("X", "Notes", ""));
        assert.equal(edits.edit(tr => tr.insertText("y", from + 1)), table("Xy", "Notes", ""));
        assert.equal(edits.edit(tr => tr.insertText("Z", last.from + 2)), table("Xy", "Notes", "Z"));
        edits.matchesReparse();
      }
    }
  }
});

test("fixed-width Pandoc tables keep their columns while a bold cell is emptied and retyped", () => {
  const tables = {
    simple: cell => `Item       Price tag\n---------  ---------\n${cell.padEnd(11)}1.20\nPear       0.85`,
    multiline: cell => `-----------------------------\n Name        Notes\n----------- ----------------\n ${cell.padEnd(12)}First line\n\n Beta        Single line\n-----------------------------`,
    grid: cell => `+-----------+----------+\n| Name      | Notes    |\n+===========+==========+\n| ${cell.padEnd(10)}| A value  |\n+-----------+----------+`,
  };
  for (const table of Object.values(tables)) {
    for (const keepMarks of [false, true]) {
      const wrap = text => keepMarks ? `**${text}**` : text;
      const edits = session(table("**Apple**"), "markdown");
      const { from, to, marks } = edits.find("Apple");
      assert.equal(edits.edit(tr => tr.delete(from, to)), table(""));
      edits.matchesReparse();
      assert.equal(edits.edit(tr => tr.insert(from, schema.text("X", keepMarks ? marks : []))), table(wrap("X")));
      edits.matchesReparse();
      assert.equal(edits.edit(tr => tr.insertText("y", from + 1)), table(wrap("Xy")));
      edits.matchesReparse();
    }
  }
});
