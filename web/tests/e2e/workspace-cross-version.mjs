// Exercise an old loaded browser client against a candidate server/client, then
// reconcile independent edits and reconnect from both versions. Opt in with absolute
// LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY paths.
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { startDeployment } from "../helpers/deployment.mjs";
import { readerBundleUrl } from "../helpers/reader-bundle.mjs";

const previousBinary = process.env.LIBREPAPER_PREVIOUS_BINARY;
const candidateBinary = process.env.LIBREPAPER_TEST_BINARY;
if (!previousBinary || !candidateBinary || !previousBinary.startsWith("/") || !candidateBinary.startsWith("/")) {
  throw new Error("set LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY to absolute executable paths");
}

const previous = resolve(previousBinary);
const candidate = resolve(candidateBinary);
const scratch = mkdtempSync(join(tmpdir(), "librepaper-workspace-cross-version-"));
const oldProfile = join(scratch, "previous-profile");
const newProfile = join(scratch, "candidate-profile");
const executableLink = join(scratch, "librepaper-server");
const port = 31000 + Math.floor(Math.random() * 20000);
const original = "# Cross-version collaboration\n\nFirst paragraph stays independent.\n\nSecond paragraph stays independent.\n";
const oldText = "OLD CLIENT EDIT";
const newText = "CANDIDATE EDIT";
let deployment;
let oldPage;
let newPage;

function switchBinary(binary) {
  unlinkSync(executableLink);
  symlinkSync(binary, executableLink);
}

async function snapshot(slug) {
  const response = await fetch(new URL(`/api/documents/${slug}/snapshot`, deployment.base), {
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" },
  });
  const body = await response.json();
  assert.ok(response.ok, `snapshot ${slug}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

async function editParagraph(page, paragraph, text) {
  await until(`paragraph available for edit: ${paragraph}`, () => page.evaluate(`(() => {
    const line = [...document.querySelectorAll(".cm-line")].find((node) => node.textContent.includes(${JSON.stringify(paragraph)}));
    if (!line) return false;
    const editor = document.querySelector(".cm-content");
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(line);
    range.collapse(false);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  })()`));
  await page.command("Input.insertText", { text: ` ${text}` });
}

async function editorSource(page) {
  return page.evaluate(`Array.from(document.querySelectorAll(".cm-content .cm-line"), (line) => line.textContent).join("\\n")`);
}

async function main() {
  symlinkSync(previous, executableLink);
  deployment = await startDeployment({ label: "workspace_cross_version", binary: executableLink });
  if (!deployment || deployment.unavailable) {
    throw new Error(deployment?.unavailable || `cannot start previous binary at ${previous}`);
  }

  oldPage = await browser("chromium", oldProfile, port);
  await oldPage.setCookie("librepaper_session", deployment.cookie.slice(deployment.cookie.indexOf("=") + 1), deployment.browserBase);
  await oldPage.resize(1400, 900);
  const project = await deployment.publish({
    title: "Cross-version collaboration",
    source_format: "markdown",
    source: original,
  });
  const slug = project.slug;
  const documentUrl = new URL(`/docs/${slug}`, deployment.browserBase).href;
  await oldPage.navigate(documentUrl);
  await until("previous-version editor", () => oldPage.evaluate('Boolean(document.querySelector(".cm-content")?.textContent.includes("First paragraph"))'));
  await until("previous preview before upgrade", async () => (await oldPage.text()).includes("Second paragraph stays independent."));
  const oldBundleUrl = await readerBundleUrl(oldPage);
  assert.ok(oldBundleUrl, "previous client exposes its reader bundle URL");

  // Keep the previous browser page and its profile open while only the server
  // process changes. The candidate client is loaded into a second profile.
  switchBinary(candidate);
  await deployment.restart();
  newPage = await browser("chromium", newProfile, port + 1);
  await newPage.setCookie("librepaper_session", deployment.cookie.slice(deployment.cookie.indexOf("=") + 1), deployment.browserBase);
  await newPage.resize(1400, 900);
  await newPage.navigate(documentUrl);
  await until("candidate-version editor", () => newPage.evaluate('Boolean(document.querySelector(".cm-content")?.textContent.includes("Second paragraph"))'));
  const candidateBundleUrl = await readerBundleUrl(newPage);
  assert.ok(candidateBundleUrl, "candidate client exposes its reader bundle URL");
  assert.notEqual(candidateBundleUrl, oldBundleUrl, "the two profiles loaded distinct reader bundle URLs");

  for (const page of [oldPage, newPage]) {
    await until("connected Reader with rendered paper", async () =>
      await page.evaluate('Boolean(document.querySelector("nav .presence") && !document.querySelector("nav .presence .presence-offline"))')
      && (await page.text()).includes("Second paragraph stays independent."));
  }
  const beforeEdits = await snapshot(slug);
  assert.ok(Object.values(beforeEdits.texts || {}).includes(original), "server snapshot starts from the original source");
  await Promise.all([
    editParagraph(oldPage, "First paragraph stays independent.", oldText),
    editParagraph(newPage, "Second paragraph stays independent.", newText),
  ]);
  const expected = original.replace("First paragraph stays independent.", `First paragraph stays independent. ${oldText}`)
    .replace("Second paragraph stays independent.", `Second paragraph stays independent. ${newText}`);
  await until("both independent edits are saved", async () => {
    const body = await snapshot(slug);
    return Object.values(body.texts || {}).includes(expected);
  }, 90000);

  await deployment.halt();
  for (const page of [oldPage, newPage]) {
    await until("disconnected Reader", () => page.evaluate('Boolean(document.querySelector(".presence-offline"))'));
  }
  // Restart the candidate process on the same port and database to reconnect
  // both clients after the room sockets were closed.
  await deployment.restart();
  await until("both edits converge in the saved snapshot", async () => {
    const body = await snapshot(slug);
    return Object.values(body.texts || {}).includes(expected);
  }, 90000);
  await until("previous-version page converges exactly", async () => await editorSource(oldPage) === expected, 90000);
  await until("candidate-version page converges exactly", async () => await editorSource(newPage) === expected, 90000);
  assert.ok(Object.values((await snapshot(slug)).texts || {}).includes(expected), "server snapshot contains the exact converged source");
  assert.equal(await readerBundleUrl(oldPage), oldBundleUrl, "previous client stayed loaded");
  console.log("workspace cross-version e2e: previous and candidate clients converged after independent edits and reconnect");
}

try {
  await main();
} finally {
  await oldPage?.close().catch(() => {});
  await newPage?.close().catch(() => {});
  await deployment?.stop?.();
  try { unlinkSync(executableLink); } catch {}
  removeTemporary(scratch);
}
