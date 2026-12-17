import assert from "node:assert/strict";

const source = String.raw`#table(
  columns: 2,
  stroke: none,
  [Income], [0.52#super[\*\*\*]],
  [], [(0.09)],
)

After.
`;
const boldSource = String.raw`#table(
  columns: 2,
  stroke: none,
  [Income], [*0.52#super[\*\*\*]*],
  [], [(0.09)],
)

After.
`;

async function assertEstimateSelection(page, label) {
  const selection = await page.evaluate(() => {
    const view = document.querySelector(".pm-paper")?.pmEditor;
    if (!view) return null;
    const { from, to } = view.state.selection;
    return {
      text: view.state.doc.textBetween(from, to, "\n", "\ufffc"),
      from, to,
      before: view.state.doc.textBetween(Math.max(0, from - 8), from, "\n", "\ufffc"),
      after: view.state.doc.textBetween(to, Math.min(view.state.doc.content.size, to + 8), "\n", "\ufffc"),
    };
  });
  assert.equal(selection?.text, `0.52${"\ufffc".repeat(3)}`,
    `${label}: selection includes estimate and star atoms; observed ${JSON.stringify(selection)}`);
}

async function selectEstimate(page) {
  assert.equal(await page.evaluate(() => window.caretAt("0.52", 0)), true, "caret maps to the estimate before superscript stars");
  for (let index = 0; index < 7; index++) await page.keyboard.press("Shift+ArrowRight");
  await assertEstimateSelection(page, "caret mapped selection");
}

async function selectEstimateWithValue(page, value) {
  assert.equal(await page.evaluate(value => window.caretAt(value, 0), value), true, "caret maps to the estimate before superscript stars");
  for (let index = 0; index < value.length + 3; index++) await page.keyboard.press("Shift+ArrowRight");
  const selected = await page.evaluate(() => {
    const view = document.querySelector(".pm-paper")?.pmEditor;
    const { from, to } = view.state.selection;
    return view.state.doc.textBetween(from, to, "\n", "\ufffc");
  });
  assert.equal(selected, `${value}${"\ufffc".repeat(3)}`, "selection includes the estimate and all three superscript stars");
}

async function editBoldEstimateAndStars(page, initialBold) {
  const initial = initialBold ? boldSource : source;
  await page.evaluate(value => window.mountCustomPaper("typst", value), initial);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), initial, "starting document retains its exact source");

  if (!initialBold) {
    await selectEstimateWithValue(page, "0.52");
    await page.keyboard.press("Control+b");
  }
  const boldEdited = boldSource.replace("0.52", "0.63");
  if (!initialBold) assert.equal(await page.evaluate(() => window.currentText()), boldSource, "estimate bolds without changing its star source");

  assert.equal(await page.evaluate(() => window.caretAt("0.52", 0)), true, "caret maps to the bold estimate");
  for (let index = 0; index < 4; index++) await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.type("0.63");
  assert.equal(await page.evaluate(() => window.currentText()), boldEdited, "number edits inside bold text preserve the superscript wrapper");

  assert.equal(await page.evaluate(() => window.caretAt("0.63", 4)), true, "caret reaches the end of the edited number before the stars");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("*");
  const withExtraStar = String.raw`#table(
  columns: 2,
  stroke: none,
  [Income], [*0.63#super[\*\*\*\*]*],
  [], [(0.09)],
)

After.
`;
  assert.equal(await page.evaluate(() => window.currentText()), withExtraStar, "adding a script star preserves bold number and table source");
  await page.keyboard.press("Backspace");
  assert.equal(await page.evaluate(() => window.currentText()), boldEdited, "removing the added star restores the bold source exactly");

  await selectEstimateWithValue(page, "0.63");
  await page.keyboard.press("Control+b");
  const unboldEdited = source.replace("0.52", "0.63");
  assert.equal(await page.evaluate(() => window.currentText()), unboldEdited, "turning bold off preserves the edited number and original stars");
}

export async function checkStars(page) {
  await page.evaluate(value => window.mountCustomPaper("typst", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  const table = editor.locator("table");
  await table.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "Typst significance table mounts losslessly");

  await selectEstimate(page);
  await page.keyboard.press("Control+b");
  assert.equal(await page.evaluate(() => window.currentText()), boldSource, "bolding the estimate retains its superscript stars exactly");

  await page.keyboard.press("Control+b");
  assert.equal(await page.evaluate(() => window.currentText()), source, "unbolding the estimate restores the exact table spelling");

  const estimateCell = table.locator("td").filter({ hasText: "0.52" }).first();
  await estimateCell.click();
  await page.keyboard.press("Home");
  for (let index = 0; index < 7; index++) await page.keyboard.press("Shift+ArrowRight");
  await assertEstimateSelection(page, "cell keyboard reselection");
  await page.keyboard.press("Control+b");
  assert.equal(await page.evaluate(() => window.currentText()), boldSource, "reselected estimate can be bolded again");
  await page.keyboard.press("Control+b");
  assert.equal(await page.evaluate(() => window.currentText()), source, "reselected estimate can be unbolded again");

  await page.waitForTimeout(1100); // Keep the later paragraph edit in its own host undo group.
  const later = editor.locator("p").filter({ hasText: "After." }).first();
  await later.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Later");
  const edited = source.replace("After.", "After. Later");
  assert.equal(await page.evaluate(() => window.currentText()), edited, "later prose remains independently editable");
  await page.keyboard.press("Control+z");
  assert.equal(await page.evaluate(() => window.currentText()), source, "undo removes only the later prose edit");

  await editBoldEstimateAndStars(page, false);
  await editBoldEstimateAndStars(page, true);
}
