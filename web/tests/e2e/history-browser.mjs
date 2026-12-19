// Real-server acceptance for owner history comparisons and restore, plus the
// read-link role's lack of a history workspace.
// Run with `npm run check:e2e`; requires the built binary, Chromium, and a
// disposable PostgreSQL connection in LIBREPAPER_TEST_POSTGRES_URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { deploymentBinary, sessionCookie, startDeployment } from "../helpers/deployment.mjs";

const binary = process.argv[2] || deploymentBinary();
const deployment = await startDeployment({ label: "history_browser", binary });
if (!deployment || deployment.unavailable) {
  throw new Error(deployment?.unavailable || `no librepaper binary at ${binary}; build it first`);
}

const profileRoot = mkdtempSync(join(tmpdir(), "librepaper-history-browser-"));
const port = 31000 + Math.floor(Math.random() * 20000);
let owner;
let comparisonOwner;
let reader;
const passage = "The quiet river bends south.";
const original = `# History acceptance\n\nThe red fox watches.\n\n🌿 ${passage}\n\nA paragraph to remove.\n`;
const revised = original.replace("red fox", "blue fox").replace("A paragraph to remove.", "A newly added paragraph.");
const cookie = deployment.cookie;
const browserBase = deployment.browserBase;

async function request(path, method = "GET", body, session = cookie) {
  const response = await fetch(new URL(path, deployment.base), {
    method,
    headers: { "content-type": "application/json", "x-librepaper-client": "1", cookie: session },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let value;
  try { value = JSON.parse(text); } catch { value = text; }
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`);
  return value;
}

async function discussionSnapshot(path, session) {
  const { comments, complete } = await request(path, "GET", undefined, session);
  assert.equal(complete, true);
  return Promise.all(comments.map(async ({ id, body, creator, created, edited, mine, resolved, resolved_at }) => {
    const page = await request(`${path}/${id}/replies`, "GET", undefined, session);
    assert.equal(page.complete, true);
    return { id, body, creator, created, edited, mine, resolved, resolvedAt: resolved_at, replies: page.replies };
  }));
}

async function replaceSourceText(tab, before, after) {
  await tab.evaluate(`(() => {
    const before = ${JSON.stringify(before)};
    const editor = document.querySelector(".cm-content");
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const start = node.data.indexOf(before);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + before.length);
      editor.focus();
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error("Could not find source text to replace: " + before);
  })()`);
  await tab.command("Input.insertText", { text: after });
}

function assertPassage(comment, source, fileId) {
  const start = source.indexOf(passage);
  const end = start + passage.length;
  assert.equal(comment.attachment.status, "exact");
  assert.equal(comment.attachment.resolved_file_id, fileId);
  assert.deepEqual(comment.attachment.resolved_range_utf16, [start, end]);
}

async function main() {
  owner = await browser("chromium", join(profileRoot, "owner"), port);
  await owner.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), browserBase);
  await owner.navigate(browserBase);
  await owner.resize(1400, 900);

  const document = await deployment.publish({ title: "History acceptance", source_format: "markdown", source: original });
  const slug = document.slug;
  const shareUrl = new URL(document.share_url, browserBase);
  const historyPath = `/api/documents/${slug}/history`;
  const commentsPath = `/api/documents/${slug}/comments`;
  const authorName = "History Coauthor";
  const authorHandle = "history-coauthor";
  const authorId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: `github:${authorHandle}`, handle: authorHandle, displayName: authorName,
  });
  deployment.postgres.setDocumentGrant({ slug, accountId: authorId, role: "suggester" });
  const authorCookie = sessionCookie({
    dataDirectory: deployment.data, accountId: authorId, handle: authorHandle, name: authorName,
  });
  const submit = (message, session) => request(commentsPath, "POST", { ...message, request_id: randomUUID() }, session);
  const { comment: firstThread } = await submit({
    type: "comment", document: true, body: "Original discussion.",
  });
  const { reply: firstReply } = await submit({
    type: "reply", comment_id: firstThread.id, body: "First reply before the checkpoint.",
  }, authorCookie);
  assert.ok(firstThread.id && firstReply.id);
  const { comment: anchoredThread } = await submit({
    type: "comment", exact: passage, body: "Keep this description with the passage.",
  });
  const anchor = anchoredThread.original_anchor;
  assert.equal(anchor.kind, "source_text");
  assert.equal(anchor.target.exact, passage);
  assert.ok(anchor.target.file_id && anchor.frontier);
  assert.equal(anchor.target.start_utf16, original.indexOf(passage));
  assert.equal(anchor.target.end_utf16, original.indexOf(passage) + passage.length);
  const readAnchor = async () => {
    const { comments } = await request(commentsPath);
    const comment = comments.find(({ id }) => id === anchoredThread.id);
    assert.ok(comment, "the passage discussion remains in the collection");
    assert.deepEqual(comment.original_anchor, anchor, "the original passage identity is immutable");
    return comment;
  };
  const originalPassage = await readAnchor();
  assertPassage(originalPassage, original, anchor.target.file_id);
  const first = await request(`${historyPath}/current`, "PATCH", {
    label: "Original draft", request_id: randomUUID(),
  });
  assert.ok(first.sha, "the original source receives a named label");

  await owner.navigate(new URL(`/docs/${slug}`, browserBase).href);
  await until("editor", () => owner.evaluate('!!document.querySelector(".cm-content")'));
  await until("initial source", () => owner.evaluate('document.querySelector(".cm-content")?.textContent.includes("red fox")'));
  await replaceSourceText(owner, "red fox", "blue fox");
  await replaceSourceText(owner, "A paragraph to remove.", "A newly added paragraph.");
  try {
    await until("revised preview", async () => (await owner.text()).includes("blue fox"));
  } catch (error) {
    const [editorSource, frameUrl, frameBody, snapshot, targets, frames] = await Promise.all([
      owner.evaluate('document.querySelector(".cm-content")?.textContent || ""').catch((cause) => `unavailable: ${cause.message}`),
      owner.evaluate('document.querySelector("iframe[title=Document]")?.src || ""').catch((cause) => `unavailable: ${cause.message}`),
      owner.frameEvaluate("document.body.innerText").catch((cause) => `unavailable: ${cause.message}`),
      request(`/api/documents/${slug}/snapshot`).catch((cause) => `unavailable: ${cause.message}`),
      owner.command("Target.getTargets").catch((cause) => `unavailable: ${cause.message}`),
      owner.command("Page.getFrameTree").catch((cause) => `unavailable: ${cause.message}`),
    ]);
    const truncate = (value) => String(typeof value === "object" ? JSON.stringify(value) : value).slice(0, 1200);
    const framesOnly = targets?.targetInfos?.filter((target) => target.type === "iframe" || target.url.includes(`/raw/${slug}/`)) || targets;
    throw new Error(`${error.message}; editor source: ${truncate(editorSource)}; iframe src: ${truncate(frameUrl)}; frame body: ${truncate(frameBody)}; source snapshot: ${truncate(snapshot)}; matching CDP targets: ${truncate(framesOnly)}; frame tree: ${truncate(frames)}`);
  }
  await until("edited source reached the server", async () => {
    const snapshot = await request(`/api/documents/${slug}/snapshot`);
    return snapshot.texts?.["document.md"] === revised;
  });
  const second = await request(`${historyPath}/current`, "PATCH", {
    label: "Revised draft", request_id: randomUUID(),
  });
  assert.ok(second.sha);
  assert.notEqual(second.sha, first.sha);

  const { comment: laterThread } = await submit({
    type: "comment", document: true, body: "Discussion added after the checkpoint.",
  }, authorCookie);
  const { reply: laterReply } = await submit({
    type: "reply", comment_id: firstThread.id, body: "Second reply after the checkpoint.",
  });
  const threadBody = "Revised discussion with exact wording.";
  const replyBody = "Edited first reply\n\nA second line.";
  await submit({ type: "edit", comment_id: firstThread.id, body: threadBody });
  await submit({ type: "edit", comment_id: firstThread.id, reply_id: firstReply.id, body: replyBody }, authorCookie);
  await submit({ type: "resolve", comment_id: firstThread.id, resolved: true });
  const discussion = await discussionSnapshot(commentsPath);
  assert.deepEqual(discussion.map(thread => thread.id), [firstThread.id, anchoredThread.id, laterThread.id]);
  const [earlier, , later] = discussion;
  assert.equal(earlier.body, threadBody);
  assert.equal(earlier.creator, firstThread.creator);
  assert.equal(earlier.mine, true);
  assert.ok(earlier.edited && earlier.resolvedAt);
  assert.equal(earlier.resolved, true);
  assert.equal(later.body, "Discussion added after the checkpoint.");
  assert.equal(later.creator, authorName);
  assert.equal(later.mine, false);
  assert.equal(later.resolved, false);
  assert.deepEqual(later.replies, []);
  assert.deepEqual(earlier.replies.map(({ id, creator, body, mine }) => ({ id, creator, body, mine })), [
    { id: firstReply.id, creator: authorName, body: replyBody, mine: false },
    { id: laterReply.id, creator: firstThread.creator, body: "Second reply after the checkpoint.", mine: true },
  ]);
  assert.ok(earlier.replies[0].edited);
  const coauthorDiscussion = await discussionSnapshot(commentsPath, authorCookie);
  assert.deepEqual(coauthorDiscussion.map(thread => thread.mine), [false, false, true]);
  assert.deepEqual(coauthorDiscussion[0].replies.map(reply => reply.mine), [true, false]);

  // The read link still needs a registered identity. This distinct account
  // exercises its read-only role without inheriting the owner's edit session.
  reader = await browser("chromium", join(profileRoot, "reader"), port + 1);
  const readerId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: "github:history-reader", handle: "history-reader", displayName: "History Reader",
  });
  const readerCookie = sessionCookie({
    dataDirectory: deployment.data, accountId: readerId, handle: "history-reader", name: "History Reader",
  });
  await reader.setCookie("librepaper_session", readerCookie.slice(readerCookie.indexOf("=") + 1), browserBase);
  await reader.resize(1400, 900);
  await reader.navigate(shareUrl.href);
  await until("reader preview", async () => (await reader.text()).includes("blue fox"));
  assert.equal(await reader.evaluate('!!document.querySelector(".cm-content")'), false);
  assert.equal(await reader.evaluate(`Boolean([...document.querySelectorAll('button, a')].some((item) =>
    [item.getAttribute("aria-label"), item.getAttribute("data-tip"), item.textContent.trim()].includes('History')))`), false,
    "a read-link reader has no History workspace");
  assert.equal(await reader.evaluate('!!document.querySelector(".history-workspace")'), false);
  assert.equal(await reader.evaluate(`[...document.querySelectorAll('button')]
    .some((button) => button.textContent.trim() === 'Restore this version')`), false,
    "a read-link reader has no restore control");

  // History is an owner workspace. Keep its captured current side open in a
  // second owner tab while the first tab makes a newer edit.
  comparisonOwner = await browser("chromium", join(profileRoot, "comparison-owner"), port + 2);
  await comparisonOwner.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), browserBase);
  await comparisonOwner.resize(1400, 900);
  await comparisonOwner.navigate(new URL(`/docs/${slug}`, browserBase).href);
  await until("comparison owner editor", () => comparisonOwner.evaluate('!!document.querySelector(".cm-content")'));
  await comparisonOwner.evaluate('document.querySelector(".sidebar-activity [aria-label=History]")?.click()');
  // Each saved version is a row of its own in the panel. The row is found by
  // its name: its id is the row's, not the version id the save answered with.
  await until("owner history", () => comparisonOwner.evaluate('document.body.innerText.includes("Original draft")'));
  await comparisonOwner.evaluate(`([...document.querySelectorAll('li.hx-event[data-sha]')]
    .find((row) => row.textContent.includes('Original draft'))?.querySelector('button.hx-single')?.click())`);
  // A chosen version is compared with the one before it by default. Compare it
  // with the live source instead, which is what the old panel showed.
  await until("compare-with controls", () => comparisonOwner.evaluate(`!!document.querySelector('.history-compare-with')`));
  await comparisonOwner.evaluate(`([...document.querySelectorAll('.history-compare-with button')]
    .find((button) => button.textContent.trim() === 'Latest')?.click())`);
  await until("history source comparison", () => comparisonOwner.evaluate(`(() => {
    const oldText = document.querySelector('.cm-merge-a .cm-content')?.textContent || '';
    const newText = document.querySelector('.cm-merge-b .cm-content')?.textContent || '';
    return oldText.includes('red fox') && newText.includes('blue fox');
  })()`));
  // The project has one file, so the panel names it in place of the file
  // selector (which only appears when several files changed) and offers the
  // change stepper, which exists only when that file differs. A project with
  // several changed files would show "document.md · changed" in the selector.
  const fileSummary = await comparisonOwner.evaluate(`(() => {
    const select = document.querySelector('[aria-label="History file"]');
    const name = select ? select.selectedOptions[0]?.textContent : document.querySelector('.history-source-name')?.textContent;
    return { name: name || '', stepper: !!document.querySelector('.history-changes'),
      none: document.querySelector('.history-workspace')?.textContent.includes('No differences') };
  })()`);
  assert.match(fileSummary.name, /document\.md/);
  assert.ok(fileSummary.stepper && !fileSummary.none, "the comparison reports that document.md changed");
  await replaceSourceText(owner, "blue fox", "green fox");
  await until("newer edit is durable", async () => {
    const snapshot = await request(`/api/documents/${slug}/snapshot`);
    return snapshot.texts?.["document.md"] === revised.replace("blue fox", "green fox");
  });
  await until("newer edit reached the comparison tab", async () => (await comparisonOwner.text()).includes("green fox"));
  const beforeRestore = await readAnchor();
  assertPassage(beforeRestore, revised.replace("blue fox", "green fox"), anchor.target.file_id);
  assert.notEqual(beforeRestore.attachment.tree_digest, originalPassage.attachment.tree_digest);
  assert.ok(await comparisonOwner.evaluate(`document.querySelector('.cm-merge-b .cm-content')?.textContent.includes('blue fox')`),
    "the selected comparison keeps its captured current source until refreshed");
  // The old "Refresh" button is now the icon button "Reload the latest version".
  await comparisonOwner.evaluate(`document.querySelector('.history-workspace [aria-label="Reload the latest version"]')?.click()`);
  await until("refreshed history comparison", () => comparisonOwner.evaluate(`(() => {
    const newText = document.querySelector('.cm-merge-b .cm-content')?.textContent || '';
    return newText.includes('green fox') && !newText.includes('blue fox');
  })()`));
  // Restoring an earlier label creates a new event and updates the live source.
  await comparisonOwner.evaluate(`document.querySelector('.history-workspace .history-restore')?.click()`);
  await until("restore confirmation", () => comparisonOwner.evaluate('document.body.innerText.includes("Restore this version?")'));
  await comparisonOwner.evaluate(`([...document.querySelectorAll('button')].filter(button => ['Restore this version', 'Restore anyway'].includes(button.textContent.trim())).at(-1)?.click())`);
  await until("restore label", async () => (await request(historyPath)).labels?.some((label) => label.reason === "restore"));
  const restored = (await request(historyPath)).labels.find((label) => label.reason === "restore");
  assert.ok(restored);
  assert.notEqual(restored.sha, first.sha);
  const restoredTree = await request(`${historyPath}/${restored.sha}`);
  assert.equal(restoredTree.texts["document.md"], original);
  const live = await request(`/api/documents/${slug}/snapshot`);
  assert.equal(live.texts["document.md"], original, "the live document holds the restored source");
  assert.deepEqual(await discussionSnapshot(commentsPath), discussion, "restoring source preserves the current discussion");
  assert.deepEqual(await discussionSnapshot(commentsPath, authorCookie), coauthorDiscussion,
    "the second author reads the same discussion and ownership after restore");
  const afterRestore = await readAnchor();
  assertPassage(afterRestore, original, anchor.target.file_id);
  assert.equal(afterRestore.attachment.tree_digest, originalPassage.attachment.tree_digest);
  console.log("history e2e: reader role, owner comparison refresh, restore, durable source, and discussion passed");
}

try {
  await main();
} finally {
  await owner?.close();
  await comparisonOwner?.close();
  await reader?.close();
  await deployment.stop();
  removeTemporary(profileRoot);
}
