import assert from "node:assert/strict";

export async function checkV2Task(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const source = "- [ ] Draft **notes**\n  - [X] Nested";
  await page.evaluate(value => window.pmV2Demo.mount("quarto", value), source);
  const boxes = page.locator(".pmv2-task-box");
  const box = boxes.first();
  assert.equal(await boxes.count(), 2);
  const sourceIs = expected => page.waitForFunction(value => window.pmV2Demo.source === value, expected);
  await box.click();
  await sourceIs(source.replace("[ ]", "[x]"));
  await box.focus();
  await page.keyboard.press("Space");
  await sourceIs(source.replace("[ ]", "[/]"));
  assert.ok(await box.evaluate(button => button === button.ownerDocument.activeElement));
  await page.keyboard.press("Enter");
  await sourceIs(source.replace("[ ]", "[-]"));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.locator(".pmv2-content").focus();
  await page.keyboard.press(`${modifier}+z`);
  await sourceIs(source.replace("[ ]", "[/]"));
}
