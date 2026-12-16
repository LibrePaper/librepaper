import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const template = path => readFileSync(new URL(path, import.meta.url), "utf8");

export async function runCases(page) {
  const cases = [
    ["latex", "../../web/src/templates/article/latex/main.tex"],
    ["typst", "../../web/src/templates/article/typst/main.typ"],
  ];
  for (const [format, path] of cases) {
    const source = template(path).replaceAll("{{author}}", "A. Visitor").replaceAll("{{title}}", "Test Article");
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    const title = page.locator(".ProseMirror .pm-document-title");
    const author = page.locator(".ProseMirror .pm-document-author");
    await title.waitFor({ state: "visible" });
    await author.waitFor({ state: "visible" });
    assert.equal(await title.textContent(), "Test Article", `${format}: title block`);
    assert.equal(await author.textContent(), "A. Visitor", `${format}: author block`);
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: frontmatter template mounts losslessly`);

    await page.evaluate(() => window.caretAt("A. Visitor", "A. Visitor".length));
    await page.keyboard.type(" Jr");
    assert.equal(await page.evaluate(() => window.currentText()), source.replace("A. Visitor", "A. Visitor Jr"), `${format}: author edit changes only its native source`);
    assert.equal(await author.textContent(), "A. Visitor Jr");
    if (format === "typst") {
      // Replacing a whole metadata field must remain a native source edit,
      // without opening recovery or leaving Visual mode.
      const replacements = [
        ["A. Visitor", "Replacement"],
        ["Test Article", "Replacement"],
        ["Department of Statistics, University of Example", "Replacement"],
        ["causal inference", "Replacement"],
      ];
      for (const [original, replacement] of replacements) {
        await page.evaluate(source => window.mountCustomPaper("typst", source), source);
        await title.waitFor({ state: "visible" });
        await page.evaluate(value => window.caretAt(value, 0), original);
        await page.keyboard.press("Home");
        await page.keyboard.press("Shift+End");
        await page.keyboard.press("Backspace");
        await page.keyboard.type(replacement);
        const expected = source.replace(original, replacement);
        assert.equal(await page.evaluate(() => window.currentText()), expected, `typst: replacing ${original} preserves exact native source`);
        assert.equal(await page.locator(".pm-app-recovery").count(), 0, `typst: replacing ${original} does not open recovery`);
      }
      const math = page.locator(".ProseMirror math");
      await math.first().waitFor({ state: "attached" });
      const mathText = await page.locator(".ProseMirror math").allTextContents();
      assert(mathText.join(" ").normalize("NFKC").includes("β"), "Typst math is native MathML with beta");
      assert(mathText.join(" ").normalize("NFKC").includes("ε"), "Typst math is native MathML with epsilon");
      assert.equal(await page.locator(".ProseMirror .katex").count(), 0, "Typst math does not use KaTeX");
    }
  }
}
