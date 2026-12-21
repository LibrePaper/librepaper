import assert from "node:assert/strict";

/** Saved results are inert presentation attached to the executable fence owner. */
export async function checkV2Outputs(page) {
  await page.evaluate(() => {
    window.v2OutputActivated = 0;
  });
  const source = ["Before stays.", "```text\nNot executable.\n```", "```{r}\n#| label: fig-demo\n#| fig-cap: \"Caption owner.\"\ncaption_code()\n```", "```{python}\n#| label: plain-demo\nplain_code()\n```", "After stays."].join("\n\n");
  const unsafe = '<script>window.v2OutputActivated++</script><img src="javascript:window.v2OutputActivated++" onerror="window.v2OutputActivated++"><p><a href="javascript:window.v2OutputActivated++" onclick="window.v2OutputActivated++">Unsafe link</a></p>';
  const results = { version: 1, path: "main.qmd", cells: [
    { fingerprint: "old-caption", label: "fig-demo", html: `<p>CAPTION SAVED</p><table><tbody><tr><td>Saved cell</td></tr></tbody></table>${unsafe}` },
    { fingerprint: "old-plain", label: "plain-demo", html: '<div class="cell-output cell-output-stdout">&#10;<pre><code>PLAIN SAVED&#10;  1  2</code></pre>&#10;</div><div class="cell-output cell-output-stderr"><pre>SECOND OUTPUT</pre></div>' },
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
    await page.evaluate(source => window.mountCustomPaper("quarto", source, "default", {
      visual: true, quartoResults: window.readQuartoResults,
    }), source);
    const content = page.locator(".pmv2-content");
    await content.waitFor({ state: "visible" });
    assert.equal(await outputs.count(), 0);
    await content.evaluate(element => { window.v2OutputPane = element; });
    await page.evaluate(results => { window.saveQuartoResults("paper.qmd", results); }, results);
    await checkOutputs(); await exact(source);
    assert.equal(await content.evaluate(element => element === window.v2OutputPane), true,
      "saved results appear in the existing Visual pane");
    const stdout = outputs.nth(1).locator("pre").first();
    const stderr = outputs.nth(1).locator("pre").nth(1);
    const stdoutStyle = await stdout.evaluate(el => ({
      background: getComputedStyle(el).backgroundColor,
      padding: getComputedStyle(el).padding,
      whiteSpace: getComputedStyle(el).whiteSpace,
      text: el.textContent,
      outerHeight: el.closest(".pm-quarto-cell-output").getBoundingClientRect().height,
      preHeight: el.getBoundingClientRect().height,
    }));
    assert.equal(stdoutStyle.background, "rgba(0, 0, 0, 0)");
    assert.equal(stdoutStyle.padding, "0px");
    assert.equal(stdoutStyle.text, "PLAIN SAVED\n  1  2");
    assert.equal(stdoutStyle.whiteSpace, "pre");
    const wrapper = page.locator(".pmv2-content .pm-quarto-cell-output").nth(1);
    assert.equal(await outputs.nth(1).evaluate(el => getComputedStyle(el).opacity), "1", "stale content is dimmed only once");
    const staleOpacity = await wrapper.evaluate(el => getComputedStyle(el).opacity);
    const css = await page.evaluate(() => window.houseCss);
    await page.evaluate(css => {
      const frame = document.createElement("iframe");
      frame.dataset.stdoutProbe = "true";
      frame.style.cssText = "position:fixed;left:-10000px;top:0;width:600px;height:300px;border:0";
      frame.srcdoc = `<!doctype html><style>${css}</style><body><pre>preceding output</pre><div class="cell-output cell-output-stdout"><pre><code>PLAIN SAVED\n  1  2</code></pre></div><div class="cell-output cell-output-stderr"><pre>SECOND OUTPUT</pre><table><tbody><tr><td>Saved cell</td></tr></tbody></table></div><pre>preceding output</pre><div class="lp-cell-output"><pre><code>PLAIN SAVED\n  1  2</code></pre><table><tbody><tr><td>Saved cell</td></tr></tbody></table></div><div class="cell-output lp-cell-output-stale">stale</div></body>`;
      document.body.append(frame);
    }, css);
    const probe = page.frameLocator('iframe[data-stdout-probe="true"]');
    await probe.locator(".cell-output-stdout pre").waitFor();
    assert.ok(Number(staleOpacity) < 1, "stale results are dimmed");
    assert.equal(staleOpacity, await probe.locator(".lp-cell-output-stale").evaluate(el => getComputedStyle(el).opacity), "stale opacity matches preview");
    const snapshot = (locator, props) => locator.evaluate((el, props) => Object.fromEntries(props.map(p => [p, getComputedStyle(el)[p]])), props);
    const borders = ["borderLeftStyle", "borderLeftWidth"];
    const staleBorder = await snapshot(wrapper, borders);
    const currentBorder = await outputs.nth(1).evaluate(el => {
      el.classList.remove("pm-quarto-cell-stale");
      try {
        const { borderLeftStyle, borderLeftWidth } = getComputedStyle(el.parentElement);
        return { borderLeftStyle, borderLeftWidth };
      } finally { el.classList.add("pm-quarto-cell-stale"); }
    });
    assert.equal(currentBorder.borderLeftStyle, "solid");
    assert.equal(staleBorder.borderLeftStyle, "dashed");
    assert.deepEqual(staleBorder, await snapshot(probe.locator(".lp-cell-output-stale"), borders));
    assert.deepEqual(currentBorder, await snapshot(probe.locator(".lp-cell-output"), borders));
    for (const selector of [".cell-output-stdout", ".lp-cell-output"]) {
      const preview = probe.locator(`${selector} pre`);
      const props = ["backgroundColor", "padding", "whiteSpace", "fontFamily", "fontSize", "lineHeight"];
      const [got, expected] = await Promise.all([snapshot(stdout, props), snapshot(preview, props)]);
      assert.deepEqual(got, expected, `${selector} stdout styles match preview`);
      const actualGap = await stdout.evaluate(el => el.getBoundingClientRect().top - el.closest(".pm-quarto-cell-output").previousElementSibling.getBoundingClientRect().bottom);
      const previewGap = await preview.evaluate(el => el.parentElement.getBoundingClientRect().top - el.parentElement.previousElementSibling.getBoundingClientRect().bottom);
      assert.ok(actualGap >= 0 && actualGap <= 8, `${selector} stdout top gap is compact: ${actualGap}px`);
      assert.ok(Math.abs(actualGap - previewGap) < 2, `${selector} output gap matches preview`);
      const cellProps = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"];
      const [cellGot, cellExpected] = await Promise.all([snapshot(outputs.first().locator("td"), cellProps), snapshot(probe.locator(selector === ".cell-output-stdout" ? ".cell-output-stderr td" : ".lp-cell-output td"), cellProps)]);
      assert.deepEqual(cellGot, cellExpected, `${selector} saved table cell styles match preview`);
    }
    const second = await stderr.evaluate(el => {
      const box = el.getBoundingClientRect();
      return { height: box.height, gap: box.top - el.parentElement.previousElementSibling.querySelector("pre").getBoundingClientRect().bottom };
    });
    const previewGap = await probe.locator(".cell-output-stderr").evaluate(el =>
      el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
    assert.ok(second.gap > 0 && Math.abs(second.gap - previewGap) < 1, "stdout and stderr have the same separation as preview");
    assert.ok(Math.abs(stdoutStyle.outerHeight - stdoutStyle.preHeight - second.height - second.gap) < 2, "no additional wrapper spacing");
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
      if (label === "code") {
        await checkOutputs();
        assert.equal(await outputs.first().evaluate(element => element === window.v2OutputPrevious), false,
          "changed cell is rematched instead of reusing its old widget");
      } else {
        // A changed label must not position the old result at the new cell.
        await page.waitForFunction(() =>
          document.querySelectorAll(".pmv2-content .pm-quarto-cell-rendered").length === 1);
        assert.equal(await outputs.count(), 1, "mismatched label removes the old positioned result");
        assert.ok((await outputs.first().textContent()).includes("PLAIN SAVED"),
          "mismatched label keeps the unrelated result");
        assert.equal(await outputs.first().evaluate(element => element.classList.contains("pm-quarto-cell-stale")), true,
          "unrelated result remains stale");
      }
      await page.keyboard.press("Control+z");
      await exact(source);
      await checkOutputs();
      assert.equal(await pencil.count(), 1, `${label}: undo restores whole-cell source access`);
    }
    const replacement = { ...results, cells: results.cells.map((cell, index) => ({
      ...cell, html: `<p>REPLACEMENT ${index + 1}</p>`,
    })) };
    const retained = await page.evaluate(async replacement => {
      await window.saveQuartoResults("paper.qmd", replacement);
      return [...document.querySelectorAll(".pmv2-content .pm-quarto-cell-rendered")].map(element => element.textContent);
    }, replacement);
    assert.ok(retained[0]?.includes("CAPTION SAVED"), "old output stays visible while replacement is pending");
    assert.ok(retained[1]?.includes("PLAIN SAVED"));
    await outputs.nth(0).getByText("REPLACEMENT 1", { exact: true }).waitFor();
    await outputs.nth(1).getByText("REPLACEMENT 2", { exact: true }).waitFor();
    const cleared = await page.evaluate(async () => {
      await window.saveQuartoResults("paper.qmd", null);
      return document.querySelectorAll(".pmv2-content .pm-quarto-cell-rendered").length;
    });
    assert.equal(cleared, 0, "removing results clears output in the same reactive update");
    await exact(source);
  } finally {
    await page.evaluate(() => { window.saveQuartoResults("paper.qmd", null); delete window.v2OutputPane; });
    await page.evaluate(() => { document.querySelector(".pmv2-content")?.removeEventListener("keyup", window.v2OutputKeyCheck); document.querySelector('iframe[data-stdout-probe="true"]')?.remove(); delete window.v2OutputKeyCheck; delete window.v2OutputKeyChecks; delete window.v2OutputActivated; delete window.v2OutputPrevious; });
  }
}
