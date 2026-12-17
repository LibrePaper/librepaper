import assert from "node:assert/strict";

/** Real host tracking remains on V2; no synthetic document or review records. */
export async function checkV2Review(page) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url);
  });
  const active = async () => {
    assert.equal(await page.locator(".pmv2-content").count(), 1, "tracked editing retains V2");
    assert.equal(await page.evaluate(() => Boolean(document.querySelector(".pm-paper")?.pmV2)), true);
  };
  const sourceIs = async source => {
    assert.equal(await page.evaluate(() => window.currentText()), source);
    await active();
  };
  const records = () => page.evaluate(() => window.changes().map(({ id, who, inserted, deleted }) => ({ id, who, inserted, deleted })));
  const decoration = selector => page.locator(".pmv2-content").locator(selector);
  const select = async (from, to = from) => page.evaluate(({ from, to }) => window.editorComponent().selectIn(window.activeFile(), from, to), { from, to });
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const source = "Alpha old phrase.\n\nFollowing paragraph.";
    await page.evaluate(async ({ format, source }) => {
      await window.mountCustomPaper(format, source, "default", {
        tracking: true, annotating: false, me: { who: "writer", author: "Writer" },
        oncleanview: value => window.editorComponent().$set({ cleanView: value }),
      });
    }, { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await sourceIs(source);
    assert.deepEqual(await records(), []);
    await select(5);
    await page.keyboard.type("X");
    const inserted = source.replace("Alpha", "AlphaX");
    await sourceIs(inserted);
    await decoration(".pm-review-added").first().waitFor();
    assert.equal(await decoration(".pm-review-added").allTextContents().then(parts => parts.join("")), "X");
    assert.ok((await records()).some(record => record.who === "writer" && record.inserted.includes("X")), `${format}: insertion has real host attribution`);
    await select(inserted.indexOf("old"), inserted.indexOf("old") + 3);
    await page.keyboard.type("new");
    const replaced = inserted.replace("old", "new");
    await sourceIs(replaced);
    await decoration(".pm-review-removed").first().waitFor();
    assert.equal(await decoration(".pm-review-added").allTextContents().then(parts => parts.join("")), "Xnew");
    assert.equal(await decoration(".pm-review-removed").allTextContents().then(parts => parts.join("")), "old");
    const pending = await records();
    assert.ok(pending.some(record => record.who === "writer" && record.deleted.includes("old")), `${format}: replacement retains removed text`);

    // Loro may group adjacent typing into one history entry. Reach each exact
    // endpoint without assuming that the selection change creates a group.
    for (let step = 0; step < 4 && await page.evaluate(() => window.currentText()) !== source; step++) await page.keyboard.press("Control+z");
    await sourceIs(source);
    assert.deepEqual(await records(), []);
    assert.equal(await decoration(".pm-review-added, .pm-review-removed").count(), 0);
    for (let step = 0; step < 4 && await page.evaluate(() => window.currentText()) !== replaced; step++) await page.keyboard.press("Control+Shift+z");
    await sourceIs(replaced);
    assert.deepEqual(await records(), pending);
    await decoration(".pm-review-added").first().waitFor();
    await decoration(".pm-review-removed").first().waitFor();

    const clean = page.locator("[data-pm-clean-view]");
    await clean.click();
    await page.waitForFunction(() => !document.querySelector(".pmv2-content .pm-review-added, .pmv2-content .pm-review-removed"));
    await sourceIs(replaced);
    assert.deepEqual(await records(), pending);
    await clean.click();
    await decoration(".pm-review-removed").first().waitFor();
    await sourceIs(replaced);
    assert.deepEqual(await records(), pending);
    assert.equal(await decoration(".pm-review-added").allTextContents().then(parts => parts.join("")), "Xnew");
    assert.equal(await decoration(".pm-review-removed").allTextContents().then(parts => parts.join("")), "old");
  }
}
