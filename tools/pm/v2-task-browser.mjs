import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

export function readTaskTutorial(format, extension) {
  return readFile(new URL(`../../docs/examples/tutorial-${format}/librepaper.${extension}`, import.meta.url), "utf8");
}

export async function tutorialTaskBox(paper, source, format) {
  const boxes = paper.locator(".pmv2-task-box");
  await boxes.nth(3).waitFor({ state: "visible" });
  assert.equal(await boxes.count(), 4, `${format}: tutorial task count`);
  const offsets = await boxes.evaluateAll(buttons => buttons.map(button => Number(button.dataset.taskBox)));
  assert.match(source.slice(offsets[0] - 1, offsets[0] + 2), /^\[[xX]\]$/, `${format}: first task is done`);
  const offset = offsets[1];
  assert.equal(source.slice(offset - 1, offset + 2), "[ ]", `${format}: second task is open`);
  return {
    box: boxes.nth(1),
    withState: state => source.slice(0, offset) + state + source.slice(offset + 1),
  };
}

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

  const paper = page.locator(".pmv2-content");
  for (const [format, extension] of [["markdown", "md"], ["quarto", "qmd"], ["latex", "tex"], ["typst", "typ"]]) {
    const tutorial = await readTaskTutorial(format, extension);
    await page.evaluate(({ format, tutorial }) => window.pmV2Demo.mount(format, tutorial), { format, tutorial });
    const { box, withState } = await tutorialTaskBox(paper, tutorial, format);
    await box.click();
    await sourceIs(withState("x"));
    await paper.focus();
    await page.keyboard.press(`${modifier}+z`);
    await sourceIs(tutorial);
  }
}
