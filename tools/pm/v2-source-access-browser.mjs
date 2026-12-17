import assert from "node:assert/strict";

const tabular = String.raw`\begin{tabular}{lr}
  \toprule
  Age & 0.03 \\
  \bottomrule
\end{tabular}`;
const float = String.raw`\begin{table}[htbp]
  \centering
  \caption{Regression estimates.}
  \label{tab:kept}
  ${tabular}
\end{table}`;
const front = `---
title: "Old title"
author:
  - name: Jane Doe
    email: jane@example.com
date: 2024-01-15
format: html
---`;
const pipe = "| Age | Size |\n|---|---|\n| c | d |", typst = "#table(\n  columns: 2,\n  [Age], [Size],\n)";
// Block, a visible word in it, its first visible text, and a hidden value with its replacement.
const cases = [
  ["latex", "\\begin{markdown}\nPlain [Link](https://old.example/path) words.\n\\end{markdown}", "words", "Plain", "https://old.example/path", "https://new.example/route"],
  ["latex", float, "Age", "Regression", "tab:kept", "tab:new"],
  ["latex", float.replaceAll("\n", "\r\n"), "estimates", "Regression", "[htbp]", "[t]"],
  ["markdown", front, "Old", "Old", "jane@example.com", "doe@example.org"],
  ["quarto", front, "Jane", "Old", "2024-01-15", "2025-02-16"],
  ["latex", tabular, "Age", "Age", "{lr}", "{ll}"],
  ["typst", typst, "Age", "Age", "columns: 2", "columns: (1fr, 2fr)"],
  ["markdown", pipe, "Age", "Age", "|---|---|", "|:--|--:|"],
];

/** Standalone tools/pm/v2.html, already loaded by the browser harness. */
export async function checkV2SourceAccess(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const pencil = page.locator(".pmv2-sourced > .pmv2-figure-source");
  const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const select = offset => page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset);
  const press = key => page.keyboard.press(key);
  const sourceIs = async (expected, label) => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected)
      .catch(() => { /* The assertion below shows the difference. */ });
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected, label);
  };
  const opened = async (expected, label) => {
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), expected.replaceAll("\r\n", "\n"), label);
  };
  const finish = async action => {
    await dialog.locator(`[data-pmv2-object="${action}"]`).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.activeElement === window.pmV2Demo.editor.view.dom), true, `${action}: focus returns to the text`);
  };

  for (const [format, block, word, first, hidden, next] of cases) {
    const label = `${format} ${block.slice(0, 16).trim()}`, newline = block.includes("\r\n") ? "\r\n" : "\n";
    // Front matter only exists at the start of a document.
    const wrap = text => `${block === front ? "" : `Before.${newline}${newline}`}${text}${newline}${newline}After.`;
    await mount(format, wrap(block));
    assert.equal(await page.locator(".pmv2-figure-source").count(), 1, `${label}: one pencil`);
    assert.equal(await pencil.count(), 1, `${label}: the pencil belongs to the block`);

    // Nothing before the first character is content.
    await select(wrap(block).indexOf(first));
    await press("Backspace");
    await sourceIs(wrap(block), `${label}: Backspace at the first character changes nothing`);
    assert.equal(await pencil.count(), 1, `${label}: Backspace keeps the pencil`);

    await pencil.evaluate(element => { window.v2Pencil = element; });
    await select(wrap(block).indexOf(word) + word.length);
    await page.keyboard.type("XY");
    const typed = block.replace(word, word + "XY");
    await sourceIs(wrap(typed), `${label}: typing in the block`);
    assert.equal(await pencil.evaluate(element => element === window.v2Pencil), true, `${label}: typing updates the block in place`);
    await pencil.click();
    await opened(typed, `${label}: the current source after typing`);
    await finish("cancel");
    await page.keyboard.type("Z");
    const again = typed.replace("XY", "XYZ");
    await sourceIs(wrap(again), `${label}: the caret survives closing the source`);

    await pencil.click();
    await opened(again, `${label}: opened again`);
    await input.fill(again.replaceAll("\r\n", "\n").replace(hidden, next));
    await finish("apply");
    const edited = again.replace(hidden, next);
    await sourceIs(wrap(edited), `${label}: only the hidden value changes`);
    assert.equal(await pencil.count(), 1, `${label}: the block stays editable`);

    for (const key of ["Enter", "Space"]) {
      await select(0);
      for (let count = 0; count < 20; count++) {
        await press("Tab");
        if (await pencil.evaluate(element => element === document.activeElement)) break;
      }
      assert.equal(await pencil.evaluate(element => element === document.activeElement), true, `${label}: Tab reaches the pencil`);
      await press(key);
      await opened(edited, `${label}: ${key} opens the source`);
      await finish("cancel");
      await sourceIs(wrap(edited), `${label}: ${key} adds nothing`);
    }

    // Deleting the whole block is one undo step.
    await pencil.click();
    await opened(edited, `${label}: before deleting`);
    await finish("delete");
    await sourceIs(wrap(""), `${label}: delete removes the whole block`);
    assert.equal(await pencil.count(), 0, `${label}: no pencil without the block`);
    await press(`${modifier}+z`);
    await sourceIs(wrap(edited), `${label}: undo brings the block back`);
    assert.equal(await pencil.count(), 1, `${label}: undo brings the pencil back`);
  }

  {
    const cell = '```{r}\n#| label: fig-source\n#| echo: false\n#| fig-cap: "Native caption."\nplot(1)\n```';
    const wrap = body => `Before.\n\n${body}\n\nAfter.`;
    await mount("quarto", wrap(cell));
    assert.equal(await pencil.count(), 1, "captioned executable cell has one whole-source pencil");
    await select(wrap(cell).indexOf("caption") + "caption".length);
    await page.keyboard.type("X");
    const typed = cell.replace("caption.", "captionX.");
    await sourceIs(wrap(typed), "cell caption edits preserve fence, options and code");
    assert.equal(await page.locator(".pmv2-content p").filter({ hasText: /^Native captionX\.$/ }).count(), 1);
    assert.equal(await pencil.count(), 1, "inline caption edit keeps one pencil");
    await pencil.click();
    await opened(typed, "cell pencil opens the complete executable cell");
    const revised = typed.replace("captionX.", "description.").replace("plot(1)", "plot(2)");
    await input.fill(revised);
    await finish("apply");
    await sourceIs(wrap(revised), "one source edit changes caption and code together exactly");
    assert.equal(await page.locator(".pmv2-content p").filter({ hasText: /^Native description\.$/ }).count(), 1);
    assert.equal(await pencil.count(), 1);
    await press(`${modifier}+z`);
    await sourceIs(wrap(typed), "one undo restores both cell source changes");
    await press(`${modifier}+z`);
    await sourceIs(wrap(cell), "next undo restores the direct caption edit");
  }

  for (const format of ["markdown", "quarto", "latex"]) {
    const body = "Before ^[Review **carefully** and $x$.] after.\n\nFollowing.";
    const wrap = text => format === "latex" ? `\\begin{markdown}\n${text}\n\\end{markdown}` : text;
    const source = wrap(body), middle = source.indexOf("Review") + 3;
    await mount(format, source);
    const notes = page.locator(".pmv2-inline-note");
    assert.equal(await notes.count() > 0, true, `${format}: inline note is visually distinguished`);
    const noteText = await notes.allTextContents().then(text => text.join(""));
    assert.equal(noteText.includes("Review carefully and "), true, `${format}: note prose stays visible`);
    assert.equal(await page.locator(".pmv2-inline-note .pmv2-opaque").count(), 1, `${format}: note object shares the note mark`);
    assert.equal(await page.locator(".pmv2-content").innerText().then(text => text.includes("^[")), false, `${format}: note delimiters stay hidden`);
    await select(middle);
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: middle, head: middle }, `${format}: note caret`);
    await page.keyboard.type("XY");
    const typed = source.slice(0, middle) + "XY" + source.slice(middle);
    await sourceIs(typed, `${format}: middle note typing preserves syntax`);
    assert.deepEqual(await page.evaluate(() => window.pmV2Demo.editor.getSourceSelection()), { anchor: middle + 2, head: middle + 2 }, `${format}: note caret advances`);
    await press(`${modifier}+z`);
    await sourceIs(source.slice(0, middle) + "X" + source.slice(middle), `${format}: undo the second letter`);
    await press(`${modifier}+z`);
    await sourceIs(source, `${format}: undo note typing`);
    const later = source.indexOf("Following") + "Following".length;
    await select(later);
    await page.keyboard.type("Z");
    await sourceIs(source.slice(0, later) + "Z" + source.slice(later), `${format}: later prose stays editable`);
    assert.equal(await notes.allTextContents().then(text => text.join("")), noteText, `${format}: later text stays outside the note`);
  }

  // planSpan's hidden-source refusal: visible endpoints straddle an inline comment.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  for (const [format, comment] of [["latex", "% hidden\n"], ["typst", "/* hidden */"], ["markdown", "<!-- hidden -->"], ["quarto", "<!-- hidden -->"]]) {
    for (const action of ["typing", "paste"]) {
      const source = `Alpha ${comment}Beta.\n\nFollowing.`;
      await mount(format, source);
      await page.evaluate(({ from, to }) => window.pmV2Demo.editor.selectSource(from, to), { from: 2, to: source.indexOf("Beta") + 2 });
      const geometry = () => page.evaluate(() => {
        const view = window.pmV2Demo.editor.view;
        const paragraph = [...view.dom.querySelectorAll("p")].find(node => node.textContent === "Following.");
        const rect = paragraph.getBoundingClientRect();
        return { x: rect.x, y: rect.y, scrollX, scrollY, focus: document.activeElement === view.dom };
      });
      const before = await geometry();
      assert.equal(before.focus, true, `${format}: ${action} begins in the editor`);
      if (action === "typing") await page.keyboard.type("X");
      else {
        await page.evaluate(() => navigator.clipboard.writeText("replacement"));
        await press(`${modifier}+v`);
      }
      const status = page.locator(".pmv2-edit-status");
      await status.waitFor({ state: "visible" });
      assert.equal(await status.getAttribute("role"), "status", `${format}: ${action} refusal is announced politely`);
      assert.equal(Boolean((await status.textContent()).trim()), true, `${format}: ${action} refusal has localized feedback`);
      await sourceIs(source, `${format}: ${action} cannot cross hidden source`);
      const after = await geometry();
      assert.equal(after.focus, true, `${format}: ${action} refusal retains editor focus`);
      for (const key of ["x", "y", "scrollX", "scrollY"]) assert.ok(Math.abs(after[key] - before[key]) <= 1, `${format}: ${action} refusal preserves ${key}`);
      const later = source.indexOf("Following") + 9;
      await select(later);
      await page.keyboard.type("Z");
      await sourceIs(source.slice(0, later) + "Z" + source.slice(later), `${format}: accepted edit follows refusal`);
      assert.equal(await status.evaluateAll(nodes => nodes.every(node => !node.textContent.trim() || node.hidden)), true, `${format}: accepted typing clears refusal feedback`);
    }
  }

  // Source that no longer closes becomes one protected object, and nothing is lost.
  for (const [format, block, broken] of [["quarto", front, front.slice(0, -4)], ["latex", float, float.slice(0, -"\n\\end{table}".length)]]) {
    const source = `${block}\n\nAfter.`, damaged = `${broken}\n\nAfter.`;
    await mount(format, source);
    await pencil.click();
    await opened(block, `${format}: before breaking`);
    await input.fill(broken);
    await finish("apply");
    await sourceIs(damaged, `${format}: broken source is saved as typed`);
    assert.equal(await pencil.count(), 0, `${format}: no pencil on a protected object`);
    await page.locator(".pmv2-opaque").click();
    await opened(damaged, `${format}: the protected object opens everything it holds`);
    await finish("cancel");
    await press(`${modifier}+z`);
    await sourceIs(source, `${format}: undo repairs the block`);
    assert.equal(await pencil.count(), 1, `${format}: the pencil is back`);
  }
}
