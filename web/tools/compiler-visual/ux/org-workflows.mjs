import assert from "node:assert/strict";

const cases = [];
export default cases;

const edit = async ({ select, type }, before, after, occurrence = 0) => {
  await select(before, 0, before.length, occurrence);
  await type(after);
};

const visible = async ({ paper, preview }, text) => {
  await Promise.all([paper, preview].map(pane =>
    pane.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: 9000 })));
};

async function overlay({ page }, control, before, after) {
  await control.click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  const field = dialog.locator("textarea");
  assert.equal(await field.inputValue(), before);
  await field.fill(after);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
}

cases.push({
  id: "workflow-org-nested-formatting",
  format: "org",
  body: "A *bold /nested/* note.",
  expected: "A *bold /careful/* note.",
  async run(ctx) {
    await edit(ctx, "nested", "careful");
    await visible(ctx, "careful");
  },
});

cases.push({
  id: "workflow-org-equation",
  format: "org",
  body: "The estimate is $n$ samples.",
  expected: "The estimate is $k$ samples.",
  async run(ctx) {
    await overlay(ctx, ctx.paper.locator("[data-rich], .pmv2-rendered-math").first(), "$n$", "$k$");
    await visible(ctx, "k");
  },
});

cases.push({
  id: "workflow-org-link",
  format: "org",
  body: "Read [[https://example.org/guide][Field guide]] today.",
  expected: "Read [[https://example.org/guide][Field manual]] today.",
  async run(ctx) {
    await overlay(ctx, ctx.paper.locator(".pmv2-link-source").first(),
      "[[https://example.org/guide][Field guide]]",
      "[[https://example.org/guide][Field manual]]");
    await visible(ctx, "Field manual");
  },
});

cases.push({
  id: "journey-org-link-direct-typing",
  format: "org",
  body: "Read [[https://example.org/guide][Field guide]] today.",
  expected: "Read [[https://example.org/guide][Field manual]] today.",
  async run(ctx) {
    await edit(ctx, "Field guide", "Field manual");
    await visible(ctx, "Field manual");
  },
});

cases.push({
  id: "journey-org-list",
  format: "org",
  body: "- Check tide\n- Log wind",
  expected: "- Check tide\n- Log current",
  async run(ctx) {
    await edit(ctx, "Log wind", "Log current");
    await visible(ctx, "Log current");
  },
});

cases.push({
  id: "journey-org-undo-redo",
  format: "org",
  body: "The draft report is ready.",
  expected: "The final report is ready.",
  async run(ctx) {
    await edit(ctx, "draft", "final");
    await ctx.key("Control+z");
    await visible(ctx, "draft");
    await ctx.key("Control+Shift+z");
    await visible(ctx, "final");
  },
});

cases.push({
  id: "journey-org-table",
  format: "org",
  body: "| Region | Count |\n|-\n| North | 7 |\n| South | 4 |",
  expected: "| Region | Count |\n|-\n| North | 8 |\n| South | 4 |",
  async run(ctx) {
    await edit(ctx, "7", "8");
    await visible(ctx, "8");
  },
});

cases.push({
  id: "journey-org-clipboard",
  format: "org",
  body: "Keep this sentence.\n\nArchive stays intact.",
  expected: "Keep this revised sentence.\n\nArchive stays intact.",
  async run({ paper, select }) {
    await select("this");
    const handled = await paper.evaluate((element, value) => {
      const data = new DataTransfer();
      data.setData("text/plain", value);
      return !element.dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true, cancelable: true, clipboardData: data,
      }));
    }, "this revised");
    assert.ok(handled, "Org Visual must handle plain-text clipboard insertion");
  },
});
