import assert from "node:assert/strict";

/**
 * Exercise review tracking against an already-open, signed-in Reader.
 * The document is expected to contain two paragraphs and Visual mode to be on.
 */
export async function checkReaderTracking(page, format, second = "Edited: A second paragraph.") {
  assert.ok(["latex", "typst", "markdown", "quarto", "html", "org"].includes(format), `Unexpected format: ${format}`);

  const changesButton = page.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
  await changesButton.click();
  const trackingToggle = page.locator(".tracking-toggle").first();
  await trackingToggle.waitFor({ state: "visible" });
  await trackingToggle.click();
  const trackingStatus = page.locator("[data-pm-tracking-status]");
  await trackingStatus.waitFor({ state: "visible" });

  const paper = page.locator(format === "quarto" ? ".pm-paper .pmv2-content" : ".pm-paper .compiler-visual[aria-readonly=false]");
  // The gap review leaves a duplicate after the second paragraph. Anchor to
  // the original position so the duplicate cannot satisfy the reject check.
  const firstParagraph = paper.locator("p").filter({ hasText: "The first paragraph." }).first();
  const before = await page.locator(".pm-paper").evaluate(node => node.visualEditor.getSource());
  await firstParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More");
  const firstInsertion = page.locator(".change-row .insertion").filter({ hasText: "More" }).first();
  await firstInsertion.waitFor({ state: "visible" });

  assert.match(await trackingStatus.textContent(), /Tracking changes/);

  // Changes remain tracked and visible while the review UI is open.
  await firstParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Again");
  await firstParagraph.filter({ hasText: "More Again" }).waitFor();

  await firstInsertion.waitFor({ state: "visible" });
  const firstRow = page.locator(".change-row").filter({ has: page.locator(".insertion").filter({ hasText: "Again" }) }).first();
  await firstRow.locator(".row-main").click();
  await firstRow.locator(".row-action.reject").click();
  await firstParagraph.filter({ hasText: /^The first paragraph\.$/ }).waitFor();

  await page.waitForFunction(expected => document.querySelector(".pm-paper")?.visualEditor?.getSource() === expected, before);

  // Accept a separate tracked edit and confirm the proposed wording remains.
  const secondParagraph = paper.locator("p").filter({ hasText: second });
  await secondParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Accepted");
  // Clicking a highlighted passage opens its thread in the collaboration panel.
  if (await changesButton.getAttribute("aria-expanded") !== "true") await changesButton.click();
  const secondRow = page.locator(".change-row").filter({ has: page.locator(".insertion").filter({ hasText: "Accepted" }) }).first();
  await secondRow.waitFor({ state: "visible" });
  await secondRow.locator(".row-main").click();
  await secondRow.locator(".row-action.accept").click();
  await secondRow.waitFor({ state: "detached" });
  await firstParagraph.filter({ hasText: /^The first paragraph\.$/ }).waitFor();
  await paper.getByText(second + " Accepted", { exact: true }).waitFor();
}
