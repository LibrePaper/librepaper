import assert from "node:assert/strict";

/** Standalone V2 page, real Chromium clipboard shortcuts and source history. */
export async function checkV2RichClipboard(page) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const select = (from, to = from) => page.evaluate(({ from, to }) => window.pmV2Demo.editor.selectSource(from, to), { from, to });
  const sourceIs = async expected => {
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
  };
  const styles = { latex: ["\\textbf{", "}", "\\emph{", "}"], typst: ["*", "*", "_", "_"], markdown: ["**", "**", "_", "_"], quarto: ["**", "**", "_", "_"] };
  for (const [format, [bo, bc, eo, ec]] of Object.entries(styles)) {
    const rich = `plain ${bo}bold${bc} and ${eo}emphasis${ec}`, source = `Copy ${rich} end.\n\nDestination: `;
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    const from = source.indexOf(rich);
    await select(from, from + rich.length);
    await page.keyboard.press(`${modifier}+c`);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), rich, `${format}: plain clipboard stays native source`);
    await select(source.length);
    await page.keyboard.press(`${modifier}+v`);
    await sourceIs(source + rich);
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold", "bold"]);
    assert.deepEqual(await page.locator(".pmv2-content em").allTextContents(), ["emphasis", "emphasis"]);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(source + rich);

    // A partial marked selection keeps plain clipboard bytes bare, but uses
    // its trusted source-session metadata when pasted into ordinary prose.
    const current = source + rich, partial = current.indexOf("bold") + 1;
    await select(partial, partial + 2);
    await page.keyboard.press(`${modifier}+c`);
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "ol");
    const target = current.indexOf("Destination: ") + "Destination: ".length;
    await select(target);
    await page.keyboard.press(`${modifier}+v`);
    await sourceIs(current.slice(0, target) + bo + "ol" + bc + current.slice(target));
  }
  await page.evaluate(() => window.pmV2Demo.mount("markdown", "Destination: "));
  await select("Destination: ".length);
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "External");
    clipboardData.setData("text/html", '<strong>UNTRUSTED</strong><script>bad()</script>');
    clipboardData.setData("application/x-librepaper-v2-inline", "guessed-token");
    document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await sourceIs("Destination: External");
  assert.equal(await page.locator(".pmv2-content strong, .pmv2-content script").count(), 0);
  const html = "<p>plain <strong>bold</strong> and <em>emphasis</em> tail</p>", plain = "plain bold and emphasis tail";
  const writeExternal = () => page.evaluate(async ({ html, plain }) => navigator.clipboard.write([new ClipboardItem({
    "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([plain], { type: "text/plain" }),
  })]), { html, plain });
  const canonical = { latex: ["\\textbf{", "}", "\\emph{", "}"], typst: ["*", "*", "_", "_"],
    markdown: ["**", "**", "*", "*"], quarto: ["**", "**", "*", "*"] };
  for (const [format, [bo, bc, eo, ec]] of Object.entries(canonical)) {
    const native = `plain ${bo}bold${bc} and ${eo}emphasis${ec} tail`;
    const destinations = [
      ["ordinary prose", "Before  after.\n\nFollowing.", "Before ".length],
      ["empty paragraph", "\n\nFollowing.", 0],
      ...(["markdown", "quarto"].includes(format) ? [["pipe cell", "| Cell | Other |\n| --- | --- |\n| left | right |\n\nFollowing.", null]] : []),
    ];
    for (const [name, source, offset] of destinations) {
      const at = offset ?? source.indexOf("left") + 2;
      await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
      assert.equal(await select(at), true);
      await writeExternal();
      await page.keyboard.press(`${modifier}+v`);
      const pasted = source.slice(0, at) + native + source.slice(at);
      await sourceIs(pasted);
      assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold"], `${format} ${name}: HTML strong survives`);
      assert.deepEqual(await page.locator(".pmv2-content em").allTextContents(), ["emphasis"], `${format} ${name}: HTML em survives`);
      await page.keyboard.type("X");
      const typed = source.slice(0, at) + native + "X" + source.slice(at);
      await sourceIs(typed);
      assert.deepEqual(await page.locator(".pmv2-content em").allTextContents(), ["emphasis"], "next key remains outside pasted emphasis");
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(pasted);
      await page.keyboard.press(`${modifier}+z`);
      await sourceIs(source);
      await page.keyboard.press(`${modifier}+Shift+z`);
      await sourceIs(pasted);
      await page.keyboard.press(`${modifier}+Shift+z`);
      await sourceIs(typed);
      await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source: typed });
      await sourceIs(typed);
      assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold"]);
      assert.deepEqual(await page.locator(".pmv2-content em").allTextContents(), ["emphasis"]);
      const following = typed.indexOf("Following") + 9;
      await select(following);
      await page.keyboard.type("Y");
      await sourceIs(typed.slice(0, following) + "Y" + typed.slice(following));
    }
    const source = "Keep words.\n\nFollowing.";
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await select(0, 4);
    // Deliberately absent text/plain: an HTML object is not an empty-text deletion.
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", '<img src="https://example.invalid/object.png" alt="Object">');
      document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    });
    await sourceIs(source);
    assert.equal(await page.locator(".pmv2-content").textContent(), "Keep words.Following.");
  }

  const caretIs = async at => assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: at, head: at });
  for (const [format, [bo, bc, eo, ec]] of Object.entries(canonical)) {
    const open = format === "latex" ? "\\begin{document}\n" : "", close = format === "latex" ? "\n\\end{document}\n" : "";
    const source = `${open}Before chosen after.\n\nFollowing.${close}`, at = source.indexOf("chosen");
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await select(at, at + "chosen".length);
    await page.evaluate(async () => navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob(["<p>one <strong>bold</strong></p><p><em>two</em> ends</p>"], { type: "text/html" }),
      "text/plain": new Blob(["one bold\n\ntwo ends"], { type: "text/plain" }),
    })]));
    await page.keyboard.press(`${modifier}+v`);
    const native = `one ${bo}bold${bc}\n\n${eo}two${ec} ends`;
    const pasted = source.slice(0, at) + native + source.slice(at + "chosen".length), end = at + native.length;
    await sourceIs(pasted);
    await caretIs(end);
    assert.deepEqual(await page.locator(".pmv2-content strong").allTextContents(), ["bold"]);
    assert.deepEqual(await page.locator(".pmv2-content em").allTextContents(), ["two"]);
    await page.keyboard.type("X");
    const typed = pasted.slice(0, end) + "X" + pasted.slice(end);
    await sourceIs(typed);
    await caretIs(end + 1);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(pasted);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(pasted);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(typed);
    const following = typed.indexOf("Following") + 9;
    await select(following);
    await page.keyboard.type("Y");
    await sourceIs(typed.slice(0, following) + "Y" + typed.slice(following));
    await caretIs(following + 1);
  }
  {
    const source = "\\begin{document}\nBefore chosen after.\n\nFollowing.\n\\end{document}\n", at = source.indexOf("chosen");
    await page.evaluate(source => window.pmV2Demo.mount("latex", source), source);
    await select(at, at + 6);
    await page.evaluate(() => navigator.clipboard.writeText("First\n\nSecond"));
    await page.keyboard.press(`${modifier}+v`);
    const pasted = source.replace("chosen", "First\n\nSecond"), end = at + "First\n\nSecond".length;
    await sourceIs(pasted);
    await caretIs(end);
    await page.keyboard.type("X");
    const typed = pasted.slice(0, end) + "X" + pasted.slice(end);
    await sourceIs(typed);
    await caretIs(end + 1);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(pasted);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(pasted);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(typed);
    const following = typed.indexOf("Following") + 9;
    await select(following);
    await page.keyboard.type("Y");
    await sourceIs(typed.slice(0, following) + "Y" + typed.slice(following));
  }

  for (const format of ["latex", "typst", "markdown", "quarto"]) for (const cell of [true, false]) {
    const table = format === "latex" ? String.raw`\begin{tabular}{ll}
Target & Target \\
Other & Value \\
\end{tabular}`
      : format === "typst" ? "#table(columns: 2, [Target], [Target], [Other], [Value])" : "|Target|Target|\n|---|---|\n|Other|Value|";
    const list = format === "latex" ? "\\begin{itemize}\n\\item Target\n\\item Other\n\\end{itemize}" : "- Target\n- Other";
    const source = `${cell ? table : list}\n\nFollowing.`, at = source.lastIndexOf("Target");
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
    await select(at, at + 6);
    await page.evaluate(() => navigator.clipboard.writeText(" \n\t\n "));
    await page.keyboard.press(`${modifier}+v`);
    await sourceIs(source);
    assert.equal(await page.evaluate(() => {
      const view = window.pmV2Demo.editor.view, { from, to } = view.state.selection;
      return view.state.doc.textBetween(from, to);
    }), "Target", `${format} ${cell ? "cell" : "item"}: whitespace-only multiline paste preserves selected text`);
    await page.evaluate(() => navigator.clipboard.writeText("  one\ntwo\n\nthree "));
    await page.keyboard.press(`${modifier}+v`);
    const replacement = "one two three", pasted = source.slice(0, at) + replacement + source.slice(at + 6);
    await sourceIs(pasted);
    await caretIs(at + replacement.length);
    await page.keyboard.type("X");
    const typed = source.slice(0, at) + replacement + "X" + source.slice(at + 6);
    await sourceIs(typed);
    await caretIs(at + replacement.length + 1);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(pasted);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(source);
    const other = source.indexOf("Other") + 5;
    await select(other);
    await page.keyboard.type("Y");
    await sourceIs(source.slice(0, other) + "Y" + source.slice(other));
    await caretIs(other + 1);
  }

}
