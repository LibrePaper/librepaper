import { checkWritingSimultaneous } from "./writing-simultaneous.mjs";
import { until } from "../../web/tests/helpers/deployment.mjs";
import { checkWritingIme } from "./writing-ime.mjs";
import assert from "node:assert/strict";

async function sourceText(page) {
  const lines = await page.locator(".cm-content .cm-line").allTextContents();
  return lines.join("\n");
}

/** Exercise separate visual/source authors, with each author undoing their own change. */
export async function checkWritingPeer(page, peer, source, format, savedSource) {
  assert.ok(["latex", "typst", "markdown", "quarto"].includes(format), `Unsupported writing format: ${format}`);
  const ownerMode = page.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  const peerMode = peer.locator("#reader-source .editor-mode-picker button[data-mode='visual']");
  assert.equal(await ownerMode.getAttribute("aria-pressed"), "true", `${format}: owner starts Visual`);
  assert.equal(await peerMode.getAttribute("aria-pressed"), "true", `${format}: peer starts Visual`);
  const ownerEditor = page.locator(".pm-paper .ProseMirror");
  const peerEditor = peer.locator(".pm-paper .ProseMirror");
  await ownerEditor.waitFor({ state: "visible" });
  await peerEditor.waitFor({ state: "visible" });
  await peer.locator("#reader-source .editor-mode-picker button[data-mode='source']").click();
  const peerSource = peer.locator(".cm-content");
  await peerSource.waitFor({ state: "visible" });

  const originalPassage = ownerEditor.locator("p").filter({ hasText: "Suppose that" }).first();
  await originalPassage.waitFor({ state: "visible" });
  await originalPassage.click();
  await page.keyboard.press("Home");

  const visualEdited = source.replace("Suppose that $X$ is observed.", "Carefully Suppose that $X$ is observed.");

  const priorLineText = "This section provides context for the study.";
  const peerLine = peer.locator(".cm-line").filter({ hasText: priorLineText }).first();
  await peerLine.waitFor({ state: "visible" });
  await peerLine.click();
  await peer.keyboard.press("End");
  await Promise.all([page.keyboard.type("Carefully "), peer.keyboard.type(" It frames the question.")]);
  const concurrent = visualEdited.replace(priorLineText, `${priorLineText} It frames the question.`);
  await page.waitForFunction(expected => document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source === expected, concurrent);

  await peer.waitForFunction(() => document.querySelector(".cm-content")?.textContent.includes("Carefully Suppose that"));
  assert.equal(await sourceText(peer), concurrent, `${format}: combined source`);

  // Undo the Visual author's own insertion while retaining the peer's remote
  // source edit. The Source author then independently undoes their addition.
  // Interleaved remote transactions can split a local typing group.
  for (let i = 0; i < "Carefully ".length; i++) {
    await page.keyboard.press("Control+z");
    if (await originalPassage.evaluate(el => el.textContent.trimStart().startsWith("Suppose"))) break;
  }
  const afterOwnerUndo = source.replace(priorLineText, `${priorLineText} It frames the question.`);
  await page.waitForFunction(expected => document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source === expected, afterOwnerUndo);
  await peer.waitForFunction(expected => [...document.querySelectorAll(".cm-content .cm-line")].map(n => n.textContent).join("\n") === expected, afterOwnerUndo);
  assert.equal(await sourceText(peer), afterOwnerUndo, `${format}: owner undo preserves peer source edit`);
  for (let i = 0; i < " It frames the question.".length; i++) {
    await peer.keyboard.press("Control+z");
    if (await peerLine.textContent() === priorLineText) break;
  }
  await page.waitForFunction(expected => document.querySelector(".pm-paper")?.pmV2?.getSnapshot().source === expected, source);
  assert.equal(await sourceText(peer), source, `${format}: peer undo restores exact full source`);
  await peerMode.click();
  await peerEditor.waitFor({ state: "visible" });
  await ownerEditor.waitFor({ state: "visible" });
  await until("original source persisted", async () => await savedSource() === source, 15000);
  assert.equal(await savedSource(), source, `${format}: both peers return to exact original source`);
  await checkWritingSimultaneous(page, peer, source, format, savedSource);
  await checkWritingIme(page, peer, source, format, savedSource);
}
