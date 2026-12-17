import assert from "node:assert/strict";

const heading = "Reading order heading";
const caption = "A measured river bend";
const hidden = "READING_ORDER_COMMENT_NOT_NARRATED";
const forms = {
  latex: String.raw`\documentclass{article}
\begin{document}
\section{Reading order heading}
Before formula $x + 7$ after formula.
% READING_ORDER_COMMENT_NOT_NARRATED
\begin{figure}
\includegraphics{plot.svg}
\caption{A measured river bend}
\end{figure}
Following paragraph ends here.
\end{document}`,
  typst: `= ${heading}\n\nBefore formula $x + 7$ after formula.\n\n// ${hidden}\n\n#figure(image("plot.svg"), caption: [${caption}])\n\nFollowing paragraph ends here.`,
  markdown: `## ${heading}\n\nBefore formula $x + 7$ after formula.\n\n<!-- ${hidden} -->\n\n![${caption}](plot.svg)\n\nFollowing paragraph ends here.`,
  quarto: `## ${heading}\n\nBefore formula $x + 7$ after formula.\n\n<!-- ${hidden} -->\n\n![${caption}](plot.svg)\n\nFollowing paragraph ends here.`,
};
const occurrences = (text, needle) => text.split(needle).length - 1;

/** Inspect the browser accessibility projection, rather than DOM text order. */
export async function checkReadingOrder(page) {
  for (const [format, source] of Object.entries(forms)) {
    const comment = format === "typst" ? "//" : "%";
    const equation = `z + ${comment} ${hidden}\n9`;
    const display = format === "latex" ? `\\[${equation}\\]` : format === "typst" ? `$\n${equation}\n$` : `$$\n${equation}\n$$`;
    const fullSource = source.replace("Following paragraph ends here.", () => `${display}\n\nFollowing paragraph ends here.`);
    await page.evaluate(([format, source]) => window.mountCustomPaper(format, source), [format, fullSource]);
    const paper = page.locator(".pm-content");
    await paper.waitFor({ state: "visible" });
    const formula = paper.locator(".pm-math");
    await formula.waitFor({ state: "visible" });
    const snapshot = await paper.ariaSnapshot();
    const context = `${format}: ${snapshot}`;
    assert.equal(snapshot.includes(hidden), false, `source comments must be absent: ${context}`);
    for (const text of [heading, "Before formula", "after formula", caption, "Following paragraph ends here"]) {
      assert.equal(occurrences(snapshot, text), 1, `content must be present and narrated once (${text}): ${context}`);
    }
    assert.match(snapshot, /heading "Reading order heading"/, `heading has its semantic role and name: ${context}`);
    const landmarks = [heading, "Before formula", "after formula", caption, "Following paragraph ends here"].map(text => snapshot.indexOf(text));
    assert.equal(landmarks.every((position, index) => index === 0 || position > landmarks[index - 1]), true,
      `heading, formula prose, caption and following paragraph follow manuscript order: ${context}`);

    // A generic edit-action label alone loses the expression to screen readers.
    // The formula's own AX snapshot must expose its operand and constant once,
    // without requiring a source dialog or including hidden renderer duplicates.
    const cdp = await page.context().newCDPSession(page);
    try {
      const { root } = await cdp.send("DOM.getDocument");
      for (const [selector, variable, constant] of [[".pm-content .pm-math", "x", "7"], [".pm-content .pm-display-math", "z", "9"]]) {
        const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
        assert.notEqual(nodeId, 0, `${format}: formula exists: ${selector}`);
        const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { nodeId, fetchRelatives: false });
        const accessible = nodes.find(node => !node.ignored);
        assert.equal(accessible?.role?.value, "button", `${format}: formula retains its accessible edit action`);
        assert.match(accessible?.name?.value || "", /equation|math/i, `${format}: formula retains its localized action name`);
        const description = accessible?.description?.value || "";
        assert.match(description, new RegExp(`\\b${variable}\\b`), `${format}: formula description exposes its variable`);
        assert.equal(occurrences(description, constant), 1, `${format}: formula description exposes its constant once`);
        assert.equal(description.includes(hidden), false, `${format}: formula descriptions omit source comments`);
      }
    } finally { await cdp.detach(); }
    const inlineAction = snapshot.indexOf('button "Edit equation"');
    assert.equal(inlineAction > landmarks[1] && inlineAction < landmarks[2], true,
      `inline formula appears between surrounding prose in the AX tree: ${context}`);
    const figure = paper.locator(".pm-figure");
    assert.equal(await figure.count(), 1, `${format}: one figure is present`);
    const figureSnapshot = await figure.ariaSnapshot();
    assert.equal(occurrences(figureSnapshot, caption), 1, `${format}: figure has one meaningful caption, without duplicate narration: ${figureSnapshot}`);
    assert.equal(await page.evaluate(() => window.currentText()), fullSource, `${format}: accessibility inspection preserves source`);
  }
}
