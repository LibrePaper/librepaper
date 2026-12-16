import assert from "node:assert/strict";

/**
 * Exercise clean view against an already-open, signed-in Reader.
 * The document is expected to contain two paragraphs and Visual mode to be on.
 */
export async function checkReaderTracking(page, format) {
  assert.ok(["latex", "typst", "markdown", "quarto"].includes(format), `Unexpected format: ${format}`);

  const changesButton = page.locator("button[aria-label='Changes'],button[data-tip='Changes']").first();
  await changesButton.click();
  const trackingToggle = page.locator(".tracking-toggle").first();
  await trackingToggle.waitFor({ state: "visible" });
  await trackingToggle.click();
  const trackingStatus = page.locator("[data-pm-tracking-status]");
  await trackingStatus.waitFor({ state: "visible" });

  const firstParagraph = page.locator(".pm-paper .ProseMirror p").first();
  await firstParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More");
  const firstInsertion = page.locator(".change-row .insertion").filter({ hasText: "More" }).first();
  await firstInsertion.waitFor({ state: "visible" });

  const cleanToggle = page.locator("[data-pm-clean-view]");
  const paper = page.locator(".pm-paper");
  const before = await paper.boundingBox();
  assert.ok(before);
  await cleanToggle.click();
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll(".change-row")];
    return rows.length > 0 && rows.every(row => getComputedStyle(row).visibility === "hidden");
  });
  const filesRail = page.locator("button[aria-controls='sidebar-panel-files']");
  await filesRail.waitFor({ state: "visible" });
  assert.match(await trackingStatus.textContent(), /Tracking changes/);
  const duringClean = await paper.boundingBox();
  assert.ok(duringClean);
  assert.ok(Math.abs(duringClean.x - before.x) < 1, "Clean view shifted the paper horizontally");
  assert.ok(Math.abs(duringClean.width - before.width) < 1, "Clean view changed the paper width");

  // Changes remain tracked while the review UI is concealed.
  await firstParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Again");
  await page.waitForFunction(() => {
    const paragraph = document.querySelector(".pm-paper .ProseMirror p");
    return paragraph?.textContent?.includes("More Again");
  });

  await cleanToggle.click();
  await page.locator(".change-row").first().waitFor({ state: "visible" });
  const firstRow = page.locator(".change-row").filter({ has: page.locator(".insertion").filter({ hasText: "Again" }) }).first();
  await firstRow.locator(".row-main").click();
  await firstRow.locator(".row-action.reject").click();
  await page.waitForFunction(() => document.querySelector(".pm-paper .ProseMirror p")?.textContent === "The first paragraph.");

  // Accept a separate tracked edit and confirm the proposed wording remains.
  const secondParagraph = page.locator(".pm-paper .ProseMirror p").nth(1);
  await secondParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Accepted");
  // Clicking a highlighted passage opens its thread in the collaboration panel.
  if (await changesButton.getAttribute("aria-expanded") !== "true") await changesButton.click();
  const secondRow = page.locator(".change-row").filter({ has: page.locator(".insertion").filter({ hasText: "Accepted" }) }).first();
  await secondRow.waitFor({ state: "visible" });
  await secondRow.locator(".row-main").click();
  await secondRow.locator(".row-action.accept").click();
  await page.waitForFunction(() => {
    const paragraphs = [...document.querySelectorAll(".pm-paper .ProseMirror p")];
    return paragraphs[0]?.textContent === "The first paragraph." && paragraphs[1]?.textContent === "Edited: A second paragraph. Accepted";
  });
}
