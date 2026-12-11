import assert from "node:assert/strict";
import test from "node:test";
import { knitrDraft, knitrDraftTree } from "../../src/lib/knitr-draft.js";
import { executionEngineOf, formatOf, sourceFormatOf } from "../../src/lib/formats.js";
import { withoutPositions } from "../../src/lib/renderers.js";

const PLACEHOLDER = "\\fbox{\\texttt{??}}";

test("the draft keeps the line count of the source", () => {
  const source = "\\documentclass{article}\n<<a>>=\nx <- 1\n@\nThe \\Sexpr{x} value\n<<b, echo=FALSE>>=\ny\n@\n";
  assert.equal(knitrDraft(source).split("\n").length, source.split("\n").length);
});

test("a shown chunk is typeset verbatim", () => {
  assert.equal(
    knitrDraft("<<fit, echo=TRUE>>=\nfit <- lm(y ~ x)\n@\n"),
    "\\begin{verbatim}\nfit <- lm(y ~ x)\n\\end{verbatim}\n",
  );
});

test("an echo=FALSE chunk is dropped to comment lines", () => {
  assert.equal(
    knitrDraft("<<a, echo = FALSE>>=\nx <- 1\ny <- 2\n@\nafter\n"),
    "%\n%\n%\n%\nafter\n",
  );
});

test("include=F, with no spaces, is hidden too", () => {
  assert.equal(knitrDraft("<<include=F>>=\nx\n@\n"), "%\n%\n%\n");
});

test("an unterminated chunk runs to the end of the file and is hidden", () => {
  const draft = knitrDraft("text\n<<>>=\nx <- 1\n");
  assert.equal(draft, "text\n%\n%\n%");
  assert.equal(draft.split("\n").length, 4);
  assert.doesNotMatch(draft, /verbatim/);
});

test("a chunk holding \\end{verbatim} is hidden rather than ending the verbatim early", () => {
  const draft = knitrDraft("<<>>=\ncat(\"\\\\end{verbatim}\")\n@\n");
  assert.doesNotMatch(draft, /begin\{verbatim\}/);
  assert.equal(draft.split("\n").length, 4);
});

test("an inline \\Sexpr becomes the placeholder", () => {
  assert.equal(knitrDraft("There are \\Sexpr{nrow(df)} rows.\n"), `There are ${PLACEHOLDER} rows.\n`);
});

test("a nested \\Sexpr is matched by its braces", () => {
  assert.equal(knitrDraft("\\Sexpr{f({x})} and more\n"), `${PLACEHOLDER} and more\n`);
});

test("a \\Sexpr with unbalanced braces leaves the rest of the line as it is", () => {
  assert.equal(knitrDraft("a \\Sexpr{f{x} b\n"), "a \\Sexpr{f{x} b\n");
});

test("a \\Sexpr inside a LaTeX comment is left alone", () => {
  assert.equal(knitrDraft("% see \\Sexpr{x}\n"), "% see \\Sexpr{x}\n");
  assert.equal(knitrDraft("Value \\Sexpr{x} % was \\Sexpr{y}\n"), `Value ${PLACEHOLDER} % was \\Sexpr{y}\n`);
});

test("a \\Sexpr inside a shown chunk is left alone", () => {
  assert.equal(
    knitrDraft("<<>>=\nprint(\\Sexpr{x})\n@\n"),
    "\\begin{verbatim}\nprint(\\Sexpr{x})\n\\end{verbatim}\n",
  );
});

test("a \\SweaveOpts line becomes a comment", () => {
  assert.equal(knitrDraft("\\SweaveOpts{echo=FALSE}\n"), "%\n");
});

test("the tree is returned unchanged when its main file is not knitr", () => {
  const tree = { main: "paper.tex", texts: { "paper.tex": "\\Sexpr{x}\n", "chap.Rnw": "<<>>=\nx\n@\n" } };
  assert.strictEqual(knitrDraftTree(tree), tree);
});

test("a knitr main file is drafted and keeps its name", () => {
  const tree = {
    main: "paper.Rnw",
    assets: {},
    texts: {
      "paper.Rnw": "<<>>=\nnrow(df)\n@\nRows: \\Sexpr{nrow(df)}\n",
      "chap.Rnw": "<<a, echo=FALSE>>=\nz\n@\n",
      "notes.md": "# notes\n",
    },
  };
  const drafted = knitrDraftTree(tree);
  assert.notStrictEqual(drafted, tree);
  assert.deepEqual(Object.keys(drafted.texts), ["paper.Rnw", "chap.Rnw", "notes.md"]);
  assert.equal(drafted.main, "paper.Rnw");
  assert.equal(drafted.texts["paper.Rnw"], knitrDraft(tree.texts["paper.Rnw"]));
  assert.equal(drafted.texts["chap.Rnw"], "%\n%\n%\n");
  assert.equal(drafted.texts["notes.md"], "# notes\n");
  assert.equal(tree.texts["paper.Rnw"], "<<>>=\nnrow(df)\n@\nRows: \\Sexpr{nrow(df)}\n", "the input is not mutated");
});

test("executionEngineOf names the engine that runs a document's code", () => {
  assert.equal(executionEngineOf("paper.Rnw"), "knitr");
  assert.equal(executionEngineOf("PAPER.RNW"), "knitr");
  assert.equal(executionEngineOf("doc.qmd"), "quarto");
  assert.equal(executionEngineOf("main.tex"), "");
  assert.equal(executionEngineOf(""), "");
});

test("a knitr document is LaTeX in every format question", () => {
  assert.equal(formatOf("paper.Rnw"), "latex");
  assert.equal(sourceFormatOf("paper.Rnw"), "latex");
});

test("a knitr run's diagnostics keep their text and lose their positions", () => {
  const diagnostics = [
    {
      severity: "error",
      message: "Undefined control sequence",
      hints: ["the hint"],
      file: "paper.Rnw",
      line: 12,
      column: 3,
      end_line: 12,
      end_column: 9,
    },
    {
      severity: "warning",
      message: "Reference `fig:one' undefined",
      hints: [],
      file: "",
      line: 0,
      column: 0,
      end_line: 0,
      end_column: 0,
    },
  ];
  assert.deepEqual(withoutPositions(diagnostics), [
    { severity: "error", message: "Undefined control sequence", hints: ["the hint"] },
    { severity: "warning", message: "Reference `fig:one' undefined", hints: [] },
  ]);
  assert.equal(diagnostics[0].line, 12, "the input is not mutated");
});
