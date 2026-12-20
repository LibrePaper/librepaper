import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "./browser-executable.mjs";
import { sessionCookie, until } from "./deployment.mjs";
import { disconnectRoom, installRoomOutage, restoreRoom } from "./room-outage.mjs";

const passage = "The river bends south.";
const original = `# History trim\n\n${passage}\n`;
const offlineText = " A field note kept offline.";
const replyBody = "A reply written while the room was offline.";
const threadBody = "Keep the discussion on this passage.";
const path = "document.md";
const timeout = 60000;

export async function runHistoryTrim(deployment) {
  const { slug } = await deployment.publish({ title: "History trim recovery", source_format: "markdown", source: original });
  const api = `/api/documents/${slug}`;
  const history = `${api}/history`;
  const comments = `${api}/comments`;
  const documentUrl = new URL(`/docs/${slug}`, deployment.browserBase).href;
  const handle = "history-trim-peer";
  const name = "History Trim Peer";
  const accountId = deployment.postgres.seedRegisteredAccount({
    provider: "github", subject: `github:${handle}`, handle, displayName: name,
  });
  deployment.postgres.setDocumentGrant({ slug, accountId, role: "editor" });
  const peerCookie = sessionCookie({ dataDirectory: deployment.data, accountId, handle, name });

  function request(route, { method = "GET", body, cookie = deployment.cookie } = {}) {
    return fetch(new URL(route, deployment.base), {
      method, headers: { cookie, "x-librepaper-client": "1", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function read(route, options) {
    const response = await request(route, options);
    assert.ok(response.ok, `${route} returned ${response.status}: ${response.ok ? "" : await response.text()}`);
    return response.json();
  }
  const snapshot = () => deployment.snapshot(slug);
  const serverSource = async () => (await snapshot()).texts[path];
  const label = (name) => read(`${history}/current`, {
    method: "PATCH", body: { label: name, request_id: randomUUID() },
  });
  const trim = () => request(`${history}/trim`, { method: "POST", body: {} });
  async function assertTrimmed(labels) {
    const listed = (await read(history)).labels;
    for (const sha of labels) {
      assert.ok(!listed.some(label => label.sha === sha), `trimmed label ${sha} is absent from the list`);
      const response = await request(`${history}/${sha}`);
      assert.ok([404, 410].includes(response.status), `trimmed label ${sha} returned ${response.status}`);
    }
  }
  async function trimWithOneEditor() {
    const response = await until("trim after the peer socket closes", async () => {
      const response = await trim();
      return response.status !== 409 && response;
    }, timeout);
    assert.ok(response.ok, `history trim returned ${response.status}: ${response.ok ? "" : await response.text()}`);
    return response.json();
  }

  const { comment: thread } = await read(comments, {
    method: "POST", body: { type: "comment", body: threadBody, exact: passage, request_id: randomUUID() },
  });
  const { reply: earlierReply } = await read(comments, {
    method: "POST", body: { type: "reply", comment_id: thread.id, body: "Reply before trimming.", request_id: randomUUID() },
  });
  const replies = async () => (await read(`${comments}/${thread.id}/replies`)).replies;
  const fileId = thread.original_anchor.target.file_id;
  const threadState = async (source, expectedReplies) => {
    const { comments: rows } = await read(comments);
    assert.equal(rows.length, 1);
    const [current] = rows;
    assert.equal(current.id, thread.id);
    assert.equal(current.creator, thread.creator);
    assert.equal(current.body, threadBody);
    assert.equal(current.resolved, false);
    assert.deepEqual(current.original_anchor, thread.original_anchor);
    assert.equal(current.attachment.status, "exact");
    assert.equal(current.attachment.resolved_file_id, fileId);
    assert.deepEqual(current.attachment.resolved_range_utf16, [source.indexOf(passage), source.indexOf(passage) + passage.length]);
    assert.deepEqual((await replies()).map(({ id, creator, body }) => ({ id, creator, body })), expectedReplies);
    const tree = await snapshot();
    assert.equal(tree.files[path].id, fileId);
    assert.equal(tree.texts[path], source);
  };
  const labels = [(await label("Before offline trim")).sha];
  const browser = await chromium.launch({ executablePath: requireChromiumExecutable(), headless: true });
  try {
    async function open(cookie) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, ignoreHTTPSErrors: true });
      await context.addCookies([{
        name: "librepaper_session", value: cookie.slice(cookie.indexOf("=") + 1), url: deployment.browserBase,
      }]);
      await installRoomOutage(context);
      const page = await context.newPage();
      page.setDefaultTimeout(timeout);
      await page.goto(documentUrl);
      await page.locator(".cm-content").waitFor({ state: "visible" });
      return page;
    }
    const owner = await open(deployment.cookie);
    const peer = await open(peerCookie);
    const source = page => page.locator(".cm-content .cm-line").allTextContents().then(lines => lines.join("\n"));
    const waitSource = (page, expected) => until("exact source in editor", async () => await source(page) === expected, timeout);
    async function applyHistory(page, shortcut, expected, label) {
      const editor = page.locator(".cm-content");
      await editor.focus();
      assert.equal(await editor.evaluate(node => node === document.activeElement), true, `${label} requires editor focus`);
      await editor.press(shortcut);
      assert.equal(await source(page), expected, `${label} (${shortcut}) should update the editor immediately`);
      await until(`${label} saved`, async () => {
        assert.equal(await serverSource(), expected, `${label} should reach the server`);
        return true;
      }, timeout);
    }
    async function appendToPassage(page, text) {
      await page.locator(".cm-line").filter({ hasText: passage }).click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(text);
    }
    async function openComments(page) {
      if (!(await page.getByRole("tab", { name: "Comments", exact: true }).isVisible())) {
        await page.locator('.sidebar-activity button[aria-label^="Collaboration"]').click();
      }
      await page.getByRole("tab", { name: "Comments", exact: true }).click();
      return page.locator(".comment-card").filter({ hasText: threadBody });
    }
    async function assertPassageMarks(page) {
      const verify = (selector) => until("the passage is marked in the editor", async () =>
        (await page.locator(selector).allTextContents()).join("") === passage, timeout);
      await verify(`.cm-content [data-comment-id="${thread.id}"]`);
      const visual = page.locator('.editor-mode-picker button[data-mode="visual"]');
      const source = page.locator('.editor-mode-picker button[data-mode="source"]');
      await visual.click();
      await verify(`.ProseMirror [data-review-comment="${thread.id}"]`);
      await source.click();
      await waitSource(page, await serverSource());
    }
    const pendingReply = peer.getByRole("region", { name: "Unconfirmed comments" }).locator("details").filter({ hasText: replyBody });
    await assertPassageMarks(owner);

    // The public trim endpoint excludes a second connected editor.
    await owner.locator(`nav .presence-jump[data-tip="${name}"]`).waitFor();
    const refused = await trim();
    assert.equal(refused.status, 409, await refused.text());
    assert.equal((await read(`${history}/${labels[0]}`)).texts[path], original);
    assert.equal(await serverSource(), original);

    const peerCard = await openComments(peer);
    await peerCard.getByText(threadBody, { exact: true }).click();
    // Replies fall back to HTTP when the room socket drops. Fail only
    // this peer's reply POST, leaving reads available through the reload.
    const commentEndpoint = `**${comments}`;
    let failedReplyPosts = 0;
    const failReply = (route) => {
      const request = route.request();
      if (request.method() !== "POST" || request.postDataJSON()?.type !== "reply") return route.continue();
      failedReplyPosts++;
      return route.fulfill({ status: 503, json: { error: "Offline reply test outage" } });
    };
    await peer.route(commentEndpoint, failReply);
    await disconnectRoom(peer);
    await peer.locator(".presence-offline").waitFor({ state: "visible" });
    await appendToPassage(peer, offlineText);
    const offlineSource = original.replace(passage, passage + offlineText);
    await waitSource(peer, offlineSource);
    // Ctrl-S reports nothing while the debounced cache write is pending.
    await peer.waitForFunction(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    await peer.keyboard.press("Control+s");
    await peer.getByText("Your latest changes are in this browser only", { exact: false }).waitFor();
    await peerCard.getByRole("button", { name: "Reply", exact: true }).click();
    const replyInput = peer.getByRole("textbox", { name: "Reply", exact: true });
    await replyInput.fill(replyBody);
    await replyInput.press("Enter");
    await pendingReply.getByText("Reply not sent", { exact: true }).waitFor();
    await until("peer reply HTTP fallback was refused", () => failedReplyPosts === 1, timeout);
    const drafts = () => peer.evaluate(key => JSON.parse(localStorage.getItem(key) || "[]"), `librepaper-submissions-${slug}`);
    const draft = (await drafts()).find(({ message }) => message.body === replyBody);
    assert.equal(draft?.message.comment_id, thread.id);
    assert.ok(draft.message.temp_id);
    assert.equal(draft.message.request_id, draft.message.temp_id, "the outbox keeps a stable request ID");
    assert.equal(await serverSource(), original);
    assert.deepEqual((await replies()).map(({ id }) => id), [earlierReply.id]);

    const trimmed = await trimWithOneEditor();
    assert.ok(trimmed.versions > 0);
    await assertTrimmed(labels);
    await deployment.restart();
    await owner.reload();
    await waitSource(owner, original);
    // Prove the exact local copy and pending reply survive reopening before
    // allowing the room to reconnect after the restart.
    await peer.reload();
    await waitSource(peer, offlineSource);
    await openComments(peer);
    await pendingReply.waitFor();
    assert.deepEqual((await drafts()).find(({ message }) => message.body === replyBody)?.message, draft.message);
    await peer.unroute(commentEndpoint, failReply);
    await restoreRoom(peer);
    const recovery = await until("offline source arrives or stays visibly recoverable", async () => {
      if (await serverSource() === offlineSource) return "delivered";
      const explanation = peer.getByText("This project could not finish loading on this device.", { exact: false });
      if (await explanation.isVisible() && await source(peer) === offlineSource) {
        return "local";
      }
      return false;
    }, timeout);
    const durableSource = recovery === "delivered" ? offlineSource : original;
    if (recovery === "delivered") await waitSource(owner, durableSource);
    await openComments(peer);
    if (!(await replies()).some(reply => reply.body === replyBody)) {
      await pendingReply.locator("summary").click();
      await pendingReply.getByRole("button", { name: "Retry", exact: true }).click();
    }
    const deliveredReply = await until("pending reply delivered", async () =>
      (await replies()).find(reply => reply.body === replyBody), timeout);
    assert.equal(deliveredReply.creator, name);
    assert.equal(deliveredReply.id, draft.message.temp_id, "retry keeps the original reply ID");
    await pendingReply.waitFor({ state: "hidden" });
    await until("confirmed reply clears the saved draft", async () =>
      !(await drafts()).some(({ message }) => message.temp_id === draft.message.temp_id), timeout);
    const expectedReplies = [earlierReply, deliveredReply].map(({ id, creator, body }) => ({ id, creator, body }));
    await threadState(durableSource, expectedReplies);
    if (recovery === "local") {
      // Reopen in the same browser context with the room blocked. The failed
      // join must have left the saved local edit recoverable from disk.
      await disconnectRoom(peer);
      await peer.reload();
      await until("offline source survives reload after the rejected rejoin", async () => {
        assert.equal(await source(peer), offlineSource);
        return true;
      }, timeout);
      await threadState(original, expectedReplies);
    }
    console.log(`history trim e2e: offline source ${recovery === "delivered" ? "delivered to the server" : "recovered from the browser cache after reload"}`);

    // Two fresh checkpoints each survive edit/undo and restore, then become
    // unavailable after the next trim. Keeping the peer connected during
    // the first refusal above is the only supported active-active trim path.
    await peer.close();
    await owner.reload();
    await waitSource(owner, durableSource);
    for (const cycle of [1, 2]) {
      await owner.locator(".cm-content[contenteditable=true]").waitFor();
      await owner.locator("nav .presence .presence-offline").waitFor({ state: "hidden" });
      const checkpoint = await label(`After trim checkpoint ${cycle}`);
      const addition = ` Cycle ${cycle}.`;
      const changed = durableSource.split("\n").map(line => line.includes(passage) ? line + addition : line).join("\n");
      await appendToPassage(owner, addition);
      assert.equal(await source(owner), changed, `cycle ${cycle} local edit`);
      await until(`cycle ${cycle} changed source saved`, async () => {
        assert.equal(await serverSource(), changed);
        return true;
      }, timeout);
      await applyHistory(owner, "Control+z", durableSource, `cycle ${cycle} undo`);
      await threadState(durableSource, expectedReplies);
      await applyHistory(owner, "Control+y", changed, `cycle ${cycle} redo`);
      const head = await label(`Restore precondition ${cycle}`);
      const headRow = (await read(history)).labels.find(row => row.sha === head.sha);
      assert.ok(headRow?.frontier);
      await read(`${api}/restore`, {
        method: "POST", body: { sha: checkpoint.sha, expected_frontier: headRow.frontier, request_id: randomUUID() },
      });
      await waitSource(owner, durableSource);
      await threadState(durableSource, expectedReplies);
      labels.push(checkpoint.sha, head.sha);
      await trimWithOneEditor();
      await assertTrimmed(labels);
      await owner.reload();
      await waitSource(owner, durableSource);
      await threadState(durableSource, expectedReplies);
      await assertPassageMarks(owner);
    }
    console.log("history trim e2e: reply delivered once and two fresh restore and trim cycles passed");
  } finally {
    await browser.close();
  }
}
