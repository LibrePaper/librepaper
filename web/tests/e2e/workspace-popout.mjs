// Exercise the preview pop-out against a real signed-in Markdown Reader.
// Requires a built server binary, Chromium, and a disposable PostgreSQL URL.
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { deploymentBinary, startDeployment, until } from "../helpers/deployment.mjs";

const binary = process.argv[2] || deploymentBinary();
let deployment;
let browser;

try {
  deployment = await startDeployment({ label: "workspace_popout", binary, handle: "popout-reader", name: "Popout Reader" });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}`);

  const project = await deployment.publish({
    title: "Preview pop-out baseline",
    source_format: "markdown",
    source: "# Pop-out baseline\n\nThe preview follows edits made in the source pane.\n",
  });
  const chromiumPath = process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim();
  browser = await chromium.launch({ executablePath: chromiumPath, headless: true, args: ["--ignore-certificate-errors"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, ignoreHTTPSErrors: true });
  await context.addCookies([{
    name: "librepaper_session",
    value: deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
    url: deployment.browserBase,
  }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(new URL(`/docs/${project.slug}`, deployment.browserBase).href);
  await page.locator(".cm-content").waitFor({ state: "visible", timeout: 60000 });
  const preview = page.locator('iframe[title="Document"]');
  await preview.waitFor({ state: "visible", timeout: 60000 });
  await until("initial Markdown preview", async () => (await preview.contentFrame().locator("body").innerText())?.includes("The preview follows edits"), 60000);

  const detachedPromise = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open preview in a new window" }).click();
  const detached = await detachedPromise;
  await detached.waitForLoadState("domcontentloaded");
  await until("detached preview content", async () => {
    const frame = detached.locator('iframe[title="Document"]');
    return (await frame.contentFrame().locator("body").innerText())?.includes("The preview follows edits");
  }, 60000);
  // The page keeps its own preview loaded, off the screen and out of reach.
  await until("the page's preview set aside", () => preview.evaluate((frame) =>
    frame.getBoundingClientRect().right <= 0 && Boolean(frame.closest("[inert]"))));

  const changed = "The detached preview follows the newest source edit.";
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(`# Pop-out baseline\n\n${changed}\n`);
  await until("detached preview updates from source", async () => {
    const frame = detached.locator('iframe[title="Document"]');
    return (await frame.contentFrame().locator("body").innerText())?.includes(changed);
  }, 60000);

  await detached.close();
  await until("split layout restored", async () => {
    const source = page.locator(".editorpane");
    const document = page.locator("#reader-document");
    if (!(await source.isVisible()) || !(await document.isVisible())) return false;
    if (await document.evaluate((pane) => Boolean(pane.closest("[inert]")))) return false;
    const [sourceBox, documentBox] = await Promise.all([source.boundingBox(), document.boundingBox()]);
    return sourceBox && documentBox && Math.abs(sourceBox.y - documentBox.y) < 1
      && sourceBox.x + sourceBox.width <= documentBox.x + 1
      && documentBox.x + documentBox.width <= 1440;
  }, 60000);

  await until("latest edit in restored preview", async () =>
    (await preview.contentFrame().locator("body").innerText()).includes(changed), 60000);
  await context.close();
  console.log("workspace-popout: detached preview updated and split layout restored");
} finally {
  await browser?.close();
  await deployment?.stop();
}
