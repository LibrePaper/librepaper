import assert from "node:assert/strict";
import test from "node:test";
import { sourceLanguage } from "../../src/lib/source-language.js";
import { markdownProblems } from "../../src/lib/source-checks/markdown.js";

// The Quarto parser: sourceLanguage returns nested arrays whose LanguageSupport
// items carry the Language.
function findLanguage(item) {
  if (Array.isArray(item)) {
    for (const child of item) {
      const found = findLanguage(child);
      if (found) return found;
    }
    return null;
  }
  return item?.language ?? null;
}
const language = findLanguage(sourceLanguage("a.qmd"));
assert.ok(language, "the Quarto language is found");

/** Range of the first `needle` at or after `from`. */
function at(text, needle, from = 0) {
  const start = text.indexOf(needle, from);
  assert.notEqual(start, -1, `missing ${needle}`);
  return [start, start + needle.length];
}

/** The problems the checks report for `text`. */
function problemsOf(text) {
  return markdownProblems(language.parser.parse(text), text);
}

test("a clean file has no problems", () => {
  const text = [
    "---",
    "title: Test",
    "echo: false",
    "---",
    "",
    "# Heading",
    "",
    "::: {.note}",
    "Some text.",
    ":::",
    "",
    "```{python}",
    "#| echo: false",
    "#| label: fig-x",
    "x = 1",
    "```",
    "",
  ].join("\n");
  assert.deepEqual(problemsOf(text), []);
});

test("empty input has no problems", () => {
  assert.deepEqual(problemsOf(""), []);
});

// --- Unclosed fences --------------------------------------------------------

test("a fence that runs to the end of the file is reported at its opening fence", () => {
  const text = "Intro\n\n```python\nx = 1\n";
  const [start] = at(text, "```python");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-fence", from: start, to: start + 3 }]);
});

test("a block whose close is paired with the next block is reported at the first fence", () => {
  const text = "```r\nx <- 1\n\n```{python}\ny = 2\n```\n";
  const [start] = at(text, "```r");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-fence", from: start, to: start + 3 }]);
});

test("a correctly closed block followed by another block gives nothing", () => {
  const text = "```r\nx <- 1\n```\n\n```{python}\ny = 2\n```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("an indented closing fence with no info string closes the block", () => {
  // A fence with no info string closes the block, so it is not a new opener.
  const text = "```r\nx <- 1\n   ```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("four backticks around three keep Markdown inside the block", () => {
  const text = "````md\n```r\nx <- 1\n```\n````\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a fence line with four or more spaces of indentation is not an opener", () => {
  const text = "```r\nx <- 1\n    ```{python}\n```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("only the first unclosed fence is reported, with the cells after it", () => {
  const text = [
    "```{r}",
    "x <- 1",
    "",
    "```{python}",
    "#| echo: false",
    "y = 2",
    "```",
    "",
    "```{r}",
    "#| echo: a: b",
    "z <- 3",
    "```",
    "",
  ].join("\n");
  const [start] = at(text, "```{r}");
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-fence", from: start, to: start + 3 }]);
});

// --- Unclosed fenced divs ---------------------------------------------------

test("a div with no close is reported on its colons", () => {
  const text = "::: {.note}\nHello\n";
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-div", from: 0, to: 3 }]);
});

test("a closed div gives nothing", () => {
  const text = "::: {.note}\nHello\n:::\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a div opened with a colon run and closed with one gives nothing", () => {
  const text = ":::: {#x} ::::\nHello\n::::\n";
  assert.deepEqual(problemsOf(text), []);
});

test("nested divs: the innermost one still open is reported", () => {
  const text = "::: {.outer}\n::: {.inner}\nx\n";
  const [inner] = at(text, ":::", 1);
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-div", from: inner, to: inner + 3 }]);
});

test("nested divs: a closed inner div leaves the outer one reported", () => {
  const text = "::: {.outer}\n::: {.inner}\nx\n:::\n";
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-div", from: 0, to: 3 }]);
});

test("nested divs that both close give nothing", () => {
  const text = "::: {.outer}\n::: {.inner}\nx\n:::\n:::\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a colon fence inside a code block is content", () => {
  const text = "```\n::: {.note}\n```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a colon fence inside a code block does not close an open div", () => {
  const text = "::: {.note}\n```\n:::\n```\n";
  assert.deepEqual(problemsOf(text), [{ code: "unclosed-div", from: 0, to: 3 }]);
});

test("a colon fence inside an HTML comment is content", () => {
  const text = "<!--\n::: {.note}\n-->\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a close with nothing open is ignored", () => {
  assert.deepEqual(problemsOf(":::\n\nText\n"), []);
  assert.deepEqual(problemsOf("::: {.a}\n:::\n:::\n"), []);
});

// --- Invalid YAML -----------------------------------------------------------

/** The reported text of each problem, for checks that only know its line. */
function reportedLines(text) {
  return problemsOf(text).map((problem) => ({ code: problem.code, text: text.slice(problem.from, problem.to) }));
}

test("front matter with a tab in its indentation is reported on one line", () => {
  const text = "---\ntitle: a\n\tbad: b\n---\n\nBody\n";
  const found = problemsOf(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "invalid-yaml");
  const reported = text.slice(found[0].from, found[0].to);
  assert.equal(reported.includes("\n"), false);
  assert.equal(reported.trim(), reported, "the range has no surrounding spaces");
  assert.ok(reported.length > 0);
});

test("front matter with an unclosed quote is reported on one line of the front matter", () => {
  const text = "---\ntitle: \"unclosed\nauthor: x\n---\n\nBody\n";
  const found = problemsOf(text);
  assert.equal(found.length, 1);
  assert.equal(found[0].code, "invalid-yaml");
  assert.equal(text.slice(found[0].from, found[0].to).includes("\n"), false);
  assert.ok(found[0].from > 0);
});

test("a template placeholder on the reported line gives nothing", () => {
  const text = "---\ntitle: {{< meta title >}}\n---\n";
  assert.deepEqual(problemsOf(text), []);
});

test("a file with no front matter has no YAML problems", () => {
  assert.deepEqual(problemsOf("# Title\n\nText: with a colon: here\n"), []);
});

test("a valid #| option block gives nothing", () => {
  const text = "```{python}\n#| echo: false\n#| fig-cap: \"A figure\"\nx = 1\n```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("an invalid #| option is reported on its line, from its marker to its end", () => {
  const text = "```{r}\n#| echo: false\n#| echo: a: b\nx <- 1\n```\n";
  const [start, end] = at(text, "#| echo: a: b");
  assert.deepEqual(problemsOf(text), [{ code: "invalid-yaml", from: start, to: end }]);
});

test("an invalid option with a template placeholder gives nothing", () => {
  const text = "```{r}\n#| echo: a: {{ x }}\nx <- 1\n```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("option-looking lines in a plain code block are not checked", () => {
  const text = "```python\n#| echo: a: b\nx = 1\n```\n";
  assert.deepEqual(problemsOf(text), []);
});

test("each cell reports its own bad option", () => {
  const text = [
    "```{r}",
    "#| echo: a: b",
    "x <- 1",
    "```",
    "",
    "```{python}",
    "#| echo: c: d",
    "y = 2",
    "```",
    "",
  ].join("\n");
  const found = reportedLines(text);
  assert.deepEqual(found, [
    { code: "invalid-yaml", text: "#| echo: a: b" },
    { code: "invalid-yaml", text: "#| echo: c: d" },
  ]);
});

test("reported ranges stay within the front matter or cell they come from", () => {
  for (const text of ["---\ntitle: a\n\tb: c\n---\n", "```{r}\n#| echo: a: b\n```\n"]) {
    for (const problem of problemsOf(text)) {
      assert.ok(problem.from < problem.to);
      assert.equal(text.slice(problem.from, problem.to).includes("\n"), false);
    }
  }
});
