import assert from "node:assert/strict";

/** Two real Loro clients, tracked reviewer and suggest-only author on V2. */
export async function checkV2PeerReview(page) {
  const originalUrl = await page.evaluate(() => location.href);
  await page.evaluate(() => {
    const url = new URL(location.href); url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const host = side => page.locator(`[data-peer="${side}"]`);
  const records = side => page.evaluate(side => window.peerChanges(side).map(({ id, who, inserted, deleted }) => ({ id, who, inserted, deleted })).sort((a, b) => a.id.localeCompare(b.id)), side);
  const both = async expected => {
    await page.waitForFunction(expected => ["left", "right"].every(side => window.peerText(side) === expected), expected);
    for (const side of ["left", "right"]) {
      const actual = await page.evaluate(side => {
        const pane = document.querySelector(`[data-peer="${side}"] .pm-paper`);
        return { native: window.peerText(side), v2: Boolean(pane?.pmV2), projected: pane?.pmV2?.getSnapshot().source };
      }, side);
      assert.deepEqual(actual, { native: expected, v2: true, projected: expected });
    }
    assert.deepEqual(await records("left"), await records("right"));
  };
  const focus = side => page.evaluate(side => document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view.focus(), side);
  const prefix = side => page.evaluate(side => {
    const view = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view;
    if (!view.state.selection.empty) return null;
    return view.state.doc.textBetween(0, view.state.selection.head, "\n");
  }, side);
  try {
    for (const [format, ext] of [["latex", "tex"], ["typst", "typ"], ["markdown", "md"], ["quarto", "qmd"]]) {
      for (const decision of ["accept", "reject", "withdraw"]) {
        const source = "Alpha old phrase.\n\nFollowing paragraph.";
        await page.evaluate(spec => window.mountPeerPapers(spec), { format, ext, source, annotating: false });
        for (const side of ["left", "right"]) await host(side).locator(".pmv2-content").waitFor({ state: "visible" });
        await both(source);
        // Preserve a remote client's caret beyond the changed passage.
        const following = source.indexOf("Following") + "Following".length;
        await page.evaluate(at => window.peerSelectSource("left", at, at), following);
        const start = source.indexOf("old");
        await page.evaluate(start => window.peerSelectSource("right", start, start + 3), start);
        await page.keyboard.type("new");
        const suggested = source.replace("old", "new");
        await both(suggested);
        assert.equal((await prefix("right")).endsWith("Alpha new"), true, `${format}: replacement caret`);
        assert.equal((await prefix("left")).endsWith("Following"), true, `${format}: remote caret`);
        for (const side of ["left", "right"]) {
          const root = host(side).locator(".pmv2-content");
          await root.locator(".pm-review-removed").first().waitFor();
          assert.equal(await root.locator(".pm-review-added").allTextContents().then(parts => parts.join("")), "new");
          assert.equal(await root.locator(".pm-review-removed").allTextContents().then(parts => parts.join("")), "old");
        }
        const pending = await records("left");
        assert.ok(pending.length);
        assert.ok(pending.every(record => record.who === "writer"));
        assert.ok(pending.some(record => record.deleted.includes("old")));
        // Withdrawal is the author's own reject path, not a reviewer decision.
        const side = decision === "withdraw" ? "right" : "left";
        for (const record of pending) assert.equal(await page.evaluate(({ side, id, accept }) => window.peerDecide(side, id, accept),
          { side, id: record.id, accept: decision === "accept" }), true);
        const decided = decision === "accept" ? suggested : source;
        await both(decided);
        assert.deepEqual(await records("left"), []);
        for (const side of ["left", "right"]) assert.equal(await host(side).locator(".pmv2-content .pm-review-added, .pmv2-content .pm-review-removed").count(), 0);
        assert.equal((await prefix("left")).endsWith("Following"), true, `${format}: decision preserves remote caret`);
        await focus("left");
        await page.keyboard.type("X");
        const reviewerEdit = decided.replace("Following", "FollowingX");
        await both(reviewerEdit);
        assert.ok((await records("right")).some(record => record.who === "reviewer" && record.inserted.includes("X")));
        // Focus only: the author resumes at the caret reconciled by the decision.
        await focus("right");
        await page.keyboard.type("Y");
        await both(reviewerEdit.replace(decision === "accept" ? "new phrase" : "old phrase", decision === "accept" ? "newY phrase" : "oldY phrase"));
      }
    }
  } finally {
    await page.evaluate(url => { window.disposePeerPapers(); history.replaceState(null, "", url); }, originalUrl);
  }
}
