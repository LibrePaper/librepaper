import assert from "node:assert/strict";

/** Existing app harness: mountCustomPaper/addTestFile/showTestFile/remoteInsert. */
export async function checkV2Recovery(page) {
  const originalUrl = await page.evaluate(() => location.href);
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
      assert.equal(await page.evaluate(() => window.caretAt("Before", 3)), true);
      await page.evaluate(() => {
        const view = document.querySelector(".pm-paper").pmV2.view;
        view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
        view.dispatch(view.state.tr.insertText("漢"));
      });
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: composition stays provisional`);
      assert.equal((await page.locator(".pmv2-content").textContent()).includes("Bef漢ore"), true);
      await page.evaluate(() => window.remoteDelete(1, 5));
      const compositionRemote = source.slice(0, 1) + source.slice(5);
      await page.waitForFunction(expected => window.currentText() === expected, compositionRemote);
      await page.evaluate(() => document.querySelector(".pm-paper").pmV2.view.dom.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "漢" })));
      await recovery.waitFor({ state: "visible" });
      await exact(compositionRemote);
      assert.equal(await recovery.locator("textarea").first().inputValue(), "漢", `${format}: deleted composition anchor retains proposed text`);
      await recovery.getByText(/changed while you were typing/).waitFor({ state: "visible" });
      await refuseOther(compositionRemote, "漢", `${format}: pending composition draft`);
      await recovery.getByRole("button", { name: "Discard draft", exact: true }).click();
      await recovery.waitFor({ state: "detached" });
      await openOther(compositionRemote);
      // Remount before file-switch cases so this conflict cannot alter their source or history.
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await exact(source);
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
      if (format === "markdown") {
        const viewport = page.viewportSize();
        try {
          await page.setViewportSize({ width: 320, height: 400 });
          const fit = await recovery.evaluate(panel => {
            const box = panel.getBoundingClientRect(), paper = document.querySelector(".pm-app-scroll");
            const toolbarBottom = Math.max(...[...document.querySelectorAll(".pm-app-toolbar button, .pm-app-toolbar select")].filter(node => !node.closest('[inert]')).map(node => node.getBoundingClientRect().bottom));
            return { top: box.top, toolbarBottom, overflow: getComputedStyle(panel).overflowY,
              scrollable: panel.scrollHeight > panel.clientHeight, paperHeight: paper.getBoundingClientRect().height, paperTop: paper.scrollTop };
          });
          assert(fit.top >= fit.toolbarBottom - 1, `recovery starts below all wrapped toolbar controls: ${JSON.stringify(fit)}`);
          assert(fit.paperHeight >= 80, `expanded comparison leaves usable paper: ${JSON.stringify(fit)}`);
          assert(["auto", "scroll"].includes(fit.overflow) && fit.scrollable, "recovery owns its overflow");
          await recovery.evaluate(panel => { panel.scrollTop = 0; });
          await recovery.hover();
          await page.mouse.wheel(0, 600);
          await page.waitForFunction(() => document.querySelector(".pm-app-recovery").scrollTop > 0);
          assert.equal(await page.locator(".pm-app-scroll").evaluate(paper => paper.scrollTop), fit.paperTop, "recovery scrolling leaves paper position unchanged");
          const discard = recovery.getByRole("button", { name: "Discard draft", exact: true });
          await discard.scrollIntoViewIfNeeded();
          assert.equal(await discard.evaluate(button => {
            const box = button.getBoundingClientRect(), panel = button.closest(".pm-app-recovery").getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth && box.top >= panel.top && box.bottom <= Math.min(panel.bottom, innerHeight) + 1;
          }), true, "last recovery action stays reachable inside the viewport");
          await discard.click();
        } finally { if (viewport) await page.setViewportSize(viewport); }
      } else await recovery.getByRole("button", { name: "Discard draft", exact: true }).click();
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

      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const mode = async visual => {
        await page.evaluate(visual => window.editorComponent().$set({ visual }), visual);
        await page.locator(visual ? ".pmv2-content" : ".editorhost .cm-content").waitFor({ state: "visible" });
      };
      const sourceAlert = page.locator('details[role="alert"]').filter({ has: page.locator("textarea") });
      await open();
      await dialog.locator("textarea").fill("$x+4$");
      await dialog.locator("textarea").evaluate(input => input.setSelectionRange(2, 4));
      await mode(false);
      await sourceAlert.waitFor({ state: "visible" });
      assert.equal(await sourceAlert.locator("textarea").inputValue(), "$x+4$", `${format}: Source mode exposes retained draft`);
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: mode switch writes no native source`);
      assert.equal(await page.locator(".pmv2-content").count(), 0);
      await mode(true);
      await exact(source);
      await recovery.getByRole("button", { name: "Resume edit", exact: true }).click();
      await dialog.waitFor({ state: "visible" });
      assert.equal(await dialog.locator("textarea").inputValue(), "$x+4$");
      assert.deepEqual(await dialog.locator("textarea").evaluate(input => [input.selectionStart, input.selectionEnd]), [2, 4], `${format}: resume restores draft selection`);
      await dialog.locator('[data-pmv2-object="apply"]').click();
      await exact(source.replace("$x+1$", "$x+4$"));
      await page.keyboard.press("Control+z");
      await exact(source);

      await open();
      await dialog.locator("textarea").fill("$x+5$");
      await mode(false);
      await sourceAlert.waitFor({ state: "visible" });
      await page.evaluate(() => window.remoteInsert("Source peer ", 0));
      const sourceRemote = "Source peer " + source;
      await page.waitForFunction(expected => window.currentText() === expected, sourceRemote);
      assert.equal(await sourceAlert.locator("textarea").inputValue(), "$x+5$");
      await mode(true);
      await exact(sourceRemote);
      await recovery.waitFor({ state: "visible" });
      await page.waitForFunction(() => ![...document.querySelectorAll(".pm-app-recovery button")].some(button => button.textContent === "Resume edit"));
      assert.equal(await recovery.locator("textarea").first().inputValue(), "$x+5$", `${format}: source-side remote keeps stale draft readable`);
      await recovery.locator(".pm-draft-comparison summary").click();
      assert.equal(await recovery.locator(".pm-draft-comparison textarea").last().inputValue(), sourceRemote);
      await recovery.getByRole("button", { name: "Discard draft", exact: true }).click();
      await exact(sourceRemote);

      const staleNotice = "The source changed. You can copy your text here, but you can’t apply it.";
      await open();
      await dialog.locator("textarea").fill("$x+21$");
      await page.evaluate(() => window.remoteInsert("Close peer ", 0));
      const closeRemote = "Close peer " + sourceRemote;
      await exact(closeRemote);
      assert.equal(await dialog.getByRole("status").textContent(), staleNotice);
      assert.equal(await dialog.getByRole("button", { name: "Cancel", exact: true }).count(), 0);
      await dialog.locator("textarea").fill("$x+22$");
      await dialog.locator("textarea").fill("$x+1$");
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await recovery.waitFor({ state: "detached" });
      await exact(closeRemote);
      await open();
      assert.equal(await dialog.locator("textarea").inputValue(), "$x+1$", `${format}: reverting stale input does not resurrect an earlier draft`);
      assert.equal(await dialog.getByRole("button", { name: "Close", exact: true }).count(), 0);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await exact(closeRemote);

      await open();
      await dialog.locator("textarea").fill("$x+23$");
      await page.evaluate(() => window.remoteInsert("Later peer ", 0));
      const latestRemote = "Later peer " + closeRemote;
      await exact(latestRemote);
      assert.equal(await dialog.getByRole("status").textContent(), staleNotice);
      assert.equal(await dialog.locator('[data-pmv2-object="apply"]').isDisabled(), true);
      assert.equal(await dialog.locator('[data-pmv2-object="delete"]').isDisabled(), true);
      await dialog.locator("textarea").fill("$x+24$");
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await recovery.waitFor({ state: "visible" });
      assert.equal(await recovery.locator("textarea").first().inputValue(), "$x+24$", `${format}: stale Close retains the latest input`);
      assert.equal(await recovery.getByRole("button", { name: "Resume edit", exact: true }).count(), 0);
      await exact(latestRemote);
      await refuseOther(latestRemote, "$x+24$", `${format}: stale Close draft`);
      await recovery.getByRole("button", { name: "Discard draft", exact: true }).click();
      await recovery.waitFor({ state: "detached" });
      await openOther(latestRemote);

      if (format === "markdown") {
        const original = "abcdef";
        await page.evaluate(text => window.mountCustomPaper("markdown", text, "default"), original);
        await page.locator(".pmv2-content").waitFor({ state: "visible" });
        await exact(original);
        await mode(false);
        await page.evaluate(() => window.editorComponent().selectIn(window.activeFile(), 2, 2));
        await mode(true);
        assert.equal(await page.evaluate(() => window.editorComponent().caret()), 2);
        await page.evaluate(() => {
          const view = document.querySelector(".pm-paper").pmV2.view;
          view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
          view.dispatch(view.state.tr.insertText("漢字"));
          view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "漢字" }));
        });
        await exact("ab漢字cdef");
        await mode(false);
        await page.locator(".editorhost .cm-content").focus();
        await page.keyboard.press("Control+z");
        await page.waitForFunction(text => window.currentText() === text, original);
        await page.waitForFunction(() => window.editorComponent().caret() === 2);
        assert.equal(await page.evaluate(() => window.currentText()), original, "Source undo removes the whole Visual composition");
        assert.equal(await page.evaluate(() => window.editorComponent().caret()), 2, "Source undo restores the caret from before composition");
        await mode(true);
      }
    }
  } finally { await page.evaluate(url => history.replaceState(null, "", url), originalUrl); }
}
