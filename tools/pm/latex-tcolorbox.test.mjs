import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const keyResult = String.raw`Before stays.

\begin{tcolorbox}[title={Key result}, colback=blue!5, colframe=blue!50!black]
The estimated effect is positive in all three waves, with a standard error of 0.02.

The coefficient is $\beta > 0$ in every wave.
\end{tcolorbox}

After stays.
`;

const multilineOptions = String.raw`\begin{tcolorbox}[
  title={Note [draft]},
  colback={gray!10},
  colframe=black
]
Text here with \emph{emphasis}.
\end{tcolorbox}
`;

// Returns plain data only (count and text), never ProseMirror nodes, so assertion diffs stay small.
function containerCount(doc) {
  let count = 0;
  doc.descendants(node => {
    if (node.type.name === "container" && node.attrs.environment === "tcolorbox") count++;
  });
  return count;
}

function firstContainer(doc) {
  let found = null;
  doc.descendants(node => {
    if (!found && node.type.name === "container" && node.attrs.environment === "tcolorbox") found = node;
  });
  return found;
}

// Replace the first visible text occurrence of `target`; the planner must splice only that range.
function editText(source, target, replacement) {
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  let from = null;
  doc.descendants((node, pos) => {
    if (from == null && node.isText && node.text.includes(target)) from = pos + node.text.indexOf(target);
  });
  assert.ok(from != null, `Expected visible text ${target}`);
  const to = from + target.length;
  const map = createPositionMap(doc, source, "latex");
  const before = EditorState.create({ schema, doc });
  const transaction = before.tr.insertText(replacement, from, to);
  const result = planTransaction({ before, after: before.apply(transaction), source, format: "latex", map, transactions: [transaction] });
  assert.equal(result.reason, undefined);
  return result.source;
}

test("tcolorbox body is an editable container and its options stay byte-exact", () => {
  const doc = schema.nodeFromJSON(parse(keyResult, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), keyResult);
  assert.equal(containerCount(doc), 1, "tcolorbox is a container node");
  const box = firstContainer(doc);
  assert.equal(box.attrs.title, "Key result");
  assert.equal(box.childCount, 2);
  assert.equal(box.child(0).type.name, "paragraph");
  assert.equal(box.child(1).type.name, "paragraph");
});

test("editing prose inside a tcolorbox changes only the edited words", () => {
  const result = editText(keyResult, "positive", "negative");
  assert.equal(result, keyResult.replace("positive", "negative"));
  const reparsed = schema.nodeFromJSON(parse(result, "latex"));
  assert.equal(containerCount(reparsed), 1);
  const box = firstContainer(reparsed);
  assert.equal(box.attrs.title, "Key result");
  assert.match(box.textContent, /negative in all three waves/);
});

test("options with nested braces, brackets and line breaks survive a body edit", () => {
  const result = editText(multilineOptions, "Text here with", "Edited text with");
  assert.equal(result, multilineOptions.replace("Text here with", "Edited text with"));
  const reparsed = schema.nodeFromJSON(parse(result, "latex"));
  assert.equal(containerCount(reparsed), 1);
  assert.equal(firstContainer(reparsed).attrs.title, "Note [draft]");
});

test("a word shared by the title and the body edits only the body", () => {
  const source = String.raw`\begin{tcolorbox}[title={Result}]
Result in the body.
\end{tcolorbox}
`;
  const result = editText(source, "Result in", "Outcome in");
  assert.equal(result, String.raw`\begin{tcolorbox}[title={Result}]
Outcome in the body.
\end{tcolorbox}
`);
});

test("an edit in a body with a % comment changes only the edited words", () => {
  const source = String.raw`\begin{tcolorbox}
Effect is positive. % check the sign
Second line.
\end{tcolorbox}
`;
  const result = editText(source, "positive", "negative");
  assert.equal(result, String.raw`\begin{tcolorbox}
Effect is negative. % check the sign
Second line.
\end{tcolorbox}
`);
});

test("a comment between the box name and the options is projected out and the options stay exact", () => {
  const source = String.raw`\begin{tcolorbox}% setup
[title={Note}]
Body text here.
\end{tcolorbox}
`;
  const doc = schema.nodeFromJSON(parse(source, "latex"));
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(containerCount(doc), 1);
  const box = firstContainer(doc);
  assert.equal(box.attrs.title, "Note");
  assert.equal(box.textContent.includes("[title"), false, "options are not body text");
  const result = editText(source, "Body", "Edited");
  assert.equal(result, String.raw`\begin{tcolorbox}% setup
[title={Note}]
Edited text here.
\end{tcolorbox}
`);
});

test("an edit in one item of a list inside the box changes only that item", () => {
  const source = String.raw`\begin{tcolorbox}[colback=gray!10]
\begin{itemize}
  \item First point.
  \item Second point.
\end{itemize}
\end{tcolorbox}
`;
  const result = editText(source, "Second point", "Revised point");
  assert.equal(result, source.replace("Second point", "Revised point"));
  assert.equal(serialize(schema.nodeFromJSON(parse(result, "latex")).toJSON(), "latex"), result);
});

test("an edit in the second of two paragraphs keeps the separator and everything else byte-exact", () => {
  const source = String.raw`\begin{tcolorbox}[title={Pair}]
First paragraph.

Second paragraph.
\end{tcolorbox}
`;
  const result = editText(source, "Second", "Final");
  assert.equal(result, String.raw`\begin{tcolorbox}[title={Pair}]
First paragraph.

Final paragraph.
\end{tcolorbox}
`);
});

test("untouched tcolorbox documents round trip byte for byte", () => {
  for (const source of [keyResult, multilineOptions, String.raw`\begin{tcolorbox}
Plain body without options.
\end{tcolorbox}
`]) {
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
});

test("unsupported or malformed tcolorbox forms keep their exact source", () => {
  const cases = [
    // \tcblower splits the box into two parts; it is not supported, so the whole box stays source.
    String.raw`\begin{tcolorbox}[title={A}]
Upper text.
\tcblower
Lower text.
\end{tcolorbox}
`,
    // Unterminated environment.
    String.raw`\begin{tcolorbox}[title={Open}]
Never closed.
`,
    // Unbalanced options: the title brace never closes.
    String.raw`\begin{tcolorbox}[title={Broken, colback=red]
Body text.
\end{tcolorbox}
`,
    // A bare newline between the name and the options: LaTeX reads these as options, so keep the source.
    String.raw`\begin{tcolorbox}
[title={Note}]
Body text.
\end{tcolorbox}
`,
  ];
  for (const source of cases) {
    let doc;
    assert.doesNotThrow(() => { doc = schema.nodeFromJSON(parse(source, "latex")); });
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.equal(containerCount(doc), 0, `No editable container for: ${source.slice(0, 30)}`);
  }
});

test("code listings inside a box keep the whole box as source, with no editable code text", () => {
  for (const env of ["verbatim", "verbatim*", "Verbatim", "lstlisting", "minted", "comment", "filecontents"]) {
    const source = String.raw`\begin{tcolorbox}[title={Code}]
Intro text.

\begin{${env}}
code_with_underscore
\end{${env}}
\end{tcolorbox}
`;
    const doc = schema.nodeFromJSON(parse(source, "latex"));
    assert.equal(serialize(doc.toJSON(), "latex"), source, env);
    assert.equal(containerCount(doc), 0, env);
    let codeTextCount = 0;
    doc.descendants(node => {
      if (node.isText && node.text.includes("code_with")) codeTextCount++;
    });
    assert.equal(codeTextCount, 0, `No editable code text for ${env}`);
  }
});
