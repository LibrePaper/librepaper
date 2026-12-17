import assert from "node:assert/strict";

const original = `Before stays.

+---------------------+----------+
| Property            | Earth    |
+=============+=======+==========+
|             | min   | -89.2 °C |
| Temperature +-------+----------+
| 1961-1990   | mean  | 14 °C    |
|             +-------+----------+
|             | max   | 56.7 °C  |
+-------------+-------+----------+

After stays.
`;

/** Standalone V2: source order differs from visual order in the spanning body cell. */
export async function checkV2GridSpans(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const table = page.locator(".pmv2-content table");
  const sourceIs = async expected => {
    assert.equal(await page.evaluate(() => window.pmV2Demo.source), expected);
    const widths = text => text.split("\n").filter(line => /^[+|]/.test(line)).map(line => [...line].length);
    assert.deepEqual(widths(expected), widths(original), "native grid columns and rule widths stay exact");
  };
  const spansAreVisible = async () => {
    await table.waitFor({ state: "visible" });
    const header = table.locator('td[colspan="2"]');
    assert.equal(await header.textContent(), "Property");
    const body = table.locator('td[rowspan="3"]');
    assert.equal(await body.count(), 1);
    assert.equal((await body.textContent()).includes("Temperature"), true);
    assert.equal((await body.boundingBox()).height > (await table.locator("tr").nth(2).boundingBox()).height, true,
      "rowspan renders across multiple real rows");
    assert.equal(await table.locator("tr").count(), 4);
    assert.equal(await table.locator("tr").nth(2).locator("td").count(), 2, "covered placeholders do not render duplicate cells");
    const edges = await table.evaluate(element => {
      const cells = [...element.querySelectorAll("td")];
      const bounds = predicate => {
        const cell = cells.find(cell => predicate(cell.textContent.trim()));
        if (!cell) return null;
        const rect = cell.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      };
      return { property: bounds(text => text === "Property"), earth: bounds(text => text === "Earth"),
        merged: bounds(text => text.includes("Temperature")), minimum: bounds(text => /^minX?$/.test(text)),
        mean: bounds(text => /^meanY?$/.test(text)), maximum: bounds(text => text === "max") };
    });
    assert.equal(Object.values(edges).every(Boolean), true, "all neighbouring cell boundaries are measurable");
    const aligned = (a, b, label) => assert.ok(Math.abs(a - b) <= 1, `${label}: cell edges align within one CSS pixel`);
    aligned(edges.property.left, edges.merged.left, "header and rowspan left edge");
    aligned(edges.property.right, edges.earth.left, "colspan ends at the next header");
    for (const [name, cell] of [["minimum", edges.minimum], ["mean", edges.mean], ["maximum", edges.maximum]]) {
      aligned(edges.merged.right, cell.left, `rowspan and ${name} column`);
      aligned(cell.right, edges.earth.left, `${name} and final column`);
    }
    aligned(edges.merged.top, edges.minimum.top, "rowspan starts on its first row");
    aligned(edges.merged.bottom, edges.maximum.bottom, "rowspan ends on its last row");
  };
  const caret = async (text, offset = text.length) => {
    const point = await page.evaluate(({ text, offset }) => {
      const view = window.pmV2Demo.editor.view;
      let position = null;
      view.state.doc.descendants((node, at) => { if (position == null && node.isText && node.text === text) position = at + offset; });
      if (position == null) return null;
      const box = view.coordsAtPos(position); return { x: box.left, y: (box.top + box.bottom) / 2 };
    }, { text, offset });
    assert.ok(point);
    await page.mouse.click(point.x, point.y);
  };
  for (const format of ["markdown", "quarto"]) {
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source: original });
    await spansAreVisible();
    // min occurs first in native bytes, but Temperature precedes it visually.
    await caret("min");
    await page.keyboard.type("X");
    const minimum = original.replace("min   |", "minX  |");
    await sourceIs(minimum);
    await caret("Temperature");
    await page.keyboard.type("X");
    const merged = minimum.replace("Temperature +", "TemperatureX+");
    await sourceIs(merged);
    await spansAreVisible();
    await caret("mean");
    await page.keyboard.type("Y");
    const neighboring = merged.replace("mean  |", "meanY |");
    await sourceIs(neighboring);
    await spansAreVisible();
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(merged);
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(minimum);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(merged);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await sourceIs(neighboring);
    // Reopening must recover the same native spans rather than retain old owners.
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source: neighboring });
    await spansAreVisible();
    await sourceIs(neighboring);
    await caret("1961-1990");
    await page.keyboard.type("s");
    const reopened = neighboring.replace("1961-1990   |", "1961-1990s  |");
    await sourceIs(reopened);
    await caret("After stays.", 5);
    await page.keyboard.type("Z");
    await sourceIs(reopened.replace("After", "AfterZ"));
    await spansAreVisible();
  }
}
