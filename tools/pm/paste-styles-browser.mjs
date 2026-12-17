import assert from "node:assert/strict";

const formats = {
  markdown: {
    bold: text => `**${text}**`,
    table: "| Head | Other |\n| --- | --- |\n| CELLTARGET CELLMARK | value |",
  },
  quarto: {
    bold: text => `**${text}**`,
    table: "| Head | Other |\n| --- | --- |\n| CELLTARGET CELLMARK | value |",
  },
  latex: {
    bold: text => `\\textbf{${text}}`,
    table: String.raw`\begin{tabular}{ll}
Head & Other \\
CELLTARGET CELLMARK & value \\
\end{tabular}`,
  },
  typst: {
    bold: text => `*${text}*`,
    table: "#table(columns: 2, [Head], [Other], [CELLTARGET CELLMARK], [value])",
  },
};

function paper(format, table) {
  const body = `Ordinary target: PROSEMARK.\n\n${table}\n\nEmpty target.\n`;
  if (format === "latex") return `\\documentclass{article}\n\\begin{document}\n${body}\\end{document}`;
  return body;
}

async function copyRichParagraph(page) {
  await page.evaluate(() => {
    const source = document.createElement("div");
    source.contentEditable = "true";
    source.setAttribute("aria-hidden", "true");
    source.style.cssText = "position:fixed;left:-10000px;top:0";
    source.innerHTML = "<p>Copy <strong>boldword</strong> here.</p>";
    document.body.append(source);
    const range = document.createRange();
    range.selectNodeContents(source.querySelector("p"));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    source.focus();
    window.__pasteStyleSource = source;
  });
  await page.keyboard.press("Control+c");
  await page.evaluate(() => {
    const selection = window.getSelection();
    selection.removeAllRanges();
    window.__pasteStyleSource?.remove();
    delete window.__pasteStyleSource;
  });
}

async function pasteAt(page, target) {
  assert.equal(await page.evaluate(text => window.caretAt(text, 0), target), true, `caret reaches ${target}`);
  await page.waitForTimeout(1100); // Keep the paste in its own undo group.
  await page.keyboard.press("Control+v");
}

async function assertSource(page, expected, label) {
  try {
    await page.waitForFunction(value => window.currentText() === value, expected, { timeout: 10000 });
  } catch (cause) {
    const actual = await page.evaluate(() => window.currentText());
    throw new Error(`${label}\nExpected: ${JSON.stringify(expected)}\nActual:   ${JSON.stringify(actual)}`, { cause });
  }
  assert.equal(await page.evaluate(() => window.currentText()), expected, label);
}

/** Copies a rich HTML paragraph and pastes it into prose, a table cell, and an emptied paragraph. */
export async function checkPasteStyles(page) {
  if (page.context().browser()?.browserType().name() === "chromium") {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await copyRichParagraph(page);

  for (const [format, spec] of Object.entries(formats)) {
    const source = paper(format, spec.table);
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
    const pastedParagraph = `Copy ${spec.bold("boldword")} here.`;

    // Ordinary prose, inserting at the marker so no extra space is typed.
    await pasteAt(page, "PROSEMARK");
    const ordinary = source.replace("PROSEMARK", `${pastedParagraph}PROSEMARK`);
    await assertSource(page, ordinary, `${format}: paste retains bold in ordinary prose`);
    await page.keyboard.press("Control+z");
    await assertSource(page, source, `${format}: undo removes the prose paste exactly`);

    // Insert into a table cell at its marker.
    const cell = page.locator(".pm-paper .ProseMirror table td").filter({ hasText: "CELLTARGET" }).first();
    await cell.waitFor({ state: "visible" });
    await pasteAt(page, "CELLMARK");
    const table = source.replace("CELLTARGET CELLMARK", `CELLTARGET ${pastedParagraph}CELLMARK`);
    await assertSource(page, table, `${format}: paste retains bold in a table cell`);
    await page.keyboard.press("Control+z");
    await assertSource(page, source, `${format}: undo removes the table paste exactly`);

    // Empty an existing paragraph, then paste into the blank paragraph owner.
    const emptyTarget = page.locator(".pm-paper .ProseMirror p").filter({ hasText: "Empty target." });
    await emptyTarget.click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Backspace");
    const blankSource = await page.evaluate(() => window.currentText());
    await page.waitForTimeout(1100); // Separate deletion and subsequent paste in undo history.
    await page.keyboard.press("Control+v");
    const emptied = source.replace("Empty target.", pastedParagraph);
    await assertSource(page, emptied, `${format}: paste fills the emptied paragraph with rich text`);
    await page.keyboard.press("Control+z");
    await assertSource(page, blankSource, `${format}: undo restores the empty paragraph state`);
  }
}
