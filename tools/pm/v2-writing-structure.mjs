import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const cases = [
  ["latex", "evaluation.tex", [["Objective (SM2)", 4], ["Are the results caused by what you varied", 10], ["Another scientific figure that has to be explained in the text", 8], ["derives the measurements from the goal", 7]]],
  ["typst", "packages.typ", [["Paper overview", 5], ["Mercury", 3], ["A circle representing the Sun.", 4], ["The distances were calculated with", 5]]],
  ["markdown", "generics.md", [["Removing Duplication by Extracting a Function", 9], ["Identify duplicate code.", 8], ["function has a parameter called", 9]]],
  ["quarto", "r4ds.qmd", [["Creating a ggplot", 5], ["is a quantity, quality, or property", 6], ["Diagram depicting how a boxplot is created.", 9], ["Let's take a look at the distribution", 8]]],
];

/** Real corpus, real app/Loro host; each keyboard edit is independently undone. */
export async function checkStructure(page, root) {
  const originalUrl = await page.evaluate(() => location.href);
  await page.evaluate(() => { const url = new URL(location.href); url.searchParams.set("visual", "v2"); history.replaceState(null, "", url); });
  const exact = async expected => {
    await page.waitForFunction(expected => window.currentText() === expected, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    assert.equal(await page.locator(".pmv2-content").count(), 1, "corpus editing stays on V2");
  };
  try {
    for (const [format, file, targets] of cases) {
      const source = await readFile(join(root, file), "utf8");
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      for (const [anchor, offset] of targets) {
        assert.equal(source.split(anchor).length - 1, 1, `${file}: independently unique anchor`);
        const point = await page.evaluate(({ anchor, offset }) => {
          const view = document.querySelector(".pm-paper").pmV2.view;
          let pos = null;
          view.state.doc.descendants((node, at) => { if (pos == null && node.isText && node.text.includes(anchor)) pos = at + node.text.indexOf(anchor) + offset; });
          if (pos == null) return null;
          const { node } = view.domAtPos(pos);
          (node.nodeType === 3 ? node.parentElement : node).scrollIntoView({ block: "center", inline: "nearest" });
          const box = view.coordsAtPos(pos);
          return { pos, x: box.left, y: (box.top + box.bottom) / 2 };
        }, { anchor, offset });
        assert.ok(point, `${file}: ${anchor} is editable structural prose`);
        await page.mouse.click(point.x, point.y);
        await page.waitForFunction(pos => document.querySelector(".pm-paper").pmV2.view.state.selection.empty && document.querySelector(".pm-paper").pmV2.view.state.selection.head === pos, point.pos)
          .catch(async error => {
            const diagnostic = await page.evaluate(({ x, y, pos }) => {
              const view = document.querySelector(".pm-paper").pmV2.view;
              return { x, y, pos, hit: view.posAtCoords({ left: x, top: y })?.pos,
                caret: view.state.selection.head, bounds: view.coordsAtPos(pos) };
            }, point);
            throw new Error(`${file}: caret did not land in ${anchor} ${JSON.stringify(diagnostic)}`, { cause: error });
          });
        await page.keyboard.type("X");
        const at = source.indexOf(anchor) + offset;
        await exact(source.slice(0, at) + "X" + source.slice(at)).catch(error => { throw new Error(`${file}: native edit failed in ${anchor}`, { cause: error }); });
        await page.waitForFunction(pos => { const { selection } = document.querySelector(".pm-paper").pmV2.view.state; return selection.empty && selection.head === pos; }, point.pos + 1)
          .catch(error => { throw new Error(`${file}: caret did not advance after typing in ${anchor}`, { cause: error }); });
        await page.keyboard.press("Control+z");
        await exact(source).catch(error => { throw new Error(`${file}: undo failed in ${anchor}`, { cause: error }); });
      }
    }
  } finally { await page.evaluate(url => history.replaceState(null, "", url), originalUrl); }
}
