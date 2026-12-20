import { runHistoryTrim } from "../helpers/history-trim.mjs";
// Real-server acceptance for owner history comparisons and restore, plus the
// read-link role's lack of a history workspace.
// Run with `npm run check:e2e`; requires the built binary, Chromium, and a
// disposable PostgreSQL connection in LIBREPAPER_TEST_POSTGRES_URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, pause, until, removeTemporary } from "../helpers/browser-driver.mjs";
import { deploymentBinary, sessionCookie, startDeployment } from "../helpers/deployment.mjs";
import { installRoomOutage, disconnectRoom, restoreRoom } from "../helpers/room-outage.mjs";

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
let fresh;
const passage = "The quiet river passes the old café. 🪶";
const passagePrefix = "🌿 ";
const duplicatePrefix = "Repeated elsewhere: ";
const original = `# History acceptance\n\nThe red fox watches.\n\n${passagePrefix}${passage}\n\nA paragraph to remove.\n\n${duplicatePrefix}${passage}\n`;
const unique = original.replace(duplicatePrefix + passage, duplicatePrefix.trimEnd());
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

async function press(tab, key, code, modifiers = 0) {
  const keyCode = code === "KeyZ" ? 90 : 8;
  for (const type of ["keyDown", "keyUp"]) {
    await tab.command("Input.dispatchKeyEvent", { type, key, code, modifiers, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  }
}

async function selectText(tab, selector, text, collapseToStart = false) {
  await until("editor text available", () => tab.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`));
  return tab.evaluate(`(() => {
    const editor = document.querySelector(${JSON.stringify(selector)});
    const text = ${JSON.stringify(text)};
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let node; (node = walker.nextNode());) nodes.push(node);
    const start = nodes.map(node => node.data).join("").indexOf(text);
    if (start < 0) throw new Error("Could not find editor text to select: " + text);
    const finish = start + text.length;
    const range = document.createRange();
    let offset = 0;
    let started = false;
    for (const node of nodes) {
      const end = offset + node.length;
      if (!started && start < end) {
        range.setStart(node, start - offset);
        started = true;
      }
      if (started && finish <= end) {
        range.setEnd(node, finish - offset);
        break;
      }
      offset = end;
    }
    if (${collapseToStart}) range.collapse(true);
    editor.focus();
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  })()`);
}

async function replaceSourceText(tab, before, after) {
  assert.equal(await selectText(tab, ".cm-content", before), before);
  if (after) await tab.command("Input.insertText", { text: after });
  else await press(tab, "Backspace", "Backspace");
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

  const document = await deployment.publish({ title: "History acceptance", source_format: "markdown", source: unique });
  const slug = document.slug;
  const shareUrl = new URL(document.share_url, browserBase);
  const editorUrl = new URL(`/docs/${slug}`, browserBase).href;
  const sourcePath = `/api/documents/${slug}/snapshot`;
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
  const anchoredReplies = [];
  for (const [session, body] of [[cookie, "Owner reply before restore."], [authorCookie, "Coauthor reply before restore."]]) {
    const { reply } = await submit({ type: "reply", comment_id: anchoredThread.id, body }, session);
    anchoredReplies.push(reply);
  }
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
  assertPassage(await readAnchor(), unique, anchor.target.file_id);
  // The passage is unique when attached. A collaborator adds the duplicate
  // before the checkpoint so restore still has to distinguish the two copies.
  deployment.postgres.setDocumentGrant({ slug, accountId: authorId, role: "editor" });
  reader = await browser("chromium", join(profileRoot, "reader"), port + 1);
  await installRoomOutage({
    addInitScript: script => reader.command("Page.addScriptToEvaluateOnNewDocument", { source: `(${script})()` }),
  });
  const coauthorRoom = { evaluate: script => reader.evaluate(`(${script})()`) };
  await reader.setCookie("librepaper_session", authorCookie.slice(authorCookie.indexOf("=") + 1), browserBase);
  await reader.resize(1400, 900);
  await reader.navigate(editorUrl);
  await replaceSourceText(reader, duplicatePrefix.trimEnd(), duplicatePrefix + passage);
  await until("collaborator's duplicate reaches the durable source", async () =>
    (await request(sourcePath)).texts?.["document.md"] === original);
  const originalPassage = await readAnchor();
  assertPassage(originalPassage, original, anchor.target.file_id);
  const first = await request(`${historyPath}/current`, "PATCH", {
    label: "Original draft", request_id: randomUUID(),
  });
  assert.ok(first.sha, "the original source receives a named label");

  await owner.navigate(editorUrl);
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
  const readAnchoredThread = async () => (await discussionSnapshot(commentsPath)).find(thread => thread.id === anchoredThread.id);
  const anchoredBody = "Edited description of the passage.";
  await submit({ type: "edit", comment_id: anchoredThread.id, body: anchoredBody });
  for (const [index, session] of [cookie, authorCookie].entries()) {
    await submit({
      type: "edit", comment_id: anchoredThread.id, reply_id: anchoredReplies[index].id,
      body: `Revised reply ${index + 1} to the passage.`,
    }, session);
  }
  const edited = await readAnchoredThread();
  assert.equal(edited.body, anchoredBody);
  assert.deepEqual(edited.replies.map(reply => reply.body), ["Revised reply 1 to the passage.", "Revised reply 2 to the passage."]);
  await submit({
    type: "edit", comment_id: anchoredThread.id, reply_id: anchoredReplies[0].id, body: anchoredReplies[0].body,
  });
  await submit({ type: "resolve", comment_id: anchoredThread.id, resolved: true });
  assert.equal((await readAnchoredThread()).resolved, true);
  assertPassage(await readAnchor(), revised, anchor.target.file_id);
  await submit({ type: "resolve", comment_id: anchoredThread.id, resolved: false });
  const currentAnchored = await readAnchoredThread();
  assert.equal(currentAnchored.body, anchoredBody);
  assert.equal(currentAnchored.resolved, false);
  assertPassage(await readAnchor(), revised, anchor.target.file_id);
  assert.deepEqual(currentAnchored.replies.map(({ id, body, creator }) => ({ id, body, creator })), [
    { id: anchoredReplies[0].id, body: anchoredReplies[0].body, creator: firstThread.creator },
    { id: anchoredReplies[1].id, body: "Revised reply 2 to the passage.", creator: authorName },
  ]);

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
  const readerId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: "github:history-reader", handle: "history-reader", displayName: "History Reader",
  });
  const readerCookie = sessionCookie({
    dataDirectory: deployment.data, accountId: readerId, handle: "history-reader", name: "History Reader",
  });
  await reader.setCookie("librepaper_session", readerCookie.slice(readerCookie.indexOf("=") + 1), browserBase);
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

  // Reuse the read-link browser with the registered coauthor's grant for
  // the edit requests straddling restore.
  await reader.setCookie("librepaper_session", authorCookie.slice(authorCookie.indexOf("=") + 1), browserBase);
  await reader.navigate(editorUrl);
  await until("coauthor joined", async () => (await reader.text()).includes("blue fox"));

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
  const green = revised.replace("blue fox", "green fox");
  const destination = "A newly added paragraph.";
  const cut = green.replace(passage, "");
  const moved = cut.replace(destination, `${passage} ${destination}`);
  const removed = moved.replace(passage, "");
  assert.ok(removed.includes(duplicatePrefix + passage), "the identical passage survives both deletions");
  const waitSource = (label, expected) => until(label, async () =>
    (await request(sourcePath)).texts?.["document.md"] === expected);
  async function expectPassage(label, expected, status) {
    await waitSource(label, expected);
    await until(`${label} updates the passage attachment`, async () => {
      const anchored = await readAnchor();
      const { attachment } = anchored;
      assert.equal(attachment.status, status, `actual attachment: ${JSON.stringify(attachment)}`);
      if (status === "deleted") {
        assert.equal(attachment.resolved_file_id, anchor.target.file_id);
        assert.equal(attachment.resolved_range_utf16 ?? null, null);
      } else assertPassage(anchored, expected, anchor.target.file_id);
      return true;
    }, 10000);
    assert.deepEqual(await discussionSnapshot(commentsPath), discussion, `${label} leaves discussion intact`);
  }
  // Cut exactly the anchored passage, then insert it at a different paragraph.
  // Each write is its own undo step, including the intermediate detached state.
  await pause(1100);
  await replaceSourceText(owner, passage, "");
  await expectPassage("cut passage", cut, "deleted");
  await pause(1100);
  assert.equal(await selectText(owner, ".cm-content", destination, true), "");
  await owner.command("Input.insertText", { text: passage + " " });
  await expectPassage("insert moved passage", moved, "exact");
  await press(owner, "z", "KeyZ", 2);
  await expectPassage("undo insertion", cut, "deleted");
  await press(owner, "z", "KeyZ", 2);
  await expectPassage("undo cut", green, "exact");
  await press(owner, "Z", "KeyZ", 10);
  await expectPassage("redo cut", cut, "deleted");
  await press(owner, "Z", "KeyZ", 10);
  await expectPassage("redo insertion", moved, "exact");
  await pause(1100);
  await replaceSourceText(owner, passage, "");
  await expectPassage("delete", removed, "deleted");
  await press(owner, "z", "KeyZ", 2);
  await expectPassage("undo deletion", moved, "exact");
  await press(owner, "Z", "KeyZ", 10);
  await expectPassage("redo deletion", removed, "deleted");
  await press(owner, "z", "KeyZ", 2);
  await expectPassage("undo deletion before restore", moved, "exact");
  const beforeRestore = await readAnchor();
  assertPassage(beforeRestore, moved, anchor.target.file_id);
  assert.notEqual(beforeRestore.attachment.tree_digest, originalPassage.attachment.tree_digest);
  assert.ok(await comparisonOwner.evaluate(`document.querySelector('.cm-merge-b .cm-content')?.textContent.includes('blue fox')`),
    "the selected comparison keeps its captured current source until refreshed");
  // The old "Refresh" button is now the icon button "Reload the latest version".
  await comparisonOwner.evaluate(`document.querySelector('.history-workspace [aria-label="Reload the latest version"]')?.click()`);
  await until("refreshed history comparison", () => comparisonOwner.evaluate(`(() => {
    const newText = document.querySelector('.cm-merge-b .cm-content')?.textContent || '';
    return newText.includes('green fox') && !newText.includes('blue fox');
  })()`));
  async function openRestore() {
    await comparisonOwner.evaluate(`document.querySelector('.history-workspace .history-restore')?.click()`);
    await until("restore confirmation", () => comparisonOwner.evaluate('document.body.innerText.includes("Restore this version?")'));
  }
  async function acceptRestore() {
    const before = new Set((await request(historyPath)).labels.map(label => label.sha));
    await comparisonOwner.evaluate(`([...document.querySelectorAll('button')].filter(button => ['Restore this version', 'Restore anyway'].includes(button.textContent.trim())).at(-1)?.click())`);
    const restored = await until("new restore label", async () => (await request(historyPath)).labels
      .find(label => label.reason === "restore" && !before.has(label.sha)));
    await waitSource("restored live source", original);
    assert.ok(restored.sha);
    assert.notEqual(restored.sha, first.sha);
    const restoredTree = await request(`${historyPath}/${restored.sha}`);
    assert.equal(restoredTree.texts["document.md"], original);
    const afterRestore = await readAnchor();
    assertPassage(afterRestore, original, anchor.target.file_id);
    assert.equal(afterRestore.attachment.tree_digest, originalPassage.attachment.tree_digest);
  }
  function prepareReplyEdit(body) {
    return {
      type: "edit", comment_id: anchoredThread.id, reply_id: anchoredReplies[1].id,
      body, request_id: randomUUID(),
    };
  }
  async function editAsCoauthor(message) {
    const ack = await reader.evaluate(`(async () => {
      const response = await fetch(${JSON.stringify(commentsPath)}, {
        method: "POST", headers: { "content-type": "application/json", "x-librepaper-client": "1" },
        body: ${JSON.stringify(JSON.stringify(message))},
      });
      return { status: response.status, ack: await response.json() };
    })()`);
    assert.equal(ack.status, 200, JSON.stringify(ack));
    assert.equal(ack.ack.type, "edit");
    assert.equal(ack.ack.comment_id, anchoredThread.id);
    assert.equal(ack.ack.reply_id, anchoredReplies[1].id);
    assert.equal(ack.ack.body, message.body);
    assert.ok(ack.ack.edited);
    return ack.ack.edited;
  }
  function withAcceptedReply(snapshot, body, edited) {
    return snapshot.map(thread => thread.id === anchoredThread.id ? {
      ...thread,
      replies: thread.replies.map(reply => reply.id === anchoredReplies[1].id ? { ...reply, body, edited } : reply),
    } : thread);
  }
  async function assertVisibleThread(tab, body, phase) {
    const commentsTab = `[...document.querySelectorAll('.collaboration [role="tab"]')]
      .find(tab => tab.textContent.trim() === 'Comments' && tab.getClientRects().length)`;
    if (!(await tab.evaluate(`Boolean(${commentsTab})`))) {
      await until("Collaboration sidebar control", () =>
        tab.evaluate(`!!document.querySelector('.sidebar-activity button[aria-label^="Collaboration"]')`));
      await tab.evaluate(`document.querySelector('.sidebar-activity button[aria-label^="Collaboration"]').click()`);
    }
    await until("Comments tab visible", () => tab.evaluate(`Boolean(${commentsTab})`));
    await tab.evaluate(`(${commentsTab}).click()`);
    const cardId = `collaboration-comment-${anchoredThread.id}`;
    const expected = [anchoredBody, anchoredReplies[0].body, body];
    await until(`${phase}: anchored thread renders the note and both replies in order`, () => tab.evaluate(`(() => {
      const card = document.getElementById(${JSON.stringify(cardId)});
      if (!card?.getClientRects().length) return false;
      const bodies = [...card.querySelectorAll("p.post")]
        .filter(post => post.getClientRects().length)
        .map(post => post.textContent);
      return JSON.stringify(bodies) === JSON.stringify(${JSON.stringify(expected)});
    })()`));
  }
  async function assertConvergence(body, edited) {
    for (const [role, tab] of [["owner", owner], ["coauthor", reader]]) {
      await until(`${role}: restored live preview`, async () => (await tab.text()).includes("red fox"));
      await assertVisibleThread(tab, body, `${role} before reload`);
      const navigation = await tab.navigate(editorUrl);
      assert.ok(navigation.loaderId, `${role}: reconnect navigates to a new document`);
      await until(`${role}: restored preview after reconnect`, async () => (await tab.text()).includes("red fox"));
      await assertVisibleThread(tab, body, `${role} after reload`);
    }
    assert.deepEqual(await discussionSnapshot(commentsPath), withAcceptedReply(discussion, body, edited));
    assert.deepEqual(await discussionSnapshot(commentsPath, authorCookie), withAcceptedReply(coauthorDiscussion, body, edited));
  }

  // Accept the coauthor's edit while the first restore confirmation is open.
  await openRestore();
  const beforeBody = "Coauthor edit accepted before restore.";
  const acceptedBefore = await editAsCoauthor(prepareReplyEdit(beforeBody));
  await acceptRestore();
  await assertConvergence(beforeBody, acceptedBefore);

  // Make the same named version restorable again. This time the restore
  // reaches the server before the coauthor submits the prepared reply edit.
  await until("reopened owner editor", () => owner.evaluate('!!document.querySelector(".cm-content")'));
  await replaceSourceText(owner, "red fox", "green fox");
  await waitSource("second restore has newer source", original.replace("red fox", "green fox"));
  await comparisonOwner.navigate(editorUrl);
  await until("reopened comparison owner editor", () => comparisonOwner.evaluate('!!document.querySelector(".cm-content")'));
  await comparisonOwner.evaluate('document.querySelector(".sidebar-activity [aria-label=History]")?.click()');
  await until("named checkpoint is still available", () => comparisonOwner.evaluate('document.body.innerText.includes("Original draft")'));
  await comparisonOwner.evaluate(`([...document.querySelectorAll('li.hx-event[data-sha]')]
    .find((row) => row.textContent.includes('Original draft'))?.querySelector('button.hx-single')?.click())`);
  await until("reopened compare-with controls", () => comparisonOwner.evaluate(`!!document.querySelector('.history-compare-with')`));
  await comparisonOwner.evaluate(`([...document.querySelectorAll('.history-compare-with button')]
    .find((button) => button.textContent.trim() === 'Latest')?.click())`);
  await until("second restore control", () => comparisonOwner.evaluate(`!!document.querySelector('.history-workspace .history-restore')`));
  await openRestore();
  const afterEdit = prepareReplyEdit("Coauthor edit accepted after restore.");
  const newer = original.replace("red fox", "green fox");
  const pending = "Offline note. ";
  const anchorLine = duplicatePrefix + passage;
  const recovered = original.replace(anchorLine, pending + anchorLine);
  await until("coauthor has the newer source", () =>
    reader.evaluate('document.querySelector(".cm-content")?.textContent.includes("green fox")'));
  await disconnectRoom(coauthorRoom);
  await until("coauthor disconnected before editing", () =>
    reader.evaluate('!!document.querySelector(".presence-offline")'));
  await selectText(reader, ".cm-content", anchorLine, true);
  await reader.command("Input.insertText", { text: pending });
  await until("pending text appears in the offline source", () =>
    reader.evaluate(`document.querySelector(".cm-content")?.textContent.includes(${JSON.stringify(pending + anchorLine)})`));
  assert.equal((await request(sourcePath)).texts?.["document.md"], newer, "offline text has not reached the server");
  await acceptRestore();
  await restoreRoom(coauthorRoom);
  await waitSource("reconnect merges the pending insertion with the restored source", recovered);
  await until("coauthor sees the restored source with the pending insertion", () =>
    reader.evaluate(`(() => {
      const editor = document.querySelector(".cm-content");
      return editor?.textContent.includes("red fox") &&
        editor.textContent.includes(${JSON.stringify(pending + anchorLine)});
    })()`));
  const recoveredSnapshot = await request(sourcePath);
  assert.deepEqual(recoveredSnapshot.texts, { "document.md": recovered });
  fresh = await browser("chromium", join(profileRoot, "fresh"), port + 3);
  await fresh.setCookie("librepaper_session", cookie.slice(cookie.indexOf("=") + 1), browserBase);
  await fresh.resize(1400, 900);
  await fresh.navigate(editorUrl);
  await until("fresh editor opens the exact recovered source", () =>
    fresh.evaluate(`[...document.querySelectorAll(".cm-content .cm-line")]
      .map(line => line.textContent).join("\\n") === ${JSON.stringify(recovered)}`));
  assert.deepEqual(await discussionSnapshot(commentsPath), withAcceptedReply(discussion, beforeBody, acceptedBefore));
  const acceptedAfter = await editAsCoauthor(afterEdit);
  await assertConvergence(afterEdit.body, acceptedAfter);
  const assertMarkedPassage = (surface, selector) => until(
    `restored ${surface} marks the exact passage for this thread`,
    () => owner.evaluate(`(() => {
      const marks = [...document.querySelectorAll(${JSON.stringify(selector)})];
      if (marks.map(mark => mark.textContent).join("") !== ${JSON.stringify(passage)}) return false;
      const line = marks[0].closest(".cm-line, p");
      return line?.textContent === ${JSON.stringify(passagePrefix + passage)};
    })()`),
  );
  await assertMarkedPassage("Source", `.cm-content [data-comment-id="${anchoredThread.id}"]`);
  assert.equal(await selectText(owner, ".cm-content", passage), passage);
  await owner.evaluate(`document.querySelector('.editor-mode-picker button[data-mode="visual"]')?.click()`);
  await assertMarkedPassage("Visual", `.ProseMirror [data-review-comment="${anchoredThread.id}"]`);
  assert.equal(await selectText(owner, ".pmv2-content", passage), passage, "Visual selects the exact restored passage");
  await owner.evaluate(`document.querySelector('.editor-mode-picker button[data-mode="source"]')?.click()`);
  await until("Source remounted after Visual", () => owner.evaluate('!!document.querySelector(".cm-content")'));
  await assertMarkedPassage("Source after mode switch", `.cm-content [data-comment-id="${anchoredThread.id}"]`);
  assert.equal(await selectText(owner, ".cm-content", passage), passage, "Source selects the exact restored passage after remount");
  await owner.navigate(editorUrl);
  await until("Source after reload", () => owner.evaluate('!!document.querySelector(".cm-content")'));
  await assertMarkedPassage("Source after reload", `.cm-content [data-comment-id="${anchoredThread.id}"]`);
  assert.equal(await selectText(owner, ".cm-content", passage), passage, "Source selects the exact anchored text after reload");
  console.log("history e2e: reader role, owner comparison refresh, restore, durable source, and discussion passed");
}

try {
  await main();
  await runHistoryTrim(deployment);
} finally {
  await owner?.close();
  await comparisonOwner?.close();
  await reader?.close();
  await fresh?.close();
  await deployment.stop();
  removeTemporary(profileRoot);
}
