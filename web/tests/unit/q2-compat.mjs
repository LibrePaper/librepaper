import assert from "node:assert/strict";
import test from "node:test";
import { retryLegacyKnitr } from "../../src/lib/compiler-visual/q2-compat.js";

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
