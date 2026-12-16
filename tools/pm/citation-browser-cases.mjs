import assert from "node:assert/strict";

export async function checkCitationInsertion(page) {
  const documents = {
    latex: String.raw`\documentclass{article}
\begin{document}
\bibliography{refs}

Body.
\end{document}`,
    typst: '#bibliography("refs.bib")\n\nBody.',
    markdown: "---\nbibliography: refs.bib\n---\n\nBody.",
    quarto: "---\nbibliography: refs.bib\n---\n\nBody.",
  };
  const expected = {
    latex: String.raw`\cite{smith2020}`,
    typst: "#cite(<smith2020>)",
    markdown: "[@smith2020]",
    quarto: "[@smith2020]",
  };
  const bib = `@article{smith2020,\n  author = {Jane Smith},\n  title = {Relevant study},\n  year = {2020},\n  journal = {Journal}\n}`;
  for (const [format, source] of Object.entries(documents)) {
    await page.evaluate(({ format, source, bib }) => window.mountCustomPaper(format, source, "default", { citationFixture: bib }), { format, source, bib });
    await page.locator(".pm-paper .ProseMirror").waitFor();
    assert.equal(await page.evaluate(() => window.caretAt("Body.", 2)), true, `${format} caret maps into editable prose`);
    const action = page.locator("[data-pm-insert-citation]");
    await action.waitFor();
    await action.click();
    const search = page.locator("[data-pm-citation-search]");
    await search.waitFor({ state: "visible" });
    await search.fill("Relevant");
    const entry = page.locator('[data-pm-citation-entry="smith2020"]');
    await entry.waitFor({ state: "visible" });
    await entry.click();
    await page.waitForFunction(({ syntax }) => window.currentText().includes(syntax), { syntax: expected[format] });
    assert.equal(await page.evaluate(() => window.currentText()), source.replace("Body.", `Bo${expected[format]}dy.`), `${format} citation is inserted in native syntax at the mapped caret`);
    if (format === "typst") {
      const parsed = await page.evaluate(() => {
        let citation = null;
        document.querySelector(".pm-paper").pmEditor.state.doc.descendants(node => {
          if (!citation && node.type.name === "citation") citation = { value: node.attrs.value, raw: node.attrs.raw };
        });
        return citation;
      });
      assert.deepEqual(parsed, { value: "smith2020", raw: "#cite(<smith2020>)" }, "Typst keeps source spelling while presenting a normalized citation key");
    }
    assert.equal(await page.locator("[data-pm-citation-search]").isVisible().catch(() => false), false, `${format} picker closes after insertion`);
  }
}
