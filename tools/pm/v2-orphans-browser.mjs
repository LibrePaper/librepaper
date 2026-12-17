import assert from "node:assert/strict";

/** Signed-in Reader fixture from visual-review-browser: two paragraphs, Visual on. */
export async function checkV2Orphans(page) {
  // The launcher must navigate with ?visual=v2 before mounting Reader.
  const surface = page.locator(".pm-paper .pmv2-content");
  await surface.waitFor({ state: "visible" });
  const source = () => page.locator(".cm-content").evaluate(node => node.textContent);
  const original = await source();
  const active = async () => assert.equal(await surface.count(), 1, "orphan review must retain V2");
  const first = "The first paragraph.", second = "A second paragraph.";
  const select = async text => {
    await surface.locator("p").filter({ hasText: text }).first().selectText();
    await page.waitForFunction(text => document.getSelection()?.toString().trim() === text, text);
  };
  const makeThread = async (passage, text) => {
    await select(passage);
    await page.locator('.pm-app-annotation-tools button[aria-label="Comment"]').click();
    await page.locator("#composer").getByRole("textbox", { name: "Comment" }).fill(text);
    await page.locator("#composer button[data-send]").click();
    const card = page.locator(".comments-panel article.comment-card").filter({ hasText: text }).first();
    await card.waitFor({ state: "visible" });
    return card;
  };
  const orphan = await makeThread(first, "V2 orphan thread");
  const mapped = await makeThread(second, "V2 mapped thread");
  await select(first);
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => ![...document.querySelectorAll(".pmv2-content [data-review-comment]")]
    .some(node => node.textContent.includes("The first paragraph.")));
  await active();
  assert.equal(await source(), original.replace(first, ""));
  await orphan.waitFor({ state: "visible" });
  // An orphan remains a sidebar record; it must never land on surviving prose.
  await page.waitForFunction(() => [...document.querySelectorAll(".comments-panel article.comment-card")]
    .some(card => card.textContent.includes("V2 orphan thread") &&
      ![...card.querySelectorAll("button")].some(button => button.getAttribute("aria-label") === "Show in document" || button.textContent.trim() === "Show in document")));
  assert.equal(await orphan.getByRole("button", { name: "Show in document" }).count(), 0);
  await orphan.getByRole("button", { name: "Reply", exact: true }).click();
  await orphan.getByRole("textbox", { name: "Reply" }).fill("Still reachable after deletion");
  await orphan.getByRole("textbox", { name: "Reply" }).press("Enter");
  await orphan.getByText("Still reachable after deletion", { exact: true }).waitFor({ state: "visible" });
  await mapped.getByRole("button", { name: "Show in document" }).click();
  await surface.locator("[data-review-comment].pm-review-selected").filter({ hasText: second }).waitFor({ state: "visible" });
  assert.equal(await surface.locator("[data-review-comment]").allTextContents().then(parts => parts.join("")), second);
  await page.locator("button[aria-label='Changes'],button[data-tip='Changes']").first().click();
  await page.locator(".tracking-toggle").first().waitFor({ state: "visible" });
  await page.locator(".tracking-toggle").first().click();
  await select(second);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("X");
  await page.waitForFunction(() => [...document.querySelectorAll(".pmv2-content p")].some(node => node.textContent === "A second paragraph.X"));
  await active();
  await page.locator(".change-row .insertion").filter({ hasText: "X" }).first().waitFor({ state: "visible" });
  await surface.locator(".pm-review-added").filter({ hasText: "X" }).first().waitFor({ state: "visible" });
  assert.equal(await source(), original.replace(first, "").replace(second, second + "X"));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  await page.keyboard.press(`${modifier}+z`);
  await page.waitForFunction(() => [...document.querySelectorAll(".pmv2-content p")].some(node => node.textContent === "A second paragraph."));
  assert.equal(await source(), original.replace(first, ""));
  await active();
}
