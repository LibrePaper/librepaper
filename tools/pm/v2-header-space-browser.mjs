import assert from "node:assert/strict";

/** Table headers keep the caret after a newly typed space. */
export async function checkV2HeaderSpace(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const source = [
    "Before the table.", "",
    "| Name | Role | Status |",
    "|------|------|--------|",
    "| Ada  | Lead | Active |",
    "", "After the table.", "",
  ].join("\n");
  const insertAt = (offset, text) => source.slice(0, offset) + text + source.slice(offset);
  const select = async offset => {
    assert.equal(await page.evaluate(value => window.pmV2Demo.editor.selectSource(value), offset), true);
  };
  const expectSource = async (expected, label) => {
    await page.waitForFunction(value => window.pmV2Demo.source === value, expected, { timeout: 5000 })
      .catch(() => { /* The assertion below shows the exact native source. */ });
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected, label);
    assert.equal(await page.locator("#v2-source").inputValue(), expected, label);
  };
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const undo = () => page.keyboard.press(`${modifier}+z`);

  await page.evaluate(value => window.pmV2Demo.mount("quarto", value), source);
  const role = page.locator(".pmv2-content th").nth(1);
  await role.waitFor({ state: "visible" });
  assert.equal(await role.textContent(), "Role");

  const start = source.indexOf("Role");
  for (const [offset, position, rendered] of [
    [start + "Role".length, "end", "Role X"],
    [start + 2, "middle", "Ro Xle"],
  ]) {
    await select(offset);
    await page.keyboard.press("Space");
    await expectSource(insertAt(offset, " "), `space at the ${position} of Role`);
    await page.keyboard.type("X");
    await expectSource(insertAt(offset, " X"), `letter follows the space at the ${position} of Role`);
    assert.equal(await role.textContent(), rendered);
    await undo();
    await expectSource(insertAt(offset, " "), `undo the letter at the ${position} of Role`);
    await undo();
    await expectSource(source, `undo the space at the ${position} of Role`);
  }

  const elsewhere = source.indexOf("Status") + 3;
  await select(elsewhere);
  await page.keyboard.type("X");
  await expectSource(insertAt(elsewhere, "X"), "typing in a different header after undo");

  for (const [label, heading] of [["plain", "Role"], ["bold", String.raw`\textbf{Role}`]]) {
    const latex = [
      "Before the table.", "",
      String.raw`\begin{tabular}{ll}`,
      String.raw`\toprule`,
      String.raw`Name & ${heading} \\`,
      String.raw`\midrule`,
      String.raw`Ada & Lead \\`,
      String.raw`\bottomrule`,
      String.raw`\end{tabular}`,
      "", "After the table.", "",
    ].join("\n");
    const offset = latex.indexOf("Role") + "Role".length;
    const withText = text => latex.slice(0, offset) + text + latex.slice(offset);
    await page.evaluate(value => window.pmV2Demo.mount("latex", value), latex);
    const cell = page.locator(".pmv2-content tr").first().locator("td, th").nth(1);
    await cell.waitFor({ state: "visible" });
    assert.equal(await cell.textContent(), "Role", `${label} LaTeX header`);
    await select(offset);
    await page.keyboard.press("Space");
    await expectSource(withText(" "), `space at the end of the ${label} LaTeX header`);
    await page.keyboard.type("name");
    await expectSource(withText(" name"), `word follows the space in the ${label} LaTeX header`);
    assert.equal(await cell.textContent(), "Role name", `${label} LaTeX header after typing`);
  }
}
