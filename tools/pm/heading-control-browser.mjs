/** Open and choose a native block style from the V2 toolbar's heading menu. */
export function headingControl(page) {
  return page.locator('.pm-heading-control:visible[aria-label="Block style"]');
}

export async function chooseBlockStyle(page, style) {
  const control = headingControl(page);
  await control.click();
  await page.locator(`.explorer-menu:visible [role="menuitem"][data-block-style="${style}"]:visible`).click();
  return control;
}
