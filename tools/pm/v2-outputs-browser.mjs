import assert from "node:assert/strict";

/** Saved results are inert presentation attached to the executable fence owner. */
export async function checkV2Outputs(page) {
  const originalUrl = await page.evaluate(() => location.href);
  await page.evaluate(() => {
    const url = new URL(location.href); url.searchParams.set("visual", "v2");
    history.replaceState(null, "", url); window.v2OutputActivated = 0;
  });
  const source = ["Before stays.", "```text\nNot executable.\n```", "```{r}\n#| label: fig-demo\n#| fig-cap: \"Caption owner.\"\ncaption_code()\n```", "```{python}\n#| label: plain-demo\nplain_code()\n```", "After stays."].join("\n\n");
  const unsafe = '<script>window.v2OutputActivated++</script><img src="javascript:window.v2OutputActivated++" onerror="window.v2OutputActivated++"><p><a href="javascript:window.v2OutputActivated++" onclick="window.v2OutputActivated++">Unsafe link</a></p>';
  const results = { version: 1, path: "main.qmd", cells: [
    { fingerprint: "old-caption", label: "fig-demo", html: `<p>CAPTION SAVED</p>${unsafe}` },
    { fingerprint: "old-plain", label: "plain-demo", html: "<p>PLAIN SAVED</p>" },
  ] };
  const outputs = page.locator(".pmv2-content .pm-quarto-cell-rendered");
  const exact = async expected => {
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  };
  const checkOutputs = async () => {
    await outputs.nth(1).waitFor({ state: "visible" });
    assert.equal(await outputs.count(), 2, "non-executable fence does not consume a saved-result ordinal");
    for (const [index, owner, marker, other] of [[0, "Caption owner.", "CAPTION SAVED", "PLAIN SAVED"], [1, "plain_code()", "PLAIN SAVED", "CAPTION SAVED"]]) {
      const output = outputs.nth(index);
      assert.equal(await output.evaluate(el => el.classList.contains("pm-quarto-cell-stale")), true);
      assert.ok((await output.textContent()).includes(marker));
      assert.equal(await output.evaluate((el, { owner, other }) => {
        const fence = el.closest(".pm-quarto-cell-output")?.previousElementSibling;
        return Boolean(fence?.textContent.includes(owner) && !fence.textContent.includes(other));
      }, { owner, other }), true, `${marker}: output follows its own fence or captioned container`);
    }
    assert.equal(await outputs.locator('script, iframe, [onerror], [onclick], [onload], [href^="javascript:"], [src^="javascript:"]').count(), 0);
    assert.equal(await page.evaluate(() => window.v2OutputActivated), 0);
  };
  try {
    await page.evaluate(({ source, results }) => window.mountCustomPaper("quarto", source, "default", {
      visual: true, quartoResults: () => results, resultsRevision: "saved-old-run",
    }), { source, results });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await checkOutputs(); await exact(source);
    const url = page.url();
    await outputs.first().getByText("Unsafe link", { exact: true }).click();
    assert.equal(page.url(), url);
    assert.equal(await page.evaluate(() => window.v2OutputActivated), 0);
    const editor = page.locator(".pmv2-content");
    await editor.locator("p").filter({ hasText: /^Before stays\.$/ }).click();
    await page.keyboard.press("Home");
    // Enter introduces a native line before all fences, exercising result-line rebasing.
    await page.evaluate(() => {
      window.v2OutputKeyChecks = [];
      window.v2OutputKeyCheck = event => {
        if (event.key.length !== 1) return;
        const outputs = [...document.querySelectorAll(".pmv2-content .pm-quarto-cell-rendered")];
        window.v2OutputKeyChecks.push({ key: event.key, visible: outputs.length === 2 && outputs.every(output => {
          const style = getComputedStyle(output), box = output.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && style.display !== "none" && style.visibility === "visible";
        }), texts: outputs.map(output => output.textContent) });
      };
      document.querySelector(".pmv2-content").addEventListener("keyup", window.v2OutputKeyCheck);
    });
    await page.keyboard.type("New above.");
    const immediate = await page.evaluate(() => {
      document.querySelector(".pmv2-content").removeEventListener("keyup", window.v2OutputKeyCheck);
      delete window.v2OutputKeyCheck;
      return window.v2OutputKeyChecks;
    });
    assert.equal(immediate.map(check => check.key).join(""), "New above.");
    for (const check of immediate) {
      assert.equal(check.visible, true, `saved outputs remain visible synchronously on keyup ${check.key}`);
      assert.ok(check.texts[0].includes("CAPTION SAVED"));
      assert.ok(check.texts[1].includes("PLAIN SAVED"));
    }
    await page.keyboard.press("Enter");
    const revised = "New above.\n\n" + source;
    await exact(revised); await checkOutputs();
    await page.keyboard.press("Control+z");
    const undone = await page.evaluate(() => window.currentText());
    assert.ok([source, "New above." + source].includes(undone), "host may group text and paragraph insertion separately");
    if (undone !== source) await page.keyboard.press("Control+z");
    await exact(source); await checkOutputs();
    assert.equal(await page.locator(".pm-app-recovery").count(), 0);
    const pencil = page.locator(".pmv2-sourced > .pmv2-figure-source");
    const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
    const cellStart = source.indexOf("```{r}"), cellEnd = source.indexOf("```", source.indexOf("caption_code()")) + 3;
    const cell = source.slice(cellStart, cellEnd);
    assert.equal(await pencil.count(), 1, "captioned executable cell owns one complete source pencil");
    for (const [before, after, label] of [["caption_code()", "caption_code(2)", "code"], ["fig-demo", "fig-unmatched", "label"]]) {
      await outputs.first().evaluate(element => { window.v2OutputPrevious = element; });
      await pencil.click();
      await dialog.waitFor({ state: "visible" });
      assert.equal(await input.inputValue(), cell, `${label}: pencil opens the whole captioned cell`);
      await input.fill(cell.replace(before, after));
      await dialog.locator('[data-pmv2-object="apply"]').click();
      await dialog.waitFor({ state: "hidden" });
      await exact(source.replace(before, after));
      await checkOutputs();
      assert.equal(await outputs.first().evaluate(element => element === window.v2OutputPrevious), false,
        `${label}: changed cell is rematched instead of reusing its old widget`);
      // An unmatched label still receives an explicitly stale positional result when counts agree.
      assert.equal(await outputs.first().evaluate(element => element.classList.contains("pm-quarto-cell-stale")), true);
      await page.keyboard.press("Control+z");
      await exact(source);
      await checkOutputs();
      assert.equal(await pencil.count(), 1, `${label}: undo restores whole-cell source access`);
    }
  } finally {
    await page.evaluate(url => { document.querySelector(".pmv2-content")?.removeEventListener("keyup", window.v2OutputKeyCheck); delete window.v2OutputKeyCheck; delete window.v2OutputKeyChecks; delete window.v2OutputActivated; delete window.v2OutputPrevious; history.replaceState(null, "", url); }, originalUrl);
  }
}
