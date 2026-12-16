import assert from "node:assert/strict";

/** Browser regressions for ProseMirror review decorations and clean mode. */
export async function checkReview(page) {
  const source = String.raw`\documentclass{article}
\begin{document}
Alpha comment-highlight and tracked addition.

Beta paragraph.
\end{document}`;
  const from = source.indexOf("Alpha");
  const to = source.indexOf("comment-highlight") + "comment-highlight".length;
  const addedFrom = source.indexOf("tracked addition");
  const review = {
    source,
    format: "latex",
    comments: [
      { id: "comment-1", from, to: from + "Alpha".length, highlight: false, color: null, selected: false },
      { id: "highlight-1", from: source.indexOf("comment-highlight"), to, highlight: true, color: "#ffcc00", selected: true },
    ],
  };
  await page.evaluate(async ({ source, comments }) => {
    window.reviewEvents = [];
    await window.mountCustomPaper("latex", source, "default", {
      annotating: true, tracking: true, me: {who:"writer", author:"Writer"},
      oncleanview: value => window.editorComponent().$set({ cleanView: value }),
      oncomment: id => window.reviewEvents.push(["comment", id]),
      onchangeselect: id => window.reviewEvents.push(["change", id]),
      onannotate: (action, selection) => window.reviewEvents.push([action, selection]),
    });
    window.editorComponent().$set({ authorship: { authors: new Map([[window.activePeer(), { name: "Writer", accountId: "writer", firstSeen: new Date(), agent: false }]]), only: null } });
    window.editorComponent().setCommentMarks(comments.map(entry => ({ ...entry, file: window.activeFile() })));
  }, review);
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor();
  const note = page.locator('[data-review-comment="comment-1"]');
  await note.click();
  await page.locator(".pm-review-author").first().waitFor();
  assert.equal(await page.locator(".pm-review-highlight").evaluate(el => el.style.getPropertyValue("--pm-review-color").trim()), "#ffcc00");
  assert.deepEqual(await page.evaluate(() => window.reviewEvents), [["comment", "comment-1"]]);
  await page.evaluate(({from,to}) => window.editorComponent().selectIn(window.activeFile(), from, to), {from, to});
  await page.locator(".pm-app-annotation-tools button").first().click();
  const [action, selection] = await page.evaluate(() => window.reviewEvents.at(-1));
  assert.equal(action, "comment");
  assert.deepEqual([selection.from, selection.to], [from, to]);

  await page.evaluate(at => window.editorComponent().selectIn(window.activeFile(),at,at+7), addedFrom);
  await page.keyboard.type("new");
  const edited = source.replace("tracked addition","new addition");
  assert.equal(await page.evaluate(() => window.currentText()), edited);
  await page.locator(".pm-review-added").first().waitFor();
  await page.locator(".pm-review-removed").first().waitFor();
  const ids = () => page.evaluate(() => window.changes().map(change => change.id));
  const pending = await ids();
  assert.ok(pending.length);
  await page.locator(".pm-review-added").first().click();
  assert.equal(await page.evaluate(() => window.reviewEvents.at(-1)[0]), "change");
  const clean = page.locator("[data-pm-clean-view]");
  await clean.click();
  await page.waitForFunction(() => !document.querySelector(".pm-review-comment, .pm-review-highlight, .pm-review-author, .pm-review-added, .pm-review-removed"));
  assert.equal(await page.locator("[data-pm-tracking-status]").textContent(), "Tracking changes");
  assert.equal(await page.locator(".pm-app-annotation-tools").count(), 0);
  assert.equal(await page.evaluate(() => window.currentText()), edited);
  assert.deepEqual(await ids(), pending);
  await page.evaluate(() => window.caretAt("Beta",4));
  await page.keyboard.type("X");
  assert.equal(await page.evaluate(() => window.currentText()), edited.replace("Beta","BetaX"));
  await clean.click();
  await note.waitFor();
  await page.locator(".pm-review-added").first().waitFor();

  for (const approve of [true,false]) {
    await page.evaluate(async source => window.mountCustomPaper("latex",source,"default", {suggestOnly:true,me:{who:"writer",author:"Writer"}}), source);
    await editor.waitFor();
    await page.evaluate(() => window.caretAt("Beta", 4));
    await page.keyboard.type("X");
    await page.locator(".pm-review-added").first().waitFor();
    const [id] = await ids();
    assert.ok(id);
    assert.equal(await page.evaluate(({id,approve}) => window.decide(id,approve),{id,approve}), true);
    assert.equal(await page.evaluate(() => window.currentText()), approve ? source.replace("Beta","BetaX") : source);
    assert.deepEqual(await ids(), []);
  }
}
