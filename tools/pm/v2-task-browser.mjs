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

export async function checkTutorialTaskEnter(page, paper, source, format, { placeCaret, readSource, modifier }) {
  const lastText = format === "org"
    ? "Leave a comment on this paragraph"
    : "Leave a comment on the paragraph above the checklist";
  const at = source.indexOf(lastText) + lastText.length;
  assert.equal(source.slice(at - lastText.length, at + 1), lastText + "\n", format);
  const prefix = format === "latex" ? "  \\item{} [ ] " : "- [ ] ";
  const insertedText = "Try another edit";
  const empty = source.slice(0, at) + "\n" + prefix + source.slice(at);
  const filled = source.slice(0, at) + "\n" + prefix + insertedText + source.slice(at);
  const boxes = paper.locator(".pmv2-task-box");

  assert.equal(await placeCaret(lastText, at), true, `${format}: caret at the end of the last task`);
  await page.keyboard.press("Enter");
  const fifth = boxes.nth(4);
  await fifth.waitFor({ state: "visible" });
  assert.equal(await boxes.count(), 5, `${format}: Enter creates exactly one checkbox`);
  assert.equal(await fifth.textContent(), "☐", `${format}: the new checkbox is unchecked`);
  assert.equal(await readSource(), empty, `${format}: native bytes after Enter`);

  await page.keyboard.insertText(insertedText);
  await paper.getByText(insertedText, { exact: false }).waitFor({ state: "visible" });
  assert.equal(await readSource(), filled, `${format}: native bytes after typing`);

  await page.keyboard.press(`${modifier}+z`);
  const undone = await readSource();
  // The app can group consecutive edits. The standalone demo records each one.
  if (undone !== source) {
    assert.equal(undone, empty, `${format}: undo removes the typed words`);
    await page.keyboard.press(`${modifier}+z`);
  }
  await fifth.waitFor({ state: "detached" });
  assert.equal(await boxes.count(), 4, `${format}: undo restores the four original tasks`);
  assert.equal(await readSource(), source, `${format}: undo restores the complete native source`);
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
    await checkTutorialTaskEnter(page, paper, tutorial, format, {
      placeCaret: (_, at) => page.evaluate(at => window.pmV2Demo.editor.selectSource(at), at),
      readSource: () => page.evaluate(() => window.pmV2Demo.source),
      modifier,
    });
  }
}
