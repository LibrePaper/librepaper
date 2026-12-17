import assert from "node:assert/strict";

/** Standalone V2 page is already loaded; exercises its real PM view and host. */
export async function checkV2(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const read = () => page.evaluate(() => window.pmV2Demo.source);
  const expectSource = async expected => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected);
    assert.equal(await read(), expected);
    assert.equal(await page.locator("#v2-source").inputValue(), expected.replace(/\r\n/g, "\n"));
  };
  const select = offset => page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset);
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  {
    const source = "See @smith now.\n\nFollowing.";
    await mount("typst", source);
    await select(source.indexOf("now"));
    assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, source.indexOf("now"));
    const before = await page.locator(".pmv2-content p").allTextContents();
    assert.deepEqual(before, ["See @smith now.", "Following."]);
    await page.keyboard.press("Backspace");
    await expectSource(source);
    assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), before,
      "refusing the reference delimiter deletion keeps now visible as prose");
    await select(source.indexOf("Following") + "Following".length);
    await page.keyboard.type("X");
    await expectSource(source.replace("Following", "FollowingX"));
    assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), ["See @smith now.", "FollowingX."]);
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(source);
    assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), before);
  }
  {
    const source = "See @fn-sample.\n\nFollowing.";
    await mount("typst", source);
    const period = source.indexOf(".");
    assert.equal(await page.evaluate(at => window.pmV2Demo.editor.selectSource(at, at + 1), period), true);
    const check = async word => {
      const expected = source.replace(".", "\\" + word);
      await expectSource(expected);
      assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), [`See @fn-sample${word}`, "Following."]);
      assert.deepEqual(await page.locator(".pmv2-content .pmv2-opaque").allTextContents(), ["@fn-sample"],
        "typed letters stay prose outside the unchanged citation key");
      const caret = await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection());
      assert.equal(caret.head, period + word.length + 1);
    };
    let word = "";
    for (const key of "Zebra") {
      await page.keyboard.type(key); word += key;
      await check(word);
    }
    await page.keyboard.press("Backspace");
    await check("Zebr");
    await page.keyboard.type("a");
    await check("Zebra");
    await page.keyboard.press(`${modifier}+z`);
    await check("Zebr");
    await page.keyboard.press(`${modifier}+z`);
    await check("Zebra");
    for (const remaining of ["Zebr", "Zeb", "Ze", "Z"]) {
      await page.keyboard.press(`${modifier}+z`);
      await check(remaining);
    }
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(source);
    assert.equal((await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection())).head, period + 1);
    assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(), ["See @fn-sample.", "Following."]);
    assert.deepEqual(await page.locator(".pmv2-content .pmv2-opaque").allTextContents(), ["@fn-sample"]);
  }
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const wrap = body => format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n` : body;
    for (const offset of [0, 3, 6]) {
      const body = "Target\n\nAfter";
      const special = format === "latex" ? "%" : format === "typst" ? "#" : "*";
      await mount(format, body);
      await select(offset);
      await page.keyboard.type(special + "x");
      const expected = body.slice(0, offset) + "\\" + special + "x" + body.slice(offset);
      await expectSource(expected);
      assert.deepEqual(await page.locator(".pmv2-content p").allTextContents(),
        [(body.slice(0, offset) + special + "x" + body.slice(offset)).split("\n\n")[0], "After"],
        `${format}/${offset}: escape spelling is hidden while authored text stays visible`);
      await page.keyboard.press("Backspace");
      await expectSource(body.slice(0, offset) + "\\" + special + body.slice(offset));
      await page.keyboard.press("Backspace");
      await expectSource(body);
    }
    const comment = format === "latex" ? "% HIDDEN-NATIVE-ONLY" : format === "typst" ? "// HIDDEN-NATIVE-ONLY" : "<!-- HIDDEN-NATIVE-ONLY -->";
    const displayMath = format === "typst" ? "$ x^2 $" : "$$x^2$$";
    const mathSource = `Before $x^2$ after.\n\n${comment}\n\n${displayMath}\n\nFollowing.`;
    await mount(format, mathSource);
    const rendered = page.locator(".pmv2-rendered-math");
    await page.waitForFunction(() => document.querySelectorAll(".pmv2-rendered-math").length === 2);
    assert.equal(await page.locator(".pmv2-rendered-display").count(), 1);
    assert.equal(await page.locator(".pmv2-content").evaluate(element => element.textContent.includes("HIDDEN-NATIVE-ONLY")), false);
    if (format === "typst") assert.equal(await rendered.locator("math").count(), 2);
    else assert.equal(await rendered.locator(".katex").count(), 2);
    await expectSource(mathSource);
    await rendered.first().click();
    const mathOverlay = page.locator(".pmv2-source-overlay");
    assert.equal(await mathOverlay.locator("textarea").inputValue(), "$x^2$");
    await mathOverlay.locator("textarea").fill("$x^3$");
    await mathOverlay.locator('[data-pmv2-object="apply"]').click();
    const revisedMath = mathSource.replace("$x^2$", "$x^3$");
    await expectSource(revisedMath);
    await page.waitForFunction(() => document.querySelectorAll(".pmv2-rendered-math").length === 2);
    await rendered.first().click();
    assert.equal(await mathOverlay.locator("textarea").inputValue(), "$x^3$");
    await mathOverlay.locator('[data-pmv2-object="cancel"]').click();
    await expectSource(revisedMath);
    if (format === "latex") {
      const bracketMath = "Before.\n\n\\[x^2\\]\n\nAfter.";
      await mount(format, bracketMath);
      await page.locator(".pmv2-rendered-display .katex").waitFor({ state: "visible" });
      await page.locator(".pmv2-rendered-display").click();
      assert.equal(await mathOverlay.locator("textarea").inputValue(), String.raw`\[x^2\]`);
      await mathOverlay.locator('[data-pmv2-object="cancel"]').click();
      await expectSource(bracketMath);
    }
    const initial = wrap("Alpha beta.\n\nGamma delta.");
    await mount(format, initial);
    await select(initial.indexOf("beta") + 2);
    await page.keyboard.type("X");
    const typed = initial.replace("beta", "beXta");
    await expectSource(typed);
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(initial);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await expectSource(typed);

    await select(typed.indexOf("beXta"));
    for (let index = 0; index < 5; index++) await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press(`${modifier}+b`);
    const bold = format === "latex" ? String.raw`\textbf{beXta}` : format === "typst" ? "*beXta*" : "**beXta**";
    const marked = typed.replace("beXta", bold);
    await expectSource(marked);
    await select(marked.indexOf("Gamma") + 2);
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "pq");
      document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    });
    await expectSource(marked.replace("Gamma", "Gapqmma"));

    const joined = wrap("Alphabeta.\n\nGamma.");
    await mount(format, joined);
    await select(joined.indexOf("Alphabeta") + 5);
    await page.keyboard.press("Enter");
    const split = joined.replace("Alphabeta", "Alpha\n\nbeta");
    await expectSource(split);
    await select(split.indexOf("beta"));
    await page.keyboard.press("Backspace");
    await expectSource(joined);
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(split);

    // The standalone host retains native CRLF, unlike CodeMirror's normalized
    // app document. The overlay must not rewrite it on a no-op or local edit.
    const opaqueBlock = format === "latex" ? "\\begin{verbatim}\nkept\n\\end{verbatim}" : "```text\nkept\n```";
    const crlf = `Before.\n\n${opaqueBlock}\n\nAfter.`.replaceAll("\n", "\r\n");
    await mount(format, crlf);
    const object = page.locator(".pmv2-opaque").filter({ hasText: "kept" });
    const overlay = page.locator(".pmv2-source-overlay");
    await object.click();
    assert.equal(await overlay.locator("textarea").inputValue(), opaqueBlock);
    await overlay.locator('[data-pmv2-object="apply"]').click();
    await expectSource(crlf);
    await object.click();
    await overlay.locator("textarea").fill(opaqueBlock.replace("kept", "revised"));
    await overlay.locator('[data-pmv2-object="apply"]').click();
    await expectSource(crlf.replace("kept", "revised"));
    await page.keyboard.press(`${modifier}+z`);
    await expectSource(crlf);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await expectSource(crlf.replace("kept", "revised"));

    await mount(format, split);
    // Native input synchronizes immediately and survives a format roundtrip.
    const nativeEdit = split.replace("Gamma", "Revised Gamma");
    await page.locator("#v2-source").fill(nativeEdit);
    await expectSource(nativeEdit);
    await page.locator("select").selectOption(format === "latex" ? "typst" : "latex");
    await page.locator("select").selectOption(format);
    await expectSource(nativeEdit);
    assert.equal(await page.locator(".pmv2-content").getAttribute("role"), "textbox");
  }
}
