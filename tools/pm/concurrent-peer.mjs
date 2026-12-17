import assert from "node:assert/strict";

/** Two untracked writers race while document updates are buffered in both directions. */
export async function checkConcurrentPeer(page) {
  for (const [format, ext] of [["latex", "tex"], ["typst", "typ"], ["markdown", "md"], ["quarto", "qmd"]]) {
    for (const samePosition of [true, false]) {
      const body = "Alpha target.\n\nBeta target.";
      const source = format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}` : body;
      await page.evaluate(spec => window.mountPeerPapers(spec), { format, ext, source, untracked: true });
      const editor = side => page.locator(`[data-peer="${side}"] .pm-paper .ProseMirror`);
      await editor("left").waitFor({ state: "visible" });
      await editor("right").waitFor({ state: "visible" });
      await page.evaluate(() => window.peerDelayUpdates());
      assert.equal(await page.evaluate(() => window.peerCaretAt("left", "Alpha", 5)), true);
      await page.keyboard.type("L");
      const leftOnly = source.replace("Alpha", "AlphaL");
      assert.equal(await page.evaluate(() => window.peerText("left")), leftOnly);
      assert.equal(await page.evaluate(() => window.peerText("right")), source);
      const rightTarget = samePosition ? "Alpha" : "Beta";
      assert.equal(await page.evaluate(target => window.peerCaretAt("right", target, target.length), rightTarget), true);
      await page.keyboard.type("R");
      const rightOnly = source.replace(rightTarget, rightTarget + "R");
      assert.equal(await page.evaluate(() => window.peerText("right")), rightOnly);
      assert.equal(await page.evaluate(() => window.peerText("left")), leftOnly);
      assert.deepEqual(await page.evaluate(() => [...new Set(window.peerReconnect())].sort()), ["left", "right"]);
      const alternatives = samePosition
        ? [source.replace("Alpha", "AlphaLR"), source.replace("Alpha", "AlphaRL")]
        : [leftOnly.replace("Beta", "BetaR")];
      await page.waitForFunction(alternatives => {
        const left = window.peerText("left"), right = window.peerText("right");
        return left === right && alternatives.includes(left);
      }, alternatives);
      const converged = await page.evaluate(() => window.peerText("left"));
      const visibleBody = native => format === "latex" ? native.slice(native.indexOf(body.slice(0, 5)), native.indexOf("\\end{document}")).trim() : native;
      const assertViews = async expected => {
        const visible = visibleBody(expected).split("\n\n");
        await page.waitForFunction(({ expected, visible }) => ["left", "right"].every(side => {
          const root = document.querySelector(`[data-peer="${side}"] .ProseMirror`);
          return window.peerText(side) === expected && root && Array.from(root.querySelectorAll("p")).map(node => node.textContent).join("\n\n") === visible.join("\n\n");
        }), { expected, visible });
        for (const side of ["left", "right"]) assert.equal(await page.evaluate(side => window.peerChanges(side).length, side), 0);
      };
      await assertViews(converged);
      await editor("left").click();
      await page.keyboard.press("Control+z");
      await assertViews(rightOnly);
      await page.keyboard.press("Control+Shift+z");
      await assertViews(converged);
      await editor("right").click();
      await page.keyboard.press("Control+z");
      await assertViews(leftOnly);
      await page.keyboard.press("Control+Shift+z");
      await assertViews(converged);
      await page.evaluate(() => window.disposePeerPapers());
    }
  }
}
