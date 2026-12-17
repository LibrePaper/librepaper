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

export async function checkStructure(page, format, source, variant = "custom", v2 = false) {
  const visual = page.getByRole("switch", { name: "Visual mode" });
  assert.equal(await visual.getAttribute("aria-checked"), "true", `${format}: starts in Visual mode`);
  const selector = v2 ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror";
  const paper = page.locator(selector);
  await paper.waitFor({ state: "visible" });
  let expected = source;

  // Demote the current section heading using the real formatting toolbar.
  const heading = paper.locator("h1,h2,h3").filter({ hasText: "Identification" }).first();
  await heading.click();
  const level = page.locator(".pm-app-toolbar select").first();
  await level.selectOption("h2");
  expected = expected.replace(format === "latex" ? "\\section{Identification}" : "= Identification", format === "latex" ? "\\subsection{Identification}" : "== Identification");

  // Replace only the emphasized word while retaining its mark delimiters.
  await replaceText(page, selector, "average", "mean");
  expected = expected.replace("average", "mean");

  // Add a word after the hard-wrapped continuation without joining lines.
  await replaceText(page, selector, "using", "again using");
  expected = expected.replace("using", "again using");

  if (v2 && format === "typst" && variant !== "builtin") {
    // User-defined calls stay protected. Their exact native object is editable in its dialog.
    await paper.locator(".pmv2-opaque").filter({ hasText: "#assumption[Independence]" }).click();
    const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
    await dialog.waitFor({ state: "visible" });
    const original = await input.inputValue();
    assert.ok(original.includes("  + Units are independent.\n  + Treatment is random."), "Typst custom object retains its nested list");
    const revised = original.replace("[Independence]", "[Exogeneity]").replace("observed", "measured")
      .replace("  + Treatment is random.\n]", "  + Treatment is random.\n  + Units have positive probability.\n  Next.\n]");
    await input.fill(revised);
    await dialog.locator('[data-pmv2-object="apply"]').click();
    await dialog.waitFor({ state: "hidden" });
    expected = expected.replace(original, revised);
    assert.equal(await page.locator(".pm-app-recovery").count(), 0, `${format}: writing session has no recovery draft`);
    return expected;
  }
  const custom = variant !== "builtin";
  if (v2 && format === "latex" && custom) {
    // The theorem's native optional title is not a V2 prose field.
    await visual.click();
    await page.locator(".cm-content").waitFor({ state: "visible" });
    await replaceText(page, ".cm-content", "Independence", "Exogeneity");
    expected = expected.replace("[Independence]", "[Exogeneity]");
    await visual.click();
    await paper.waitFor({ state: "visible" });
  } else if (custom) {
    const title = page.locator(".pm-container-title").first();
    await title.fill("Exogeneity");
    expected = expected.replace("[Independence]", "[Exogeneity]");
  } else {
    await replaceText(page, selector, "Independence", "Exogeneity");
    expected = expected.replace("Independence", "Exogeneity");
  }

  // Change the prose word while keeping the math atom intact.
  await replaceText(page, selector, "observed", "measured");
  expected = expected.replace("observed", "measured");

  // Add an item, then exit the list and continue with prose.
  const secondItem = paper.locator(v2 ? "p[data-kind=item]" : "li").filter({ hasText: "Treatment is random." }).last();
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
