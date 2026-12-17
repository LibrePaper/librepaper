import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";

// Assertions compare strings, numbers and booleans only, never ProseMirror objects.
const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const format = "latex";
const docOf = source => schema.nodeFromJSON(parse(source, format));
/** Every node with its position and its text or native value. */
const layout = doc => {
  const lines = [];
  doc.descendants((node, pos) => { lines.push(`${pos} ${node.type.name} ${node.isText ? node.text : node.attrs.value ?? ""}`); });
  return lines.join("\n");
};
const unchanged = source => assert.equal(serialize(parse(source, format), format), source);
const endings = [["LF", value => value], ["CRLF", value => value.replaceAll("\n", "\r\n")]];

/** A view that goes on from edit to edit, with the map of a fresh parse of its source, as the host has. */
class View {
  constructor(source) {
    this.source = source;
    this.state = EditorState.create({ schema, doc: docOf(source) });
  }
  dispatch(tr) {
    const { source, state: before } = this, after = before.apply(tr);
    const plan = planTransaction({ before, after, source, format, map: createPositionMap(docOf(source), source, format), transactions: [tr] });
    assert.equal(plan.reason, undefined, `the planner declined an edit of ${JSON.stringify(source)}`);
    this.source = plan.source;
    this.state = after;
  }
  find(text) {
    let from = null;
    this.state.doc.descendants((node, pos) => { if (from == null && node.isText && node.text.includes(text)) from = pos + node.text.indexOf(text); });
    assert.notEqual(from, null, `${text} is editable text`);
    return from;
  }
  replace(text, next) {
    const from = this.find(text), { tr } = this.state;
    this.dispatch(next ? tr.insertText(next, from, from + text.length) : tr.delete(from, from + text.length));
  }
  check(expected) {
    assert.equal(this.source, expected);
    assert.equal(layout(this.state.doc), layout(docOf(expected)), "the view has the positions of a fresh parse");
  }
}

const head = "\\documentclass{article}\n\\begin{document}\n\n";
const tail = "\\end{document}\nNotes typed after the end are ignored by LaTeX.\n";
// The sentinels stand before the case, because nothing after it is in the document.
const ended = `${head}Before stays.\n\nAfter stays.\n\nFinal sentence of the paper.\n${tail}`;

for (const [name, native] of endings) {
  test(`text after the end of the document stays out of the view, ${name}`, () => {
    const source = native(ended), doc = docOf(source);
    unchanged(source);
    assert.equal(doc.childCount, 3);
    assert.equal(doc.textContent, "Before stays.After stays.Final sentence of the paper.");
    assert.equal(doc.attrs.suffix, native(tail));

    const view = new View(source);
    view.replace("Final sentence", "Last words");
    view.check(native(ended.replace("Final sentence", "Last words")));
    view.replace("paper", "book");
    view.check(native(ended.replace("Final sentence of the paper", "Last words of the book")));
    view.replace("After", "Then");
    view.check(native(ended.replace("Final sentence of the paper", "Last words of the book").replace("After", "Then")));
  });

  test(`a new last paragraph goes before the end of the document, ${name}`, () => {
    const view = new View(native(ended)), { tr, doc } = view.state;
    const paragraph = schema.nodes.paragraph.create({ format }, schema.text("One more."));
    view.dispatch(tr.insert(doc.content.size, paragraph).setMeta("pendingParagraph", {}));
    view.check(native(ended.replace("paper.\n", "paper.\n\nOne more.\n")));
  });

  test(`clearing the last paragraph keeps the end of the document, ${name}`, () => {
    const view = new View(native(ended));
    view.replace("Final sentence of the paper.", "");
    assert.equal(view.source, native(ended.replace("Final sentence of the paper.", "")));
    assert.equal(docOf(view.source).textContent, "Before stays.After stays.");
    assert.equal(docOf(view.source).attrs.suffix, native(tail));
  });
}

test("text that follows an earlier end of the document is not in the document", () => {
  const source = `${head}Before stays.\n\nFinal sentence of the paper.\n${tail}\nAfter stays.\n\n\\end{document}\n`;
  unchanged(source);
  assert.equal(docOf(source).textContent, "Before stays.Final sentence of the paper.");
  assert.equal(docOf(source).attrs.suffix, `${tail}\nAfter stays.\n\n\\end{document}\n`);
});

test("a comment after the end of the document survives an edit", () => {
  const source = `${ended}% a comment\nMore notes.\n`, view = new View(source);
  assert.equal(view.state.doc.textContent.includes("notes"), false);
  view.replace("Final", "Last");
  view.check(source.replace("Final", "Last"));
});

test("an end of the document that LaTeX does not run is not the end", () => {
  for (const before of [
    "Text.\n% \\end{document}\n",
    "\\begin{verbatim}\n\\end{document}\n\\end{verbatim}\n\n",
    "Write \\verb|\\end{document}| last.\n\n",
    "Write \\verb|\\begin{verbatim}| and \\verb|\\end{document}| too.\n\n",
    "Write \\\\end{document} here.\n\n",
    "\\begin{mycode}\n\\begin{document}\nHello.\n\\end{document}\n\\end{mycode}\n\n",
  ]) {
    const source = `${head}${before}More text.\n\n${tail}`, doc = docOf(source);
    unchanged(source);
    assert.equal(doc.attrs.suffix, tail, before);
    assert.equal(doc.textContent.includes("More text."), true, before);
    assert.equal(doc.textContent.includes("Notes typed"), false, before);
  }
});

for (const [name, native] of endings) {
  for (const [open, close] of [
    ["\\begin{verbatim}", "\\end{verbatim}"],
    ["\\begin{Verbatim*}", "\\end{Verbatim*}"],
    ["\\begin{lstlisting}[language=TeX]", "\\end{lstlisting}"],
    ["\\begin{minted}{tex}", "\\end{minted}"],
  ]) {
    test(`text after a listing that shows an end of the document is editable, ${open}, ${name}`, () => {
      const code = `${open}\n50% of \\begin{document}\n\n\\end{itemize}\n\\end{document}\n${close}`;
      const page = `${head}${code}\n\nMore text.\n\nLast text.\n\n${tail}`, source = native(page), doc = docOf(source);
      unchanged(source);
      assert.equal(doc.childCount, 3);
      assert.equal(doc.child(0).type.name, "raw_block");
      assert.equal(doc.child(0).attrs.value.trim(), native(code));
      assert.equal(doc.textContent, "More text.Last text.");
      assert.equal(doc.attrs.suffix, native(tail));

      const view = new View(source);
      view.replace("More", "Other");
      view.check(native(page.replace("More", "Other")));
      view.replace("Last", "Final");
      view.check(native(page.replace("More", "Other").replace("Last", "Final")));
    });
  }
}

test("a whole example document in the preamble does not end this one", () => {
  const source = `\\begin{filecontents}{a.tex}\n\\begin{document}\nA.\n\\end{document}\n\\end{filecontents}\n${head}Main text.\n\n\\end{document}\n`;
  unchanged(source);
  assert.equal(docOf(source).attrs.suffix, "\\end{document}\n");
});

test("other ends of a document", () => {
  for (const end of ["\\end{document}", "\\end{document}\n", "\\end{document}\n\n  \n", "\\end {document}\nNotes.\n", "\\end{document} trailing text"]) {
    const source = `${head}Final text.\n${end}`;
    unchanged(source);
    assert.equal(docOf(source).textContent, "Final text.", end);
    assert.equal(docOf(source).attrs.suffix, end);
  }
  // A fragment has no body to end, so only its last line is read as the end.
  const fragment = `Final text.\n${tail}`;
  unchanged(fragment);
  assert.equal(docOf(fragment).textContent.includes("Notes typed after the end"), true);
});

const declared = "\\documentclass{article}\n\\usepackage{tcolorbox}\n\\usetcbslibrary{theorems} \\newtcbtheorem[number within=section]{theorem}{Theorem}{}{thm}\n";
const page = (theorem, preamble = declared) => `${preamble}\\begin{document}\n\nBefore stays.\n\n${theorem}\n\nAfter stays.\n\n\\end{document}\n`;
const theorem = "\\begin{theorem}{Lower bound}{lower}\n  Every chain has a minimal element.\n\\end{theorem}";

for (const [name, native] of endings) {
  test(`a tcolorbox theorem has an editable title and a hidden id, ${name}`, () => {
    const source = native(page(theorem)), doc = docOf(source), box = doc.child(1);
    unchanged(source);
    assert.equal(doc.childCount, 3);
    assert.equal(box.type.name, "container");
    assert.equal(box.attrs.environment, "theorem");
    assert.equal(box.childCount, 2);
    assert.equal(box.child(0).textContent, "Lower bound");
    assert.equal(box.child(1).textContent, "Every chain has a minimal element.");

    const view = new View(source);
    view.replace("Lower bound", "Upper limit");
    view.check(native(page(theorem.replace("Lower bound", "Upper limit"))));
    view.replace("minimal", "maximal");
    view.check(native(page(theorem.replace("Lower bound", "Upper limit").replace("minimal", "maximal"))));
    view.replace("limit", "lower");
    view.check(native(page(theorem.replace("Lower bound", "Upper lower").replace("minimal", "maximal"))));
    view.replace("After", "Then");
    view.check(native(page(theorem.replace("Lower bound", "Upper lower").replace("minimal", "maximal")).replace("After", "Then")));
  });
}

test("the serializer writes a changed title and body into the wrapper", () => {
  const source = page(theorem), json = parse(source, format), [title, body] = json.content[1].content;
  title.content[0].text = "New title";
  assert.equal(serialize(json, format), source.replace("Lower bound", "New title"));
  body.content[0].text = "New body.";
  assert.equal(serialize(json, format), source.replace("Lower bound", "New title").replace("Every chain has a minimal element.", "New body."));
});

test("options, empty arguments and a title with markup", () => {
  const options = theorem.replace("{Lower", "[colback={red!5}, label={[a]}]{Lower");
  const other = new View(page(options));
  assert.equal(other.state.doc.child(1).textContent, "Lower boundEvery chain has a minimal element.");
  other.replace("Lower", "Upper");
  other.check(page(options.replace("Lower", "Upper")));

  const unnamed = new View(page(theorem.replace("{lower}", "{}")));
  unnamed.replace("Lower", "Upper");
  unnamed.check(page(theorem.replace("{lower}", "{}").replace("Lower", "Upper")));

  const untitled = new View(page(theorem.replace("Lower bound", "")));
  let heading = null;
  untitled.state.doc.descendants((node, pos) => { if (node.type.name === "heading") heading = pos; });
  assert.notEqual(heading, null);
  untitled.dispatch(untitled.state.tr.insertText("Bound", heading + 1));
  untitled.check(page(theorem.replace("Lower bound", "Bound")));

  const styled = new View(page(theorem.replace("Lower", "\\emph{Lower}")));
  styled.replace("Lower", "Upper");
  styled.check(page(theorem.replace("Lower", "\\emph{Upper}")));
});

test("a brace typed into the title does not end it", () => {
  const view = new View(page(theorem));
  view.replace("Lower", "a}{b");
  assert.equal(view.source, page(theorem.replace("Lower", "a\\}\\{b")));
  const box = docOf(view.source).child(1);
  assert.equal(box.type.name, "container");
  assert.equal(box.childCount, 2);
  assert.equal(box.textContent.includes("lower"), false);
});

test("a body of several blocks, and a declared name of one's own", () => {
  const long = "\\begin{result}{Main}{main}\nFirst paragraph.\n\nSecond paragraph.\n\\begin{itemize}\n\\item An item.\n\\end{itemize}\n\\end{result}";
  const view = new View(page(long, declared.replace("{theorem}", "{result}")));
  unchanged(view.source);
  assert.equal(view.state.doc.child(1).attrs.environment, "result");
  assert.equal(view.state.doc.child(1).childCount, 4);
  for (const [text, next] of [["Second", "Third"], ["An item", "One item"], ["Main", "Central"]]) {
    const expected = view.source.replace(text, next);
    view.replace(text, next);
    view.check(expected);
  }
});

test("what is not a title and an id stays one protected block", () => {
  for (const source of [
    "\\begin{theorem}{Lower bound}\n  Every chain.\n\\end{theorem}",
    "\\begin{theorem}{Lower bound}{lower}\n  Upper.\n  \\tcblower\n  Lower.\n\\end{theorem}",
  ]) {
    const box = docOf(page(source)).child(1);
    unchanged(page(source));
    assert.equal(box.type.name, "raw_block", source);
    assert.equal(box.attrs.value.trim(), source);
  }
});

test("a theorem that tcolorbox did not declare reads its groups as text", () => {
  const plain = "\\documentclass{article}\n", ams = `${plain}\\newtheorem{theorem}{Theorem}\n`;
  for (const preamble of [plain, ams, `${plain}% \\newtcbtheorem{theorem}{Theorem}{}{thm}\n`]) {
    const source = page(theorem, preamble), box = docOf(source).child(1);
    unchanged(source);
    assert.equal(box.type.name, "container");
    assert.equal(box.childCount, 1);
    assert.equal(box.textContent.startsWith("{Lower bound}{lower}"), true);
  }
  for (const title of ["", "[Euler]"]) {
    const source = page(`\\begin{theorem}${title}\nEvery chain.\n\\end{theorem}`), box = docOf(source).child(1);
    unchanged(source);
    assert.equal(box.type.name, "container");
    assert.equal(box.textContent, title ? "EulerEvery chain." : "Every chain.");
  }
});
