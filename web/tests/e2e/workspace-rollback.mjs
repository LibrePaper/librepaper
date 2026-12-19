// Same-profile previous -> candidate -> previous deployment rollback coverage.
// Opt in with absolute LIBREPAPER_PREVIOUS_BINARY and LIBREPAPER_TEST_BINARY
// paths. The test starts a throwaway deployment and only switches its temporary
// executable symlink. Both versions use one port and the same test database.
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
const scratch = mkdtempSync(join(tmpdir(), "librepaper-workspace-rollback-"));
const profile = join(scratch, "chromium-profile");
const executableLink = join(scratch, "librepaper-server");
const port = 31000 + Math.floor(Math.random() * 20000);
const original = "# Rollback paper\n\nText from the previous version.\n";
const candidateEdit = "# Rollback paper\n\nText from the previous version.\nEdited by the candidate.\n";
const rollbackEdit = "# Rollback paper\n\nText from the previous version.\nEdited by the candidate.\nEdited after rollback.\n";
let deployment;
let page;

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

function stableIds(snapshotBody) {
  const ids = Object.fromEntries(Object.entries(snapshotBody.files || {}).map(([path, entry]) => [path, entry.id]));
  assert.ok(Object.keys(ids).length > 0, "the snapshot exposes file entries");
  for (const [path, id] of Object.entries(ids)) {
    assert.equal(typeof id, "string", `${path} has a string file id`);
    assert.ok(id.trim().length > 0, `${path} has a nonempty file id`);
  }
  return ids;
}

async function openPaper(slug, expected) {
  await page.navigate(new URL(`/docs/${slug}`, deployment.browserBase).href);
  await until("source editor after server restart", () => page.evaluate(`
    document.querySelector(".cm-content")?.textContent.includes(${JSON.stringify(expected)})
  `));
}

async function writeAndWait(slug, text) {
  await page.insert(text, true);
  await until("exact source in server snapshot", async () => {
    const body = await snapshot(slug);
    return Object.values(body.texts || {}).includes(text);
  });
}

async function main() {
  symlinkSync(previous, executableLink);
  deployment = await startDeployment({ label: "workspace_rollback", binary: executableLink });
  if (!deployment || deployment.unavailable) {
    throw new Error(deployment?.unavailable || `cannot start previous binary at ${previous}`);
  }

  page = await browser("chromium", profile, port);
  await page.setCookie("librepaper_session", deployment.cookie.slice(deployment.cookie.indexOf("=") + 1), deployment.browserBase);
  await page.resize(1400, 900);

  const project = await deployment.publish({ title: "Workspace rollback", source_format: "markdown", source: original });
  const slug = project.slug;
  const pendingId = "workspace-rollback-pending-submission";
  const pendingMessage = { type: "comment", temp_id: pendingId, body: "Pending rollback comment", document: true };
  await page.navigate(deployment.browserBase);
  await page.evaluate(`localStorage.setItem(${JSON.stringify(`librepaper-submissions-${slug}`)}, JSON.stringify([
    { message: ${JSON.stringify(pendingMessage)}, error: "Simulated offline submission" }
  ]))`);
  await openPaper(slug, "Text from the previous version.");
  const previousBundleUrl = await readerBundleUrl(page);
  assert.ok(previousBundleUrl, "previous client exposes its reader bundle URL");
  const pendingDraft = () => page.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(`librepaper-submissions-${slug}`)} ) || "[]")
    .some((item) => item.message?.body === ${JSON.stringify(pendingMessage.body)} && item.message?.temp_id === ${JSON.stringify(pendingId)})`);
  assert.equal(await pendingDraft(), true, "the unsent comment remains pending in the profile");
  const initial = await snapshot(slug);
  const ids = stableIds(initial);

  // Candidate upgrade. The same listener, database, browser profile and
  // IndexedDB remain in use while the server executable changes.
  switchBinary(candidate);
  await deployment.restart();
  await openPaper(slug, "Text from the previous version.");
  const candidateBundleUrl = await readerBundleUrl(page);
  assert.ok(candidateBundleUrl, "candidate client exposes its reader bundle URL");
  assert.notEqual(candidateBundleUrl, previousBundleUrl, "candidate uses a different reader bundle");
  assert.equal(await pendingDraft(), true, "the pending submission survives the candidate restart");
  await writeAndWait(slug, candidateEdit);
  const afterCandidate = await snapshot(slug);
  assert.deepEqual(stableIds(afterCandidate), ids, "candidate keeps the existing file ids");
  assert.ok(Object.values(afterCandidate.texts || {}).includes(candidateEdit), "candidate edit is durable");

  // Roll back in the same browser profile and retain the candidate's edit.
  switchBinary(previous);
  await deployment.restart();
  await openPaper(slug, "Edited by the candidate.");
  assert.equal(await readerBundleUrl(page), previousBundleUrl, "rollback restores the previous reader bundle");
  assert.equal(await pendingDraft(), true, "the pending submission survives rollback");
  const afterRollback = await snapshot(slug);
  assert.deepEqual(stableIds(afterRollback), ids, "rollback keeps the existing file ids");
  assert.ok(Object.values(afterRollback.texts || {}).includes(candidateEdit), "candidate edit remains after rollback");

  await writeAndWait(slug, rollbackEdit);
  assert.equal(await pendingDraft(), true, "the pending submission remains available after the new edit");
  const afterRollbackEdit = await snapshot(slug);
  assert.deepEqual(stableIds(afterRollbackEdit), ids, "post-rollback edit keeps the existing file ids");
  assert.ok(Object.values(afterRollbackEdit.texts || {}).includes(rollbackEdit), "post-rollback edit is durable");
  console.log("workspace rollback e2e: same-profile previous -> candidate -> previous preserved text and file ids");
  await page.close();
  page = null;
}

try {
  await main();
} finally {
  await page?.close().catch(() => {});
  if (deployment?.stop) {
    await deployment.stop();
  }
  try { unlinkSync(executableLink); } catch {}
  removeTemporary(scratch);
}
