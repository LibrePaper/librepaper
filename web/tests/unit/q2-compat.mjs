import assert from "node:assert/strict";
import test from "node:test";
import { retryAttributeOrder, retryLegacyKnitr } from "../../src/lib/compiler-visual/q2-compat.js";

const error = new Error("Q-2-62");
const bytes = text => new TextEncoder().encode(text).length;

test("Q2 retries parsed R cells in a disposable tree without shifting source offsets", async () => {
  const main = "test.qmd";
  const chapter = "chapter.qmd";
  const before = "é 🌊\r\n\r\n";
  const tail = "#| echo: false\r\nplot(1)\r\n```\r\n\r\nAfter";
  const header = "```{r fig.height=15, fig.width=12.5}";
  const original = before + header + "\r\n" + tail;
  const tree = { main, texts: { [main]: "{{< include chapter.qmd >}}", [chapter]: original } };
  const result = await retryLegacyKnitr(tree, async draft => {
    const patched = draft.texts[chapter];
    assert.equal(patched, before + "```{r}".padEnd(header.length) + "\r\n" + tail);
    assert.equal(patched.length, original.length);
    assert.equal(bytes(patched), bytes(original));
    assert.equal(draft.texts[main], tree.texts[main]);
    const codeOffset = original.indexOf("#| echo");
    assert.deepEqual(new TextEncoder().encode(patched.slice(codeOffset)), new TextEncoder().encode(tail));
    const offset = bytes(original.slice(0, original.indexOf("After")));
    return {
      html: "<p>After</p>",
      paths: ["/chapter.qmd"],
      records: Uint32Array.of(3, 8, 0, offset, offset + 5),
    };
  }, error);
  const offset = bytes(original.slice(0, original.indexOf("After")));
  assert.deepEqual(result.records, Uint32Array.of(3, 8, 0, offset, offset + 5));
  assert.equal(tree.texts[chapter], original);
});

test("Q2 leaves opaque examples, unsupported options and non-numeric dimensions to fallback", async () => {
  const source = [
    "````markdown", "```{r fig.height=15}", "plot(1)", "```", "````", "",
    "```{r fig.width=7, echo=FALSE}", "plot(1)", "```", "",
    "```{r fig.height=getOption('height')}", "plot(1)", "```",
  ].join("\n");
  const tree = { main: "test.qmd", texts: { "test.qmd": source } };
  await assert.rejects(retryLegacyKnitr(tree, () => assert.fail("unexpected retry"), error), value => value === error);
});

const attributeError = (code, path, line, column) =>
  new Error(`Error: Pass 1 failed for /${path}: Error: [${code}] Attribute order
   ╭─[ /${path}:${line}:${column} ]
   │`);

test("Q2 retries only the reported attribute lines with canonical token order", async () => {
  const main = "paper.qmd";
  const chapter = "chapter.md";
  const div = '::: {.foo key="val with spaces" .bar}';
  const image = "![fig](plot.png){width=80% #fig-name}";
  const span = "[word]{.mark #anchor}";
  const source = ["Unicode 🌊", div, "Body", ":::", "", image, "", span, "", image, ""].join("\r\n");
  const tree = { main, texts: { [main]: "{{< include chapter.md >}}", [chapter]: source } };
  const error = new Error([
    attributeError("Q-2-3", chapter, 2, 33).message,
    attributeError("Q-2-56", chapter, 6, 27).message,
    attributeError("Q-2-55", chapter, 8, 15).message,
  ].join("\n"));
  await retryAttributeOrder(tree, async draft => {
    const patched = draft.texts[chapter];
    assert.equal(patched, [
      "Unicode 🌊", '::: {.foo .bar key="val with spaces"}', "Body", ":::", "",
      "![fig](plot.png){#fig-name width=80%}", "", "[word]{#anchor .mark}", "", image, "",
    ].join("\r\n"));
    assert.equal(bytes(patched), bytes(source));
    assert.equal(draft.texts[main], tree.texts[main]);
  }, error);
  assert.equal(tree.texts[chapter], source);
});

test("Q2 leaves code, prose, ambiguous attributes and unlocated errors to fallback", async () => {
  const path = "paper.qmd";
  const source = [
    "```markdown", "::: {.mark width=80% .other}", "```", "",
    "Prose {.mark width=80% .other}", "::: {.mark width=80% width=90% .other}",
    "::: {.mark width=80% .other}",
  ].join("\n");
  const tree = { main: path, texts: { [path]: source } };
  for (const error of [
    attributeError("Q-2-3", path, 2, 20),
    attributeError("Q-2-3", path, 5, 24),
    attributeError("Q-2-3", path, 6, 32),
    attributeError("Q-2-3", path, 7, 2),
    attributeError("Q-2-55", path, 7, 24),
    attributeError("Q-2-3", "missing.qmd", 7, 24),
    new Error("[Q-2-3] Attribute order"),
  ]) {
    await assert.rejects(retryAttributeOrder(tree, () => assert.fail("unexpected retry"), error), value => value === error);
  }
});
