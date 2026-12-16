import assert from "node:assert/strict";

/** Run Vim-specific ProseMirror browser regressions on an existing page. */
export async function checkVimObjects(page) {
  const source = String.raw`\documentclass{article}
\begin{document}
Alpha paragraph.

\[
a=b
\]

\[
c=d
\]

Beta paragraph.
\end{document}`;
  await page.evaluate(src => window.mountCustomPaper("latex", src, "vim"), source);
  await page.locator(".ProseMirror").waitFor();
  const selection = () => page.evaluate(() => {
    const pm = document.querySelector(".pm-paper").pmEditor;
    const { selection, doc } = pm.state;
    return {
      from: selection.from,
      to: selection.to,
      node: selection.node?.type.name ?? null,
      text: selection.$from.parent.textContent,
      before: doc.resolve(selection.from).nodeAfter?.type.name ?? null,
    };
  });

  assert.equal(await page.evaluate(() => window.caretAt("Alpha")), true);
  for (const expected of ["math_display", "math_display", "Beta paragraph"]) {
    await page.keyboard.press("j");
    const current = await selection();
    if (expected === "math_display") assert.equal(current.node, expected);
    else {
      assert.equal(current.node, null);
      assert.match(current.text, new RegExp(expected));
    }
  }
  for (const expected of ["math_display", "math_display", "Alpha paragraph"]) {
    await page.keyboard.press("k");
    const current = await selection();
    if (expected === "math_display") assert.equal(current.node, expected);
    else {
      assert.equal(current.node, null);
      assert.match(current.text, new RegExp(expected));
    }
  }

  const plain = String.raw`\documentclass{article}
\begin{document}
First paragraph.

Middle paragraph.

Last paragraph.
\end{document}`;
  await page.evaluate(src => window.mountCustomPaper("latex", src, "vim"), plain);
  await page.locator(".ProseMirror").waitFor();
  assert.equal(await page.evaluate(() => window.caretAt("Middle paragraph")), true);
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  assert.equal(await page.evaluate(() => window.currentText()), plain.replace("Middle paragraph.\n\n", ""));

  assert.equal(await page.evaluate(() => window.caretAt("First paragraph")), true);
  await page.waitForTimeout(1100); // Wait beyond the grouped undo interval.
  await page.keyboard.press("p");
  assert.equal(await page.evaluate(() => window.currentText()), plain, "p restores the deleted paragraph byte for byte");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), plain.replace("Middle paragraph.\n\n", ""));
  await page.keyboard.press("Control+r");
  assert.equal(await page.evaluate(() => window.currentText()), plain, "Ctrl+r redoes the paragraph paste");
}
