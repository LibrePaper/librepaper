import assert from "node:assert/strict";

const cases = [
  {
    format: "latex", ext: "tex",
    source: String.raw`\documentclass{article}
\begin{document}
Editable prose with a review anchor.

Remote slot.
\end{document}`,
    anchor: "review anchor",
  },
  {
    format: "typst", ext: "typ",
    source: "= Review\n\nEditable prose with a review anchor.\n\nRemote slot.",
    anchor: "review anchor",
  },
  {
    format: "markdown", ext: "md",
    source: "---\ntitle: Review\n---\n\n# Review\n\nEditable prose with a review anchor.\n\nRemote slot.\n",
    anchor: "review anchor",
  },
  {
    format: "quarto", ext: "qmd",
    source: "---\ntitle: Review\nformat: html\n---\n\n# Review\n\nEditable prose with a review anchor.\n\nRemote slot.\n",
    anchor: "review anchor",
  },
];

/** Two connected sessions exercise Visual review without a mocked ProseMirror document. */
export async function checkPeerReview(page) {
  for (const spec of cases) {
    const commentFrom = spec.source.indexOf("Editable");
    const commentTo = commentFrom + "Editable".length;
    const highlightFrom = spec.source.indexOf(spec.anchor);
    const highlightTo = highlightFrom + spec.anchor.length;
    await page.evaluate(spec => window.mountPeerPapers(spec), spec);
    const editor = side => page.locator(`[data-peer="${side}"] .ProseMirror`);
    await editor("left").waitFor();
    await editor("right").waitFor();
    assert.equal(await page.evaluate(() => window.peerText("left")), spec.source);
    assert.equal(await page.evaluate(() => window.peerText("right")), spec.source);

    await page.evaluate(({commentFrom,commentTo,highlightFrom,highlightTo,format}) => {
      const comment = { id: `comment-${format}`, from: commentFrom, to: commentTo, highlight: false, color: null, selected: false };
      const highlight = { id: `highlight-${format}`, from: highlightFrom, to: highlightTo, highlight: true, color: "#ffcc00", selected: false };
      for (const side of ["left", "right"]) {
        window.peerSetComments(side, [comment, highlight]);
        window.peerSetAuthorship(side);
      }
    }, {commentFrom,commentTo,highlightFrom,highlightTo,format: spec.format});
    await page.locator(`[data-peer="left"] [data-review-comment="comment-${spec.format}"]`).waitFor();
    await page.locator(`[data-peer="right"] [data-review-comment="comment-${spec.format}"]`).waitFor();
    await page.locator(`[data-peer="left"] [data-review-comment="highlight-${spec.format}"]`).waitFor();
    await page.locator(`[data-peer="right"] [data-review-comment="highlight-${spec.format}"]`).waitFor();
    await page.locator(`[data-peer="left"] .pm-review-author`).first().waitFor();

    const assertExactAnchors = async () => {
      for (const side of ["left", "right"]) {
        for (const [id, expected] of [["comment-" + spec.format, "Editable"], ["highlight-" + spec.format, "review anchor"]]) {
          assert.equal(await page.locator(`[data-peer="${side}"] .ProseMirror [data-review-comment="${id}"]`).allTextContents().then(parts => parts.join("")), expected,
            `${spec.format}: ${side} annotation retains exact passage`);
        }
      }
    };
    // A tracked edit from the reviewer travels to the suggest-only client's
    // shared Loro document and carries its author's review mark.
    assert.equal(await page.evaluate(() => window.peerCaretAt("left", "Editable prose")), true);
    await page.keyboard.type("Reviewer ");
    const reviewerEdit = spec.source.replace("Editable prose", "Reviewer Editable prose");
    await page.waitForFunction(expected => window.peerText("right") === expected, reviewerEdit);
    await page.locator('[data-peer="right"] .pm-review-added').first().waitFor();
    await assertExactAnchors();

    // The suggester then makes a remote insertion. Both peers see its native
    // bytes and the same pending change record before the reviewer undoes its
    // own earlier edit.
    assert.equal(await page.evaluate(() => window.peerCaretAt("right", "Remote slot")), true);
    await page.keyboard.type("Suggested ");
    const withBoth = reviewerEdit.replace("Remote slot", "Suggested Remote slot");
    await page.waitForFunction(expected => window.peerText("left") === expected, withBoth);
    await page.waitForFunction(expected => window.peerText("right") === expected, withBoth);
    await assertExactAnchors();
    const pending = await page.evaluate(() => window.peerChanges("left"));
    assert.ok(pending.some(change => change.who === "writer"), `${spec.format} records the suggest-only peer as author`);

    await editor("left").click();
    await page.keyboard.press("Control+z");
    const afterUndo = spec.source.replace("Remote slot", "Suggested Remote slot");
    await page.waitForFunction(expected => window.peerText("left") === expected, afterUndo);
    await page.waitForFunction(expected => window.peerText("right") === expected, afterUndo);
    assert.ok(await page.evaluate(() => window.peerChanges("right").some(change => change.who === "writer")), `${spec.format} undo preserves the peer's remote suggestion`);

    await assertExactAnchors();
    // Clean view is local presentation state: it hides review marks for this
    // peer while preserving source, pending suggestions and the other peer's
    // visible annotations.
    const changesBeforeClean = await page.evaluate(() => window.peerChanges("left").map(change => change.id));
    const clean = page.locator('[data-peer="left"] [data-pm-clean-view]');
    await clean.click();
    await page.waitForFunction(() => !document.querySelector('[data-peer="left"] .pm-review-added, [data-peer="left"] .pm-review-comment, [data-peer="left"] .pm-review-highlight, [data-peer="left"] .pm-review-author'));
    assert.ok(await page.locator('[data-peer="right"] .pm-review-added').first().count());
    assert.equal(await page.evaluate(() => window.peerText("left")), afterUndo);
    assert.deepEqual(await page.evaluate(() => window.peerChanges("left").map(change => change.id)), changesBeforeClean);
    await clean.click();
    await page.locator(`[data-peer="left"] [data-review-comment="comment-${spec.format}"]`).waitFor();

    await assertExactAnchors();
    // Annotation selection remains source-based in Visual mode and points at
    // the same native range after edits elsewhere in the shared file.
    await page.evaluate(({format,from,to}) => {
      window.peerSelectSource("left", from, to);
      window.peerEvents("left", true);
    }, {format: spec.format, from: commentFrom, to: commentTo});
    await page.locator('[data-peer="left"] .pm-app-annotation-tools button').first().click();
    const annotation = await page.evaluate(() => window.peerLastEvent("left"));
    assert.equal(annotation[0], "comment", `${spec.format} annotation action is exposed in Visual mode`);
    assert.deepEqual([annotation[1].from, annotation[1].to], [commentFrom, commentTo]);

    // The reviewer can decide the suggest-only record through the regular
    // tracked-change path, and that decision reaches the other session.
    const [suggestion] = await page.evaluate(() => window.peerChanges("left").filter(change => change.who === "writer").map(change => change.id));
    assert.ok(suggestion);
    assert.equal(await page.evaluate(id => window.peerDecide("left", id, true), suggestion), true);
    await page.waitForFunction(() => window.peerChanges("right").every(change => change.who !== "writer"));
    assert.equal(await page.evaluate(() => window.peerText("right")), afterUndo);

    assert.equal(await page.evaluate(() => window.peerCaretAt("right", "Remote slot")), true);
    await page.keyboard.type("Declined ");
    const withRejectedText = afterUndo.replace("Remote slot", "Declined Remote slot");
    await page.waitForFunction(expected => window.peerText("left") === expected, withRejectedText);
    const [rejected] = await page.evaluate(() => window.peerChanges("left").filter(change => change.who === "writer").map(change => change.id));
    assert.ok(rejected);
    assert.equal(await page.evaluate(id => window.peerDecide("left", id, false), rejected), true);
    await page.waitForFunction(expected => window.peerText("right") === expected, afterUndo);
    await page.waitForFunction(() => window.peerChanges("left").every(change => change.who !== "writer"));
  }
  await page.evaluate(() => window.disposePeerPapers());
}
