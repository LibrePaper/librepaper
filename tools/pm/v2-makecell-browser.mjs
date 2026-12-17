import assert from "node:assert/strict";

/** Standalone V2: the separator inside \makecell and \thead is drawn as a line break and both lines stay editable. */
export async function checkV2Makecell(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const dialog = page.locator(".pmv2-source-overlay");
  const sourceIs = async (expected, label) => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected, { timeout: 5000 })
      .catch(() => { /* The assertion below shows the difference. */ });
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected, label);
  };
  const mount = async source => {
    await page.evaluate(source => window.pmV2Demo.mount("latex", source), source);
    await page.locator(".pmv2-content td .pmv2-break").waitFor({ state: "visible" });
  };
  const select = async (from, to = from) =>
    assert.equal(await page.evaluate(({ from, to }) => window.pmV2Demo.editor.selectSource(from, to), { from, to }), true);
  // The paragraph around the separator: every text run in it, including the object's own, as drawn.
  const drawn = () => page.evaluate(() => {
    const paragraph = document.querySelector(".pmv2-content td .pmv2-break").closest("p");
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT), runs = [];
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
      runs.push({ text: walker.currentNode.data, object: Boolean(walker.currentNode.parentElement.closest(".pmv2-break")),
        rects: rects.map(({ left, right, top, bottom, height }) => ({ left, right, top, bottom, height, x: (left + right) / 2, y: (top + bottom) / 2 })) });
    }
    return { runs, bottom: paragraph.getBoundingClientRect().bottom };
  });

  for (const newline of ["\n", "\r\n"]) for (const [command, separator] of [["makecell", "\\\\"], ["thead", "\\\\[2pt]"]]) {
    const label = `${command} ${newline.length}`;
    const source = ["\\begin{tabular}{lc}", `Model & \\${command}{Estimate${separator}(SE)} \\\\`, "OLS & 0.42 \\\\", "\\end{tabular}", "", "After."].join(newline);
    const first = source.indexOf("Estimate"), firstEnd = first + 8, second = source.indexOf("(SE)"), secondEnd = second + 4;
    const at = (offset, text, to = offset) => source.slice(0, offset) + text + source.slice(to);

    await mount(source);
    const { runs, bottom } = await drawn();
    assert.deepEqual(runs.map(run => [run.text, run.object]), [["Estimate", false], [separator, true], ["(SE)", false]], label);
    assert.deepEqual(runs.map(run => run.rects.length), [1, 1, 1], `${label}: no run is broken over lines`);
    const [one, object, two] = runs.map(run => run.rects[0]);
    assert.equal(object.y > one.top && object.y < one.bottom && object.left >= one.right - 1, true, `${label}: the object ends line one`);
    assert.equal(two.top > one.y && one.bottom < two.y, true, `${label}: line two is below line one`);
    assert.equal(two.left < object.left, true, `${label}: line two starts over`);
    assert.equal(two.top - one.bottom < one.height && bottom - two.bottom < two.height, true, `${label}: no empty line between or after`);

    // Which line the browser puts this caret on: from there, the rest of the line is line two.
    await select(second);
    const rest = await page.evaluate(() => {
      const selection = getSelection(), { anchorNode, anchorOffset } = selection;
      selection.modify("extend", "forward", "lineboundary");
      const text = selection.toString();
      selection.collapse(anchorNode, anchorOffset);
      return text;
    });
    assert.equal(rest, "(SE)", `${label}: the caret before line two is on line two`);

    for (const [offset, name] of [[second, "start"], [second + 2, "middle"], [secondEnd, "end"]]) {
      await mount(source);
      await select(offset);
      await page.keyboard.type("x");
      await sourceIs(at(offset, "x"), `${label}: type at the ${name}`);
      assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: offset + 1, head: offset + 1 });
      await page.keyboard.type("y");
      await sourceIs(at(offset, "xy"), `${label}: go on at the ${name}`);
      for (const text of ["x", ""]) { await page.keyboard.press("Control+z"); await sourceIs(at(offset, text), `${label}: undo at the ${name}`); }
      for (const text of ["x", "xy"]) { await page.keyboard.press("Control+Shift+z"); await sourceIs(at(offset, text), `${label}: redo at the ${name}`); }
    }
    for (const [key, from] of [["Backspace", second + 1], ["Delete", second + 2]]) {
      await mount(source);
      await select(second + 2);
      await page.keyboard.press(key);
      await sourceIs(at(from, "", from + 1), `${label}: ${key} inside line two`);
    }

    // A single deletion never removes the separator, from either side, and the caret stays where it was.
    for (const [key, offset] of [["Backspace", second], ["Delete", firstEnd]]) {
      await mount(source);
      await select(offset);
      await page.keyboard.press(key);
      await sourceIs(source, `${label}: ${key} beside the separator`);
      await page.keyboard.type("x");
      await sourceIs(at(offset, "x"), `${label}: type after a refused ${key}`);
    }

    // The first arrow selects the object and the second one leaves it.
    for (const [key, from, to] of [["ArrowRight", firstEnd, second], ["ArrowLeft", second, firstEnd]]) {
      await mount(source);
      await select(from);
      await page.keyboard.press(key);
      await page.keyboard.press(key);
      assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: to, head: to }, `${label}: ${key}`);
      await page.keyboard.type("x");
      await sourceIs(at(to, "x"), `${label}: type after ${key}`);
    }

    // The offset a click reaches is the browser's choice; it must lie in line two, and typing must follow it.
    await mount(source);
    const target = (await drawn()).runs[2].rects[0];
    await page.mouse.click(target.x, target.y);
    await page.waitForFunction(([from, to]) => {
      const head = window.pmV2Demo.editor.getSourceSelection()?.head;
      return head >= from && head <= to;
    }, [second, secondEnd]);
    const clicked = await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection().head);
    await page.keyboard.type("x");
    await sourceIs(at(clicked, "x"), `${label}: type after a click on line two`);

    // An emptied line two is still drawn as a line and takes text again.
    await mount(source);
    await select(second, secondEnd);
    await page.keyboard.press("Backspace");
    await sourceIs(at(second, "", secondEnd), `${label}: empty line two`);
    const emptied = await drawn(), [remaining] = emptied.runs[0].rects;
    assert.equal(emptied.bottom - remaining.bottom > remaining.height, true, `${label}: the empty line has its own height`);
    await page.keyboard.type("new");
    await sourceIs(at(second, "new", secondEnd), `${label}: fill line two again`);
    const filled = await drawn();
    assert.equal(filled.runs[2].rects[0].top > filled.runs[0].rects[0].y, true, `${label}: the new text is on line two`);

    // The object's box may reach into line two, so click its own text.
    await mount(source);
    const spot = (await drawn()).runs[1].rects[0];
    await page.mouse.click(spot.x, spot.y);
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator("textarea").inputValue(), separator, `${label}: the object opens its source`);
    await dialog.locator('[data-pmv2-object="cancel"]').click();
    await dialog.waitFor({ state: "hidden" });
    await sourceIs(source, `${label}: cancel`);
  }
}
