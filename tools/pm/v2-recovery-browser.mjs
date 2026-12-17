import assert from "node:assert/strict";

/** Existing app harness: mountCustomPaper/addTestFile/showTestFile/remoteInsert. */
export async function checkV2Recovery(page) {
  const originalUrl = await page.evaluate(() => location.href);
  await page.evaluate(() => {
    const url = new URL(location.href); url.searchParams.set("visual", "v2"); history.replaceState(null, "", url);
  });
  const exact = async source => {
    await page.waitForFunction(value => window.currentText() === value, source);
    assert.equal(await page.evaluate(() => window.currentText()), source);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  };
  const dialog = page.locator(".pmv2-source-overlay"), recovery = page.locator(".pm-app-recovery");
  const open = async () => {
    await page.locator(".pmv2-rendered-math").first().click();
    await dialog.waitFor({ state: "visible" });
  };
  const refuseOther = async (source, draft, label) => {
    await page.locator(".pmv2-rendered-math").nth(1).click();
    assert.equal(await dialog.isVisible(), false, `${label}: another object cannot replace the draft dialog`);
    assert.equal(await recovery.locator("textarea").first().inputValue(), draft, `${label}: first draft stays intact`);
    const status = page.locator(".pmv2-edit-status");
    await status.waitFor({ state: "visible" });
    assert.equal(await status.getAttribute("role"), "status");
    assert.equal(Boolean((await status.textContent()).trim()), true, `${label}: blocked object explains recovery`);
    await exact(source);
  };
  const openOther = async source => {
    await page.locator(".pmv2-rendered-math").nth(1).click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator("textarea").inputValue(), "$y+2$");
    await dialog.locator('[data-pmv2-object="cancel"]').click();
    await dialog.waitFor({ state: "hidden" });
    await exact(source);
  };
  try {
    for (const [format, ext] of [["latex", "tex"], ["typst", "typ"], ["markdown", "md"], ["quarto", "qmd"]]) {
      const source = "Before $x+1$ after.\n\nFollowing prose $y+2$.", other = "Other document prose.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const first = await page.evaluate(() => window.activeFile());
      const second = await page.evaluate(({ ext, other }) => window.addTestFile(`recovery-second.${ext}`, other), { ext, other });
      const show = async file => {
        await page.evaluate(({ file, format }) => window.showTestFile(file, format), { file, format });
        await page.locator(".pmv2-content").waitFor({ state: "visible" });
      };
      await open();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await exact(source);
      assert.equal(await recovery.count(), 0, `${format}: unmodified Escape creates no draft`);

      await open();
      await dialog.locator("textarea").fill("$x+6$");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await exact(source);
      await recovery.waitFor({ state: "visible" });
      assert.equal(await recovery.locator("textarea").first().inputValue(), "$x+6$", `${format}: Escape retains edited source`);
      await refuseOther(source, "$x+6$", `${format}: retained Escape draft`);
      await recovery.getByRole("button", { name: "Resume edit", exact: true }).click();
      await dialog.waitFor({ state: "visible" });
      assert.equal(await dialog.locator("textarea").inputValue(), "$x+6$");
      await exact(source);
      await dialog.locator('[data-pmv2-object="cancel"]').click();
      await dialog.waitFor({ state: "hidden" });
      await recovery.waitFor({ state: "detached" });
      await exact(source);
      await openOther(source);
      await open();
      assert.equal(await dialog.locator("textarea").inputValue(), "$x+1$", `${format}: explicit Cancel discards resumed draft`);
      await dialog.locator("textarea").fill("$x+9$");
      await show(second);
      await exact(other);
      assert.equal(await recovery.count(), 0, "unfinished object belongs only to the first file");
      await show(first);
      await exact(source);
      await recovery.waitFor({ state: "visible" });
      assert.equal(await recovery.locator("textarea").first().inputValue(), "$x+9$");
      await recovery.getByRole("button", { name: "Resume edit", exact: true }).click();
      await dialog.waitFor({ state: "visible" });
      assert.equal(await dialog.locator("textarea").inputValue(), "$x+9$");
      await exact(source);
      await dialog.locator('[data-pmv2-object="apply"]').click();
      await exact(source.replace("$x+1$", "$x+9$"));
      assert.equal(await recovery.count(), 0, "successful Apply does not retain its own source echo as a stale draft");
      await page.keyboard.press("Control+z");
      await exact(source);

      await open();
      await dialog.locator("textarea").fill("$x+7$");
      await show(second);
      await exact(other);
      await show(first);
      await recovery.waitFor({ state: "visible" });
      await page.evaluate(() => window.remoteInsert("Remote ", 0));
      const remote = "Remote " + source;
      await exact(remote);
      await page.waitForFunction(() => ![...document.querySelectorAll(".pm-app-recovery button")].some(button => button.textContent === "Resume edit"));
      assert.equal(await recovery.locator("textarea").first().inputValue(), "$x+7$");
      await refuseOther(remote, "$x+7$", `${format}: stale draft`);
      await recovery.locator(".pm-draft-comparison summary").click();
      assert.equal(await recovery.locator(".pm-draft-comparison textarea").first().inputValue(), "$x+1$");
      assert.equal(await recovery.locator(".pm-draft-comparison textarea").last().inputValue(), remote);
      await recovery.getByRole("button", { name: "Discard draft", exact: true }).click();
      await recovery.waitFor({ state: "detached" });
      await exact(remote);
      await openOther(remote);

      // An active dialog also becomes stale immediately, without losing input.
      await open();
      await dialog.locator("textarea").fill("$x+8$");
      await page.evaluate(() => window.remoteInsert("Peer ", 0));
      await exact("Peer " + remote);
      assert.equal(await dialog.locator('[data-pmv2-object="apply"]').isDisabled(), true);
      assert.equal(await dialog.locator('[data-pmv2-object="delete"]').isDisabled(), true);
      assert.equal(await dialog.locator("textarea").inputValue(), "$x+8$");
      await show(second);
      await exact(other);
      await show(first);
      await exact("Peer " + remote);
      assert.equal(await recovery.locator("textarea").first().inputValue(), "$x+8$");
      assert.equal(await recovery.getByRole("button", { name: "Resume edit", exact: true }).count(), 0);
      await recovery.getByRole("button", { name: "Discard draft", exact: true }).click();
      await exact("Peer " + remote);
    }
  } finally { await page.evaluate(url => history.replaceState(null, "", url), originalUrl); }
}
