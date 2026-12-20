/** Return focus to the editor without replacing its current selection. */
async function focusEditor(page) {
  await page.evaluate(() => document.querySelector(".pm-paper")?.pmV2?.view?.focus());
}

/** Focus the editor while preserving its current selection, then use its undo shortcut. */
export async function pressUndo(page) {
  await focusEditor(page);
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.keyboard.press(`${modifier}+z`);
}

export async function pressRedo(page) {
  await focusEditor(page);
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.keyboard.press(`${modifier}+Shift+z`);
}
