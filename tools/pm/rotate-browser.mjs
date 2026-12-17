import assert from "node:assert/strict";

const label = "Expected enrollment by treatment cohort";
const source = `#table(
  columns: 3,
  table.header([Group], table.cell(align: bottom + center, rotate(-90deg, reflow: true)[${label}]), [Outcome]),
  [Control], [120], [Observed],
)
`;

async function waitForSource(page, expected) {
  await page.waitForFunction(value => window.currentText() === value, expected);
  assert.equal(await page.evaluate(() => window.currentText()), expected);
}

export async function checkRotate(page) {
  await page.evaluate(value => window.mountCustomPaper("typst", value), source);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), source, "rotated table starts with exact Typst source");

  const rotated = editor.locator(".pm-typst-rotate");
  await rotated.waitFor({ state: "visible" });
  const layout = await editor.evaluate(root => {
    const table = root.querySelector(".pm-table-grid");
    const header = table?.querySelector("tr");
    const body = table?.querySelector("tr:nth-child(2)");
    const content = table?.querySelector(".pm-typst-rotate");
    if (!header || !body || !content) return null;
    const range = document.createRange();
    range.selectNodeContents(content);
    const labelRects = [...range.getClientRects()].map(rect => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }));
    const bodyRects = [...body.querySelectorAll("td, th")].flatMap(cell => {
      const cellRange = document.createRange();
      cellRange.selectNodeContents(cell);
      return [...cellRange.getClientRects()].map(rect => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }));
    });
    const headerRect = header.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    return {
      transform: getComputedStyle(content).transform,
      headerBottom: headerRect.bottom,
      bodyTop: bodyRect.top,
      labelRects,
      bodyRects,
    };
  });
  assert.ok(layout, "rotated label has a table header and following body row");
  assert.notEqual(layout.transform, "none", "rotated header is visibly transformed");
  assert.ok(layout.headerBottom <= layout.bodyTop + 1, "reflow gives the rotated header its own row height");
  for (const labelRect of layout.labelRects) for (const bodyRect of layout.bodyRects) {
    const overlapX = Math.min(labelRect.right, bodyRect.right) - Math.max(labelRect.left, bodyRect.left);
    const overlapY = Math.min(labelRect.bottom, bodyRect.bottom) - Math.max(labelRect.top, bodyRect.top);
    assert.ok(overlapX <= 0 || overlapY <= 0, "rotated header text does not overlap body row text");
  }

  await page.getByText(label, { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" revised");
  const editedLabel = `${label} revised`;
  const afterLabel = source.replace(label, editedLabel);
  await waitForSource(page, afterLabel);
  await page.keyboard.press("Control+z");
  await waitForSource(page, source);

  await page.getByText("120", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("0");
  const afterCell = source.replace("[120]", "[1200]");
  await waitForSource(page, afterCell);
  await page.keyboard.press("Control+z");
  await waitForSource(page, source);
}
