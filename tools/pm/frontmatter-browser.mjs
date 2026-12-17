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

  const quartoSource = `---
title: Two authors
author:
  - name: "Ada Lovelace"
    affiliations:
      - id: university-a
        name: University A
    email: ada@example.org
  - name: "Norah Jones"
    affiliations:
      - id: institute-b
        name: Institute B
    email: norah@example.net
---

Body text.
`;
  await page.evaluate(source => window.mountCustomPaper("quarto", source), quartoSource);
  const authorNames = page.locator(".ProseMirror .pm-document-author-name");
  const authorEmails = page.locator(".ProseMirror .pm-document-author-email");
  const affiliations = page.locator(".ProseMirror .pm-document-author-affiliation-name");
  await authorNames.nth(1).waitFor({ state: "visible" });
  await authorEmails.nth(1).waitFor({ state: "visible" });
  await affiliations.nth(1).waitFor({ state: "visible" });
  assert.deepEqual(await authorNames.allTextContents(), ["Ada Lovelace", "Norah Jones"]);
  assert.deepEqual(await authorEmails.allTextContents(), ["ada@example.org", "norah@example.net"]);
  assert.deepEqual(await affiliations.allTextContents(), ["University A", "Institute B"]);
  const projectedText = await page.locator(".ProseMirror").innerText();
  assert(!projectedText.includes("university-a"), "Quarto affiliation ID remains hidden");
  assert(!projectedText.includes("institute-b"), "second Quarto affiliation ID remains hidden");
  assert.equal(await page.evaluate(() => window.currentText()), quartoSource, "Quarto author maps mount without changing source");

  await authorNames.nth(1).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("Norah Jones-Walker");
  const renamed = quartoSource.replace('name: "Norah Jones"', 'name: "Norah Jones-Walker"');
  assert.equal(await page.evaluate(() => window.currentText()), renamed, "typing in second author edits only that value and preserves its ID");
  assert.deepEqual(await authorNames.allTextContents(), ["Ada Lovelace", "Norah Jones-Walker"]);
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), quartoSource, "undo restores exact second author source");
  assert.deepEqual(await authorNames.allTextContents(), ["Ada Lovelace", "Norah Jones"]);

  await authorEmails.nth(1).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("norah.jones@example.net");
  const changedEmail = quartoSource.replace("email: norah@example.net", "email: norah.jones@example.net");
  assert.equal(await page.evaluate(() => window.currentText()), changedEmail, "typing in second author email changes only its YAML scalar");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), quartoSource, "undo restores exact second email source");
  assert.deepEqual(await authorEmails.allTextContents(), ["ada@example.org", "norah@example.net"]);
  const restoredText = await page.locator(".ProseMirror").innerText();
  assert(!restoredText.includes("university-a") && !restoredText.includes("institute-b"), "internal IDs stay hidden after edits and undo");
}
