import assert from "node:assert/strict";
import { test } from "node:test";
import { resolvedText } from "../../src/lib/prosemirror-v2/resolved.js";

const table = {
  refs: new Map([["fig:a", "3"], ["fig-a", "Figure 3"], ["eq:1", "1"], ["sec-b", "2.1"]]),
  cites: new Map([["smith2020", "Smith 2020"], ["jones", "Jones 2019"], ["doe", "1"]]),
};

test("LaTeX references resolve when every label is present", () => {
  assert.equal(resolvedText(String.raw`\ref{fig:a}`, "latex", table), "3");
});

test("LaTeX autoref and cref words come only from the whole-command table entry", () => {
  assert.equal(resolvedText(String.raw`\autoref{fig:a}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\Cref{fig:a}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\cref{fig:a,sec-b}`, "latex", table), null);
  const withCommands = {
    ...table,
    commands: new Map([
      [String.raw`\autoref{fig:a}`, "Figure 3"],
      [String.raw`\cref{fig:a,sec-b}`, "figs. 3 and 2.1"],
      [String.raw`\citet{smith2020}`, "Smith (2020)"],
    ]),
  };
  assert.equal(resolvedText(String.raw`\autoref{fig:a}`, "latex", withCommands), "Figure 3");
  assert.equal(resolvedText(String.raw`\cref{fig:a,sec-b}`, "latex", withCommands), "figs. 3 and 2.1");
  assert.equal(resolvedText(String.raw`\citet{smith2020}`, "latex", withCommands), "Smith (2020)");
  assert.equal(resolvedText(String.raw`\Cref{fig:a}`, "latex", withCommands), null);
  assert.equal(resolvedText(String.raw`\citet{jones}`, "latex", withCommands), null);
});

test("LaTeX eqref wraps the resolved number in parentheses", () => {
  assert.equal(resolvedText(String.raw`\eqref{eq:1}`, "latex", table), "(1)");
});

test("LaTeX pageref is never resolved", () => {
  assert.equal(resolvedText(String.raw`\pageref{fig:a}`, "latex", table), null);
});

test("one missing key makes the whole object unresolved", () => {
  assert.equal(resolvedText(String.raw`\cref{fig:a,missing}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\cite{smith2020,missing}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\ref{}`, "latex", table), null);
});

test("LaTeX citations without a whole-command entry stay native: no brackets are invented", () => {
  assert.equal(resolvedText(String.raw`\cite{smith2020}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\citep[see][p. 3]{smith2020}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\textcite[p. 3]{jones}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\citet{smith2020,jones}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\parencite{smith2020, jones}`, "latex", table), null);
  assert.equal(resolvedText(String.raw`\autocite{smith2020}`, "latex", table), null);
});

test("LaTeX citations use the preview's displayed text from their commands entry", () => {
  const cited = {
    ...table,
    commands: new Map([
      [String.raw`\citep{smith2020}`, "(Smith 2020)"],
      [String.raw`\citep[see][p.~3]{smith2020,jones}`, "(see Smith 2020, p. 3; Jones 2019)"],
    ]),
  };
  assert.equal(resolvedText(String.raw`\citep{smith2020}`, "latex", cited), "(Smith 2020)");
  assert.equal(resolvedText(String.raw`\citep[see][p.~3]{smith2020,jones}`, "latex", cited), "(see Smith 2020, p. 3; Jones 2019)");
  assert.equal(resolvedText(String.raw`\citep{smith2020,missing}`, "latex", cited), null);
});

test("Markdown and Quarto bare citations stay bare", () => {
  for (const format of ["markdown", "quarto"]) {
    assert.equal(resolvedText("@smith2020", format, table), "Smith 2020");
    assert.equal(resolvedText("-@smith2020", format, table), null);
    assert.equal(resolvedText("@missing", format, table), null);
  }
});

test("Markdown bracketed citations join keys inside parentheses", () => {
  assert.equal(resolvedText("[@smith2020; @jones]", "markdown", table), "(Smith 2020; Jones 2019)");
  assert.equal(resolvedText("[-@smith2020; @jones]", "markdown", table), null);
  assert.equal(resolvedText("[@smith2020; @missing]", "markdown", table), null);
  assert.equal(resolvedText("[see @smith2020, p. 3]", "markdown", table), null);
});

test("Quarto crossrefs resolve through refs, other keys through cites", () => {
  assert.equal(resolvedText("@fig-a", "quarto", table), "Figure 3");
  assert.equal(resolvedText("@sec-b", "quarto", table), "2.1");
  assert.equal(resolvedText("[@fig-a; @smith2020]", "quarto", table), "(Figure 3; Smith 2020)");
  assert.equal(resolvedText("@fig-missing", "quarto", table), null);
});

test("Typst labels resolve through refs first, then cites", () => {
  assert.equal(resolvedText("@fig-a", "typst", table), "Figure 3");
  assert.equal(resolvedText("@smith2020", "typst", table), "Smith 2020");
  assert.equal(resolvedText("@missing", "typst", table), null);
  assert.equal(resolvedText("@fig-a[see]", "typst", table), null);
});

test("Org cite objects join keys inside parentheses", () => {
  assert.equal(resolvedText("[cite:@smith2020]", "org", table), "(Smith 2020)");
  assert.equal(resolvedText("[cite/t:@smith2020;@jones]", "org", table), "(Smith 2020; Jones 2019)");
  assert.equal(resolvedText("[cite:@smith2020;@missing]", "org", table), null);
  assert.equal(resolvedText("[cite:see @smith2020]", "org", table), null);
});

test("unknown formats, empty tables and non-object sources stay unresolved", () => {
  assert.equal(resolvedText("@smith2020", "markdown", null), null);
  assert.equal(resolvedText("@smith2020", "html", table), null);
  assert.equal(resolvedText(undefined, "latex", table), null);
});

test("a Typst reference ending a sentence resolves without its full stop", () => {
  assert.equal(resolvedText("@eq.", "typst", { refs: new Map([["eq", "Equation 1"]]), cites: new Map() }), "Equation 1");
});
