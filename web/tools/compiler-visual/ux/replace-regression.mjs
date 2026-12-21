export default [{
  id: "visual-replace-current",
  format: "markdown",
  body: "Alpha Beta Beta.\n",
  expected: "Alpha Gamma Beta.\n",
  run: async ({ page, key }) => {
    await page.locator(".compiler-visual:visible").click();
    await key("Control+Alt+f");
    const search = page.locator("[data-pm-search]:visible");
    await search.fill("Beta");
    const replacement = page.locator("[data-pm-replace]:visible");
    await replacement.fill("Gamma");
    await page.locator("[data-pm-replace-current]:visible").click();
  },
}];
