import assert from "node:assert/strict";

async function replaceText(page, container, text, replacement) {
  await page.evaluate(({ selector, text }) => {
    const root = document.querySelector(selector);
    root.focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const start = node.nodeValue.indexOf(text);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`Could not locate ${text}`);
  }, { selector: container, text });
  await page.waitForFunction(text => getSelection().toString() === text, text);
  await page.keyboard.type(replacement);
}

export async function checkStructure(page, format, source, variant = "custom") {
  const visual = page.getByRole("switch", { name: "Visual mode" });
  assert.equal(await visual.getAttribute("aria-checked"), "true", `${format}: starts in Visual mode`);
  const paper = page.locator(".pm-paper .ProseMirror");
  await paper.waitFor({ state: "visible" });
  let expected = source;

  // Demote the current section heading using the real formatting toolbar.
  const heading = paper.locator("h1,h2,h3").filter({ hasText: "Identification" }).first();
  await heading.click();
  const level = page.locator(".pm-app-toolbar select").first();
  await level.selectOption("h2");
  expected = expected.replace(format === "latex" ? "\\section{Identification}" : "= Identification", format === "latex" ? "\\subsection{Identification}" : "== Identification");

  // Replace only the emphasized word while retaining its mark delimiters.
  await replaceText(page, ".pm-paper .ProseMirror", "average", "mean");
  expected = expected.replace("average", "mean");

  // Add a word after the hard-wrapped continuation without joining lines.
  await replaceText(page, ".pm-paper .ProseMirror", "using", "again using");
  expected = expected.replace("using", "again using");

  const custom = variant !== "builtin";
  if (custom) {
    const title = page.locator(".pm-container-title").first();
    await title.fill("Exogeneity");
    expected = expected.replace("[Independence]", "[Exogeneity]");
  } else {
    await replaceText(page, ".pm-paper .ProseMirror", "Independence", "Exogeneity");
    expected = expected.replace("Independence", "Exogeneity");
  }

  // Change the prose word while keeping the math atom intact.
  await replaceText(page, ".pm-paper .ProseMirror", "observed", "measured");
  expected = expected.replace("observed", "measured");

  // Add an item, then exit the list and continue with prose.
  const secondItem = paper.locator("li").filter({ hasText: "Treatment is random." }).last();
  await secondItem.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Units have positive probability.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Next.");
  if (format === "latex") {
    expected = expected.replace("\\item Treatment is random.\n\\end{enumerate}", "\\item Treatment is random.\n\\item Units have positive probability.\n\\end{enumerate}\nNext.");
  } else {
    expected = expected.replace("  + Treatment is random.\n]", "  + Treatment is random.\n  + Units have positive probability.\n  Next.\n]");
  }
  assert.equal(await page.locator(".pm-app-recovery").count(), 0, `${format}: writing session has no recovery draft`);
  return expected;
}
