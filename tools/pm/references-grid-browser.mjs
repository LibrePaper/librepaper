import assert from "node:assert/strict";

const waitSource = (page, source) => page.waitForFunction(value => window.currentText() === value, source);
const row = (left, right) => `| ${left.padEnd(15)}| ${right.padEnd(15)}|`;
const grid = (left = "Left", right = "Right", a = "a", b = "b") => [
  "+----------------+----------------+", row(left, right),
  "+:===============+===============:+", row(a, b), "+----------------+----------------+",
].join("\n");

/** Real browser selections, typing and undo across reference and table ownership. */
export async function checkReferencesGrid(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    await waitSource(page, source);
  };
  const undo = async expected => {
    await page.keyboard.press("Control+z");
    await waitSource(page, expected);
  };
  const sourceIs = async expected => {
    await waitSource(page, expected);
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };

  const reference = "# Results\n\nThe numbers are in [Results] above.\n\nAfter stays.\n";
  await mount("markdown", reference);
  await editor.locator("h1").filter({ hasText: /^Results$/ }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" revised");
  const renamed = reference.replace("# Results", "# Results revised");
  await sourceIs(renamed);
  // The old heading name no longer resolves; its exact source is ordinary text.
  await page.waitForFunction(() => Array.from(document.querySelectorAll(".pm-paper .ProseMirror p"))
    .some(node => node.textContent === "The numbers are in [Results] above."));
  await undo(reference);
  await editor.locator("p").filter({ hasText: /^The numbers are in / }).click();
  await page.keyboard.press("Home");
  for (let index = 0; index < "The numbers are in ".length; index++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("x");
  await sourceIs(reference.replace("[Results]", "x[Results]"));
  await undo(reference);
  await editor.locator("p").filter({ hasText: /^The numbers are in / }).click();
  await page.keyboard.press("End");
  for (let index = 0; index < " above.".length; index++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("y");
  await sourceIs(reference.replace("[Results]", "[Results]y"));
  await undo(reference);

  const paper = table => `Before stays.\n\n${table}\n\nAfter stays.\n`;
  const original = paper(grid());
  await mount("markdown", original);
  for (const [cellText, typed, expected] of [
    ["Left", "X", paper(grid("LeftX"))],
    ["Right", "Y", paper(grid("Left", "RightY"))],
    ["a", "q", paper(grid("Left", "Right", "aq"))],
    ["b", "z", paper(grid("Left", "Right", "a", "bz"))],
  ]) {
    await editor.locator("th, td").filter({ hasText: new RegExp(`^${cellText}$`) }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(typed);
    await sourceIs(expected);
    await undo(original);
  }

  const typst = "- a\n\nText\n\n+ b";
  await mount("typst", typst);
  await editor.locator("p").filter({ hasText: /^Text$/ }).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Backspace");
  const empty = typst.replace("Text", "");
  await sourceIs(empty);
  await editor.locator("p").filter({ hasText: /^a$/ }).click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  await sourceIs(empty.replace("- a", "- a!"));
  await editor.locator("p").filter({ hasText: /^$/ }).click();
  // Keep refilling separate from the preceding typing in source history.
  await page.waitForTimeout(1100);
  await page.keyboard.type("Refilled");
  const refilled = typst.replace("- a", "- a!").replace("Text", "Refilled");
  await sourceIs(refilled);
  await undo(empty.replace("- a", "- a!"));
  await mount("typst", refilled);
  await sourceIs(refilled);
}
