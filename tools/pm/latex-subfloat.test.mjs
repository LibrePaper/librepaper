import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { nodeSpecs, markSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { subfloatPanels } from "../../web/src/lib/prosemirror/latex-subfloat.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });

const graphic = String.raw`\includegraphics[width=0.45\linewidth]{figure.png}`;

const labelledSource = String.raw`\begin{figure}[htbp]
  \centering
  \subfloat[Low income\label{fig:sf-low}]{${graphic}}
  \hfill
  \subfloat[High income\label{fig:sf-high}]{${graphic}}
  \caption{Income groups compared.}
\end{figure}
`;

const listSource = String.raw`\begin{figure}[htbp]
  \centering
  \subfloat[Short][A longer caption for the list]{${graphic}}
  \quad
  \subfloat[Long panel]{${graphic}}\\
  \caption{Optional list entry in the first bracket.}
\end{figure}
`;

const bracedSource = String.raw`\begin{figure}[htbp]
  \centering
  \subfloat[A caption with {]} inside]{${graphic}}
  \hfill
  \subfloat[Plain]{${graphic}}
  \caption{Braces in a sub-caption.}
\end{figure}
`;

const commentSource = String.raw`\begin{figure}[htbp]
  \centering
  % panels ] side { by side
  \subfloat[Left]{%
    ${graphic}}\quad
  \subfloat[Right]{${graphic}}
  \caption{Commented layout.}
\end{figure}
`;

function parsedDoc(source) {
  return schema.nodeFromJSON(parse(source, "latex"));
}

function topFigure(doc) {
  let figure = null;
  doc.descendants(node => {
    if (!figure && node.type.name === "figure") figure = node;
  });
  return figure;
}

function locate(doc, target) {
  let range = null;
  doc.descendants((node, pos) => {
    if (range || !node.isText) return;
    const index = node.text.indexOf(target);
    if (index >= 0) range = { from: pos + index, to: pos + index + target.length };
  });
  assert.ok(range, `Expected editable text ${JSON.stringify(target)}`);
  return range;
}

// `edit` receives the transaction and the document and returns the transaction.
function planEdit(source, edit) {
  const doc = parsedDoc(source);
  const before = EditorState.create({ schema, doc });
  const transaction = edit(before.tr, doc);
  return planTransaction({
    before,
    after: before.apply(transaction),
    source,
    format: "latex",
    map: createPositionMap(doc, source, "latex"),
    transactions: [transaction],
  });
}

function editResult(source, target, replacement) {
  return planEdit(source, (tr, doc) => {
    const { from, to } = locate(doc, target);
    return replacement ? tr.insertText(replacement, from, to) : tr.delete(from, to);
  });
}

function editText(source, target, replacement) {
  const result = editResult(source, target, replacement);
  assert.equal(result.reason, undefined);
  const old = topFigure(parsedDoc(source)), next = topFigure(parsedDoc(result.source));
  assert.equal(next.attrs.figureLayout, old.attrs.figureLayout);
  assert.equal(next.childCount, old.childCount);
  return result.source;
}

function assertRefused(result) {
  assert.equal(result.reason, "subfloat-caption-bracket");
  assert.equal(result.source, undefined);
}

test("subfloat panels and the main caption parse as one subfloat figure with editable captions", () => {
  const doc = parsedDoc(labelledSource);
  const figure = topFigure(doc);
  assert.ok(figure);
  assert.equal(figure.attrs.figureLayout, "subfloat");
  assert.deepEqual(figure.attrs.images, ["figure.png", "figure.png"]);
  assert.equal(figure.attrs.captionRanges.length, 3);
  assert.equal(figure.childCount, 3);
  assert.deepEqual(figure.attrs.columnWidths, ["45%", "45%"]);
  assert.deepEqual(figure.attrs.imageWidths, ["100%", "100%"]);
  assert.equal(serialize(doc.toJSON(), "latex"), labelledSource);
});

test("subfloat panel captions and the main caption edit in place with labels kept exact", () => {
  assert.equal(
    editText(labelledSource, "Low income", "Lower income"),
    labelledSource.replace("Low income", "Lower income"),
  );
  assert.equal(
    editText(labelledSource, "High income", "Upper income"),
    labelledSource.replace("High income", "Upper income"),
  );
  assert.equal(
    editText(labelledSource, "Income groups compared.", "Income by group."),
    labelledSource.replace("Income groups compared.", "Income by group."),
  );
});

test("the second of two options is the editable caption and the list entry stays exact", () => {
  const doc = parsedDoc(listSource);
  assert.equal(topFigure(doc).attrs.figureLayout, "subfloat");
  assert.ok(!doc.textContent.includes("Short"));
  assert.equal(
    editText(listSource, "A longer caption for the list", "A new caption"),
    listSource.replace("[Short][A longer caption for the list]", "[Short][A new caption]"),
  );
  assert.equal(editText(listSource, "Long panel", "Second panel"), listSource.replace("Long panel", "Second panel"));
});

test("identical list entry and caption text edits only the caption", () => {
  const source = listSource.replace("[Short][A longer caption for the list]", "[Same text][Same text]");
  assert.equal(editText(source, "Same text", "Other text"), source.replace("[Same text][Same text]", "[Same text][Other text]"));
});

test("an empty visible option keeps an empty caption and never exposes the list entry", () => {
  const panel = "[Short][A longer caption for the list]";
  for (const options of ["", "[]", "[][]", "[Short][]", "[Short][ ]"]) {
    const source = listSource.replace(panel, options);
    const doc = parsedDoc(source), figure = topFigure(doc);
    assert.equal(figure.attrs.figureLayout, "subfloat");
    assert.equal(figure.childCount, options ? 3 : 2);
    assert.ok(!doc.textContent.includes("Short"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
    assert.equal(editText(source, "Long panel", "Second panel"), source.replace("Long panel", "Second panel"));
  }
  const suppressed = listSource.replace(panel, "[][Only a caption]");
  assert.equal(editText(suppressed, "Only a caption", "Edited"), suppressed.replace("[][Only a caption]", "[][Edited]"));
});

// Runs consecutive edits on one document, as the editor does: the live document is
// kept and each position map comes from a fresh parse of the latest source.
function editSession(source) {
  let state = EditorState.create({ schema, doc: parsedDoc(source) });
  return edit => {
    const transaction = edit(state.tr, state.doc);
    const after = state.apply(transaction);
    const result = planTransaction({
      before: state, after, source, format: "latex",
      map: createPositionMap(parsedDoc(source), source, "latex"), transactions: [transaction],
    });
    assert.equal(result.reason, undefined);
    source = result.source;
    state = after;
    const reparsed = topFigure(parsedDoc(source));
    assert.equal(reparsed?.attrs.figureLayout, "subfloat");
    assert.equal(reparsed.childCount, topFigure(state.doc).childCount);
    return source;
  };
}

function captionStart(doc, index) {
  let at = null;
  doc.descendants((node, pos) => {
    if (at != null || node.type.name !== "figure") return;
    at = pos + 2;
    for (let i = 0; i < index; i++) at += node.child(i).nodeSize;
  });
  return at;
}

function retypeCaption(source, index, { clear = true } = {}) {
  const step = editSession(source);
  const cleared = clear ? step((tr, doc) => {
    const at = captionStart(doc, index);
    return tr.delete(at, doc.resolve(at).end());
  }) : source;
  step((tr, doc) => tr.insertText("N", captionStart(doc, index)));
  return { cleared, typed: step((tr, doc) => tr.insertText("ew", captionStart(doc, index) + 1)) };
}

// Everything a reader could edit as prose; atoms and source blocks are excluded.
function proseText(doc) {
  const parts = [];
  doc.descendants(node => { if (node.isText) parts.push(node.text); });
  return parts.join("\n");
}

const inExample = body => `\\begin{example}\nSome prose before.\n\n${body}\\end{example}\n`;
const unsupportedFigure = String.raw`\begin{figure}
  \subfloat[Bold]{\textbf{Note}${graphic}}
  \hfill
  \subfloat[Plain]{${graphic}}
  \caption{Rich panel content.}
\end{figure}
`;

test("an opening bracket or a quote typed in a caption keeps the figure editable", () => {
  for (const source of [labelledSource, inExample(labelledSource)]) {
    for (const typed of ["[", '"']) {
      const step = editSession(source);
      const first = step((tr, doc) => tr.insertText(typed, captionStart(doc, 0) + 3));
      assert.equal(first, source.replace("[Low income", `[Low${typed} income`));
      const second = step((tr, doc) => tr.insertText("Very ", captionStart(doc, 1)));
      assert.equal(second, first.replace("[High income", "[Very High income"));
    }
  }
});

test("panels whose bodies span lines are editable", () => {
  const source = String.raw`\begin{figure}[htbp]
  \centering
  \subfloat[Left]{
    ${graphic}
  }
  \hfill
  \subfloat[Short][Right]{
    ${graphic}
    \label{fig:right}
  }
  \caption{Two panels.}
\end{figure}
`;
  const doc = parsedDoc(source);
  assert.equal(topFigure(doc)?.attrs.figureLayout, "subfloat");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  const step = editSession(source);
  const first = step((tr, live) => tr.insertText("Far l", captionStart(live, 0), captionStart(live, 0) + 1));
  assert.equal(first, source.replace("[Left]", "[Far left]"));
  const second = step((tr, live) => tr.insertText("Far r", captionStart(live, 1), captionStart(live, 1) + 1));
  assert.equal(second, first.replace("[Right]", "[Far right]"));
});

test("a separator on the same line as the next panel keeps both panels editable", () => {
  for (const separator of ["\\hfill", "\\quad", "\\qquad"]) {
    for (const body of [graphic, `\n    ${graphic}\n  `]) {
      const source = `\\begin{figure}
  \\centering
  \\subfloat[Panel A]{${body}}${separator}\\subfloat[Panel B]{${body}}
  \\caption{Two panels.}
\\end{figure}
`;
      assert.equal(serialize(parsedDoc(source).toJSON(), "latex"), source);
      const step = editSession(source);
      const first = step((tr, doc) => tr.insertText("[", captionStart(doc, 1) + 5));
      assert.equal(first, source.replace("[Panel B]", "[Panel[ B]"));
      const second = step((tr, doc) => tr.insertText("Left ", captionStart(doc, 0)));
      assert.equal(second, first.replace("[Panel A]", "[Left Panel A]"));
    }
  }
});

test("a multi-line subfloat figure inside center or landscape stays source", () => {
  for (const environment of ["center", "landscape"]) {
    const source = `\\begin{${environment}}
\\begin{figure}
  \\subfloat[Left]{
    ${graphic}
  }
  \\hfill
  \\subfloat[Right]{
    ${graphic}
  }
  \\caption{Two panels.}
\\end{figure}
\\end{${environment}}
`;
    const doc = parsedDoc(source);
    assert.equal(doc.childCount, 1);
    assert.equal(doc.firstChild.type.name, "raw_block");
    assert.equal(proseText(doc), "");
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
});

test("a subfloat outside a supported figure keeps its source and is not prose", () => {
  for (const source of [
    `Before.\n\n\\subfloat[Left]{${graphic}}\n\nAfter.\n`,
    `Before.\n\n\\subfloat[Left]{\n  ${graphic}\n}\n\nAfter.\n`,
    `See \\subfloat[Left]{${graphic}} here.\n`,
    unsupportedFigure,
    unsupportedFigure.replace(String.raw`{\textbf{Note}`, "{\n    \\textbf{Note}"),
    unsupportedFigure.replace("[Bold]", '[Bold "]'),
  ]) {
    const doc = parsedDoc(source);
    assert.notEqual(topFigure(doc)?.attrs.figureLayout, "subfloat");
    assert.ok(!/subfloat|includegraphics|Left|Bold|Plain/.test(proseText(doc)));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  }
});

test("an unsupported subfloat figure beside a supported one can be deleted", () => {
  const source = inExample(`${labelledSource}\n${unsupportedFigure}`);
  const result = planEdit(source, (tr, doc) => {
    const figures = [];
    doc.descendants((node, pos) => { if (node.type.name === "figure") figures.push([pos, pos + node.nodeSize]); });
    assert.equal(figures.length, 2);
    return tr.delete(...figures[1]);
  });
  assert.equal(result.reason, undefined);
  assert.equal(result.source, inExample(labelledSource));
});

test("a refused bracket stays refused when another subfloat figure is then deleted", () => {
  const other = labelledSource.replace("Low income", "Other panel");
  const source = inExample(`${labelledSource}\n${other}`);
  const doc = parsedDoc(source);
  const map = createPositionMap(doc, source, "latex");
  const before = EditorState.create({ schema, doc });
  const typed = before.tr.insertText("]", captionStart(doc, 0) + 3);
  const pending = before.apply(typed);
  assertRefused(planTransaction({ before, after: pending, source, format: "latex", map, transactions: [typed] }));
  let range = null;
  pending.doc.descendants((node, pos) => { if (node.type.name === "figure") range = [pos, pos + node.nodeSize]; });
  const deletion = pending.tr.delete(...range);
  assertRefused(planTransaction({ before, after: pending.apply(deletion), source, format: "latex", map, transactions: [typed, deletion] }));
});

test("a panel caption can be cleared and typed again", () => {
  for (const [source, index, old] of [
    [bracedSource, 1, "[Plain]"],
    [listSource, 0, "[Short][A longer caption for the list]"],
    [labelledSource, 0, String.raw`[Low income\label{fig:sf-low}]`],
    [labelledSource, 1, String.raw`[High income\label{fig:sf-high}]`],
    [listSource.replace("[Short][A longer caption for the list]", String.raw`[Short][Long\label{fig:two}]`), 0, String.raw`[Short][Long\label{fig:two}]`],
  ]) {
    const withCaption = text => old.replace(/\[[^[\]\\]*(\\label\{[^{}]*\})?\]$/, (_, label = "") => `[${text}${label}]`);
    const { cleared, typed } = retypeCaption(source, index);
    assert.equal(cleared, source.replace(old, withCaption("")));
    assert.equal(typed, source.replace(old, withCaption("New")));
  }
});

test("typing into an authored empty option fills the visible caption", () => {
  const panel = "[Short][A longer caption for the list]";
  for (const [options, expected] of [
    ["[]", "[New]"],
    ["[Short][]", "[Short][New]"],
    ["[][]", "[][New]"],
    [String.raw`[\label{fig:empty}]`, String.raw`[New\label{fig:empty}]`],
  ]) {
    const { typed } = retypeCaption(listSource.replace(panel, options), 0, { clear: false });
    assert.equal(typed, listSource.replace(panel, expected));
  }
});

test("a subfloat figure inside a container is editable and guarded", () => {
  const source = inExample(listSource);
  const doc = parsedDoc(source);
  assert.equal(doc.firstChild.type.name, "container");
  assert.equal(topFigure(doc).attrs.figureLayout, "subfloat");
  assert.equal(serialize(doc.toJSON(), "latex"), source);
  assert.equal(editText(source, "Long panel", "Second panel"), source.replace("Long panel", "Second panel"));
  assert.equal(editText(source, "in the first", "in [the] first"), source.replace("in the first", "in [the] first"));
  assertRefused(editResult(source, "Long panel", "Long] panel"));
  const old = "[Short][A longer caption for the list]";
  const { cleared, typed } = retypeCaption(source, 0);
  assert.equal(cleared, source.replace(old, "[Short][]"));
  assert.equal(typed, source.replace(old, "[Short][New]"));
});

test("a figure with a single two-option panel is editable", () => {
  const source = String.raw`\begin{figure}[htbp]
  \centering
  \subfloat[Short][A longer caption for the list]{${graphic}}
  \caption{One panel.}
\end{figure}
`;
  assert.equal(topFigure(parsedDoc(source)).attrs.figureLayout, "subfloat");
  assert.equal(editText(source, "A longer caption for the list", "Edited"), source.replace("A longer caption for the list", "Edited"));
  assert.equal(editText(source, "One panel.", "Just one."), source.replace("One panel.", "Just one."));
});

test("a closing bracket inside a braced option is not the end of the caption", () => {
  const doc = parsedDoc(bracedSource);
  assert.equal(topFigure(doc).attrs.figureLayout, "subfloat");
  assert.equal(serialize(doc.toJSON(), "latex"), bracedSource);
  assert.equal(editText(bracedSource, "inside", "within"), bracedSource.replace("inside]", "within]"));
  assert.equal(editText(bracedSource, "A caption", "One caption"), bracedSource.replace("A caption", "One caption"));
});

test("a closing bracket outside braces in a panel caption is refused", () => {
  assertRefused(editResult(labelledSource, "Low income", "Low] income"));
  assertRefused(editResult(labelledSource, "Low income", "Low][income"));
  assertRefused(editResult(listSource, "A longer caption", "A [longer] caption"));
  assertRefused(editResult(commentSource, "Right", "Right]"));
  // Typed braces are escaped, so they do not protect the bracket.
  assertRefused(editResult(labelledSource, "Low income", "Low {]} income"));
  assertRefused(planEdit(labelledSource, (tr, doc) => tr.insertText("]", locate(doc, "Low income").from + 3)));
  // A brace group that follows the bracket must not pass for the panel body.
  assertRefused(editResult(bracedSource.replace("{]}", "{x}"), "with ", "with ]"));
});

test("removing the braces around an existing bracket is refused", () => {
  assertRefused(editResult(bracedSource, "{]}", "]"));
  assertRefused(editResult(bracedSource, "{", ""));
  assertRefused(editResult(bracedSource, "}", ""));
  const bold = bracedSource.replace("with {]} inside", String.raw`with \textbf{x]y} inside`);
  assert.equal(editText(bold, "x]y", "x]]y"), bold.replace("x]y", "x]]y"));
  assertRefused(planEdit(bold, (tr, doc) => {
    const { from, to } = locate(doc, "x]y");
    return tr.removeMark(from, to, schema.marks.strong);
  }));
});

test("the guard also covers edits planned by rewriting the whole caption", () => {
  const source = labelledSource.replace("Low income", "Low $x$ income");
  const replaceMath = text => planEdit(source, (tr, doc) => {
    let at = null;
    doc.descendants((node, pos) => { if (node.type.name === "math_inline") at = pos; });
    return tr.insertText(text, at, at + 1);
  });
  assert.equal(replaceMath("z").source, source.replace("$x$", "z"));
  assertRefused(replaceMath("]"));
});

test("the main caption and other figure layouts accept a closing bracket", () => {
  assert.equal(
    editText(labelledSource, "Income groups", "Income [all] groups]"),
    labelledSource.replace("Income groups", "Income [all] groups]"),
  );
  const boxes = String.raw`\begin{figure}
  \subcaptionbox{Low income}{${graphic}}
  \hfill
  \subcaptionbox{High income}{${graphic}}
  \caption{Two boxes.}
\end{figure}
`;
  assert.equal(topFigure(parsedDoc(boxes)).attrs.figureLayout, "subcaptionbox");
  assert.equal(editText(boxes, "Low income", "Low] income"), boxes.replace("Low income", "Low] income"));
});

test("replacing the figure through its source may change the options", () => {
  const next = labelledSource.replace("[Low income", "[Entry][Low income");
  const result = planEdit(labelledSource, (tr, doc) =>
    tr.replaceWith(0, doc.firstChild.nodeSize, topFigure(parsedDoc(next))));
  assert.equal(result.reason, undefined);
  assert.equal(result.source, next);
});

test("option scanning honours escapes and braces", () => {
  assert.deepEqual(subfloatPanels(String.raw`\subfloat[a \] b {]}]{g}`), [[1, "", "g"]]);
  assert.deepEqual(subfloatPanels(String.raw`\subfloat[entry] [a]{g}`), [[2, "entry", "g"]]);
  assert.deepEqual(subfloatPanels(String.raw`\subfloat[a \\] b]{g}`), [null]);
});

test("hfill, quad, double backslash, comments and whitespace between panels round-trip exactly", () => {
  const doc = parsedDoc(commentSource);
  assert.equal(topFigure(doc).attrs.figureLayout, "subfloat");
  assert.equal(serialize(doc.toJSON(), "latex"), commentSource);
  assert.equal(editText(commentSource, "Right", "Second"), commentSource.replace("Right", "Second"));
});

test("unedited subfloat figures round-trip byte for byte", () => {
  for (const source of [labelledSource, listSource, bracedSource, commentSource]) {
    assert.equal(serialize(parsedDoc(source).toJSON(), "latex"), source);
  }
});

const fallbacks = {
  unterminatedOption: String.raw`\begin{figure}[htbp]
  \subfloat[Low income{${graphic}}
  \subfloat[High]{${graphic}}
  \caption{Broken option.}
\end{figure}
`,
  unterminatedGroup: String.raw`\begin{figure}[htbp]
  \subfloat[Low income]{${graphic}
  \subfloat[High]{${graphic}}
  \caption{Broken group.}
\end{figure}
`,
  richPanel: String.raw`\begin{figure}[htbp]
  \subfloat[Bold]{\textbf{Note}${graphic}}
  \hfill
  \subfloat[Plain]{${graphic}}
  \caption{Rich panel content.}
\end{figure}
`,
  unknownBetweenPanels: String.raw`\begin{figure}[htbp]
  \subfloat[Left]{${graphic}}
  \vspace{1em}
  \subfloat[Right]{${graphic}}
  \caption{Unknown separator.}
\end{figure}
`,
};

for (const [name, source] of Object.entries(fallbacks)) {
  test(`subfloat fallback keeps exact source without throwing: ${name}`, () => {
    const doc = parsedDoc(source);
    assert.notEqual(topFigure(doc)?.attrs.figureLayout, "subfloat");
    assert.ok(!proseText(doc).includes("subfloat"));
    assert.equal(serialize(doc.toJSON(), "latex"), source);
  });
}
