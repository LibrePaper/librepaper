// Opt-in, repeatable Reader layout baseline. Set LIBREPAPER_LAYOUT_OUTPUT to
// save desktop and phone screenshots. Requires the built server, Chromium,
// and LIBREPAPER_TEST_POSTGRES_URL (through startDeployment).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, removeTemporary, until } from "../helpers/browser-driver.mjs";
import { deploymentBinary, startDeployment } from "../helpers/deployment.mjs";

const output = process.env.LIBREPAPER_LAYOUT_OUTPUT;
let deployment;
let tab;
const profile = mkdtempSync(join(tmpdir(), "librepaper-workspace-layout-"));

function screenshot() {
  return tab.command("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }).then(result => Buffer.from(result.data, "base64"));
}

async function settle() {
  await until("Reader fonts and layout", () => tab.evaluate(`document.fonts.status === "loaded"
    && document.querySelector(".cm-content")
    && !document.querySelector("#reader-document .cover, #reader-document .render-line")
    && !!document.querySelector("main.reader")`), 60000);
  await tab.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  await tab.evaluate(`(() => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
    document.head.append(style);
  })()`);
}

async function captureStable(name) {
  await settle();
  const first = await screenshot();
  await tab.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const second = await screenshot();
  assert.ok(first.equals(second), `${name} screenshot is stable after fonts and animations settle`);
  if (output) writeFileSync(join(output, `${name}.png`), first);
}

try {
  deployment = await startDeployment({ label: "workspace_layout", binary: process.argv[2] || deploymentBinary(), handle: "layout-reader", name: "Layout Reader" });
  if (!deployment || deployment.unavailable) throw new Error(deployment?.unavailable || "librepaper binary unavailable");
  const project = await deployment.publish({
    title: "Reader workspace layout",
    source_format: "markdown",
    source: "# Layout baseline\n\nA paragraph for source focus and selection checks.\n\nA second paragraph keeps the page content representative.\n",
  });
  tab = await browser("chromium", join(profile, "profile"), 9000 + Math.floor(Math.random() * 1000));
  await tab.resize(1440, 1000);
  await tab.setCookie("librepaper_session", deployment.cookie.slice(deployment.cookie.indexOf("=") + 1), deployment.browserBase);
  await tab.navigate(new URL(`/docs/${project.slug}`, deployment.browserBase).href);
  await until("Markdown source editor", () => tab.evaluate('Boolean(document.querySelector(".cm-content"))'), 60000);
  await until("reader collaboration state", () => tab.evaluate('Boolean(document.querySelector("main.reader"))'), 60000);

  await until("Markdown preview rendered", async () => (await tab.text()).includes("A second paragraph"), 60000);
  if (output) mkdirSync(output, { recursive: true });
  await tab.evaluate(`(() => {
    const editor = document.querySelector(".cm-content");
    editor.focus();
    const text = editor.querySelector(".cm-line");
    const range = document.createRange();
    range.selectNodeContents(text);
    range.collapse(false);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  })()`);
  const focus = await tab.evaluate(`({ focused: document.activeElement?.classList.contains("cm-content"), selected: getSelection()?.toString() })`);
  assert.equal(focus.focused, true, "source remains focused after opening");
  assert.equal(focus.selected, "", "source caret selection is established without selecting unrelated preview text");

  const desktop = await tab.evaluate(`(() => {
    const nodes = [...document.querySelectorAll("main.reader, .editorpane, iframe[title=Document], [data-menubar=file]")];
    return nodes.map(node => ({ name: node.className || node.tagName, left: node.getBoundingClientRect().left,
      right: node.getBoundingClientRect().right, width: node.getBoundingClientRect().width }))
      .filter(item => item.width > 0);
  })()`);
  assert.ok(desktop.length >= 3, "desktop Reader exposes its workspace panes");
  assert.ok(desktop.every(item => item.left >= -1 && item.right <= 1441), `desktop layout has no horizontal clipping: ${JSON.stringify(desktop)}`);
  await captureStable("desktop");

  const triggerBox = await tab.evaluate(`(() => { const r = document.querySelector('[data-menubar="file"]')?.getBoundingClientRect(); return r && {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  assert.ok(triggerBox, "desktop File menu trigger exists");
  await tab.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...triggerBox });
  await tab.command("Input.dispatchMouseEvent", { type: "mousePressed", ...triggerBox, button: "left", clickCount: 1 });
  await tab.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...triggerBox, button: "left", clickCount: 1 });
  await until("File menu opens", () => tab.evaluate('document.querySelector("[data-menubar=file]")?.getAttribute("aria-expanded") === "true"'));
  const menu = await tab.evaluate(`(() => {
    const trigger = document.querySelector('[data-menubar="file"]');
    const id = trigger?.getAttribute("aria-controls");
    const popup = id && document.getElementById(id);
    return { expanded: trigger?.getAttribute("aria-expanded"), controls: id,
      popupRole: popup?.getAttribute("role"), popupVisible: !!popup && popup.getClientRects().length > 0 };
  })()`);
  assert.ok(menu, "desktop menu trigger exists");
  assert.equal(menu.expanded, "true", "menu trigger exposes its open state");
  assert.ok(menu.controls && menu.popupVisible, "menu trigger controls a visible popup");
  assert.equal(menu.popupRole, "menu", "controlled popup has menu semantics");
  await captureStable("file-menu");

  await tab.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await tab.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await until("File menu closes", () => tab.evaluate('document.querySelector("[data-menubar=file]")?.getAttribute("aria-expanded") !== "true"'));
  await tab.resize(390, 844);
  await tab.evaluate(`document.activeElement?.blur()`);
  await until("phone layout settles", () => tab.evaluate('document.documentElement.clientWidth === 390 && !!document.querySelector("main.reader")'));
  const phone = await tab.evaluate(`(() => {
    const nodes = [...document.querySelectorAll("main.reader, .editorpane, iframe[title=Document], [data-menubar=file]")];
    return nodes.map(node => ({ name: node.className || node.tagName, left: node.getBoundingClientRect().left,
      right: node.getBoundingClientRect().right, width: node.getBoundingClientRect().width }))
      .filter(item => item.width > 0 && item.right > item.left);
  })()`);
  assert.ok(phone.length >= 2, "phone Reader exposes its workspace");
  assert.ok(phone.every(item => item.left >= -1 && item.right <= 391), `phone layout has no horizontal clipping: ${JSON.stringify(phone)}`);
  await captureStable("phone");
  console.log("workspace-layout: desktop and phone layout baselines captured and stable");
} finally {
  await tab?.close();
  await deployment?.stop();
  removeTemporary(profile);
}
