import assert from "node:assert/strict";

const cases = [];
export default cases;

const lorem = "#lorem(10)";
const generated = paper => paper.locator("[data-locked][data-jump]").filter({ hasText: "Lorem" });
const display = paper => paper.locator('[data-rich="block"][data-equation],.pmv2-rendered-display');

async function cut(page, atom, expected) {
  const overlay = page.locator("dialog.pmv2-source-overlay[open]");
  await atom.click();
  assert.equal(await overlay.locator("textarea").inputValue(), expected);
  await overlay.locator('[data-pmv2-object="cut"]').click();
  await overlay.waitFor({ state: "hidden" });
  await atom.waitFor({ state: "detached" });
}

cases.push({
  id: "move-typst-lorem",
  format: "typst",
  body: "Before #lorem(10) after.\n\nTarget: end.",
  expected: "Before  after.\n\nTarget: #lorem(10)end.",
  async run({ page, paper, select, key }) {
    await cut(page, generated(paper), lorem);
    await select("end.", 0, 0);
    await key("Control+v");
  },
  async check({ paper }) {
    await generated(paper).waitFor({ state: "visible" });
    assert.match(await generated(paper).evaluate(el => el.closest("p").textContent), /^Target: Lorem.*end\.$/);
  },
});

for (const [format, equation] of [
  ["typst", "$ x+7 $"],
  ["markdown", "$$\nx+7\n$$"],
  ["latex", "\\[\nx+7\n\\]"],
  ["html", '<math display="block"><mi>x</mi><mo>+</mo><mn>7</mn></math>'],
]) {
  const html = format === "html";
  const para = text => html ? "<p>" + text + "</p>" : text;
  const gap = html ? "" : "\n\n";
  const earlier = para("Earlier.");
  const later = para("Later.");
  const moved = [later, equation, para("End sentinel.")].join(gap);

  cases.push({
    id: "move-" + format + "-equation",
    format,
    body: [earlier, equation, later].join(gap),
    expected(source) {
      if (html) return source === "<!doctype html><html><body><p>Start sentinel.</p>" +
        earlier + moved + "</body></html>\n";
      const start = (format === "latex" ? "\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n" : "") +
        "Start sentinel.\n\n" + earlier;
      const end = moved + "\n" + (format === "latex" ? "\\end{document}\n" : "");
      return [2, 3, 4].some(newlines => source === start + "\n".repeat(newlines) + end);
    },
    async run({ page, paper, select, key }) {
      await cut(page, display(paper), equation);
      await select("Later.", 6, 6);
      await key("Enter");
      await paper.locator("p").filter({ hasText: /^$/ }).last().waitFor({ state: "attached" });
      await key("Control+v");
    },
    async check({ paper }) {
      const rendered = display(paper);
      await rendered.waitFor({ state: "visible" });
      await rendered.locator("math mn").filter({ hasText: /^7$/ }).first().waitFor({ state: "attached" });
    },
  });
}

const deniedBody = "Before #lorem(10) after.";
cases.push({
  id: "move-typst-clipboard-denied",
  format: "typst",
  body: deniedBody,
  expected: deniedBody,
  async run({ page, paper }) {
    // Deny writes in this page so concurrently running move cases can use the clipboard.
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "write", {
        value: async () => { throw new DOMException("Clipboard access denied", "NotAllowedError"); },
      });
    });
    await generated(paper).click();
    const overlay = page.locator("dialog.pmv2-source-overlay[open]");
    await overlay.locator('[data-pmv2-object="cut"]').click();
    await overlay.getByRole("status").filter({ hasText: /\S/ }).waitFor({ state: "visible" });
    assert.equal(await overlay.locator("textarea").inputValue(), lorem);
    await overlay.locator('[data-pmv2-object="cancel"]').click();
    await overlay.waitFor({ state: "hidden" });
  },
  async check({ paper }) {
    await generated(paper).waitFor({ state: "visible" });
  },
});
