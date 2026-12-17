import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Actual manuscript bytes, two real untracked Loro authors and guarded V2 edits. */
export async function checkWritingPeers(page, root) {
  const original = page.url(), modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.evaluate(() => { const url = new URL(location.href); url.searchParams.set("visual", "v2"); history.replaceState(null, "", url); });
  try {
    for (const [format, file, leftNeedle, rightNeedle] of [
      ["latex", "scientific-thesis-template.tex", "Once the text is final", "Running text seldom needs"],
      ["typst", "packages.typ", "Scientific writing is a crucial part", "By leveraging advanced algorithms"],
      ["markdown", "book.md", "You’ll start by making a directory", "Open a terminal and enter the following commands"],
      ["quarto", "missing-values.qmd", "The functions for working with missing data", "This treatment is sometimes called"],
    ]) {
      const source = readFileSync(join(root, file), "utf8"), leftAt = source.indexOf(leftNeedle), rightAt = source.indexOf(rightNeedle);
      for (const needle of [leftNeedle, rightNeedle]) assert.equal(source.split(needle).length, 2, `${file}: unique authored site`);
      const state = (left, right) => [{ at: leftAt, text: left ? "Left " : "" }, { at: rightAt, text: right ? "Right " : "" }]
        .sort((a, b) => b.at - a.at).reduce((text, edit) => text.slice(0, edit.at) + edit.text + text.slice(edit.at), source);
      const expect = async (left, right = left) => {
        await page.waitForFunction(({ left, right }) => window.peerText("left") === left && window.peerText("right") === right, { left, right });
        for (const [side, expected] of [["left", left], ["right", right]]) {
          assert.equal(await page.evaluate(side => window.peerText(side), side), expected, `${file}/${side}: all native bytes`);
          assert.equal(await page.evaluate(({ side, expected }) => {
            const editor = document.querySelector(`[data-peer="${side}"] .pm-paper`)?.pmV2;
            return Boolean(editor && editor.getSnapshot().source === expected);
          }, { side, expected }), true, `${file}/${side}: V2 remains synchronized`);
          const text = await page.locator(`[data-peer="${side}"] .pmv2-content`).textContent();
          assert.ok(text.includes((expected.includes("Left " + leftNeedle) ? "Left " : "") + leftNeedle));
          assert.ok(text.includes((expected.includes("Right " + rightNeedle) ? "Right " : "") + rightNeedle));
        }
      };
      const caret = async (side, needle) => {
        const point = await page.evaluate(({ side, needle }) => {
          const view = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view;
          let pos = null;
          view.state.doc.descendants((node, at) => { if (pos == null && node.isText && node.text.includes(needle)) pos = at + node.text.indexOf(needle); });
          if (pos == null) return null;
          const { node } = view.domAtPos(pos);
          (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).scrollIntoView({ block: "center", inline: "nearest" });
          const box = view.coordsAtPos(pos); return { pos, x: box.left, y: (box.top + box.bottom) / 2 };
        }, { side, needle });
        assert.ok(point, `${file}: actual editable ${side} prose`);
        await page.mouse.click(point.x, point.y);
        await page.waitForFunction(({ side, pos }) => {
          const { view } = document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2;
          return view.hasFocus() && view.state.selection.empty && view.state.selection.head === pos;
        }, { side, pos: point.pos });
      };
      const history = async (side, key, expected) => {
        await page.evaluate(side => document.querySelector(`[data-peer="${side}"] .pm-paper`).pmV2.view.focus(), side);
        await page.keyboard.press(`${modifier}+${key}`); await expect(expected);
      };
      try {
        await page.evaluate(spec => window.mountPeerPapers(spec), { format, ext: file.split(".").pop(), source, untracked: true, annotating: false });
        for (const side of ["left", "right"]) await page.locator(`[data-peer="${side}"] .pmv2-content`).waitFor({ state: "visible" });
        await expect(source);
        await page.evaluate(() => window.peerDelayUpdates());
        await caret("left", leftNeedle); await page.keyboard.insertText("Left ");
        await caret("right", rightNeedle); await page.keyboard.insertText("Right ");
        await expect(state(true, false), state(false, true));
        assert.deepEqual(await page.evaluate(() => [...new Set(window.peerReconnect())].sort()), ["left", "right"]);
        await expect(state(true, true));
        await history("left", "z", state(false, true));
        await history("right", "z", source);
        await history("left", "Shift+z", state(true, false));
        await history("right", "Shift+z", state(true, true));
        console.log(`${format}/${file}: real-manuscript buffered authors, exact convergence and independent history`);
      } finally { await page.evaluate(() => window.disposePeerPapers()); }
    }
  } finally { await page.evaluate(url => history.replaceState(null, "", url), original); }
}
