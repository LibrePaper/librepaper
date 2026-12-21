import { checkQ2Visual, q2VisualAssets } from "./q2-visual-matrix.mjs";
import { checkV2TableNavigation } from "../../../tools/pm/v2-table-navigation-browser.mjs";
import { checkV2Explore } from "../../../tools/pm/v2-explore-browser.mjs";
import { checkWriting } from "../../../tools/pm/v2-writing-browser.mjs";
import { checkWritingSelections } from "../../../tools/pm/v2-writing-selections-browser.mjs";
import { checkStructure } from "../../../tools/pm/v2-writing-structure.mjs";
import { checkWritingPeers } from "../../../tools/pm/v2-writing-peers.mjs";
import { checkV2Outputs } from "../../../tools/pm/v2-outputs-browser.mjs";
import { checkV2Touch } from "../../../tools/pm/v2-touch-browser.mjs";
import { checkV2Display } from "../../../tools/pm/v2-display-browser.mjs";
import { checkV2Citation } from "../../../tools/pm/v2-citation-browser.mjs";
import { checkV2AppBench } from "../../../tools/pm/v2-app-bench.mjs";
import { checkV2Recovery } from "../../../tools/pm/v2-recovery-browser.mjs";
import { checkV2Preview } from "../../../tools/pm/v2-preview-browser.mjs";
import { checkV2Lists } from "../../../tools/pm/v2-lists-browser.mjs";
import { checkV2Annotations } from "../../../tools/pm/v2-annotations-browser.mjs";
import { checkV2Org } from "../../../tools/pm/v2-org-browser.mjs";
import { checkV2Search } from "../../../tools/pm/v2-search-browser.mjs";
import { checkV2CopySource } from "../../../tools/pm/v2-copy-source-browser.mjs";
import { checkV2Styles } from "../../../tools/pm/v2-styles-browser.mjs";
import { checkV2PeerReview } from "../../../tools/pm/v2-peer-review-browser.mjs";
import { checkV2Review } from "../../../tools/pm/v2-review-browser.mjs";
import { checkV2Vim } from "../../../tools/pm/v2-vim-browser.mjs";
import { checkV2FigureTex } from "../../../tools/pm/v2-figuretex-browser.mjs";
import { checkV2Peers } from "../../../tools/pm/v2-peers-browser.mjs";
import { checkV2PeerFuzz } from "../../../tools/pm/v2-peer-fuzz.mjs";
import { checkV2Figure } from "../../../tools/pm/v2-figure-browser.mjs";
import { checkV2Bridge } from "../../../tools/pm/v2-bridge-browser.mjs";
import { checkConcurrentPeer } from "../../../tools/pm/concurrent-peer.mjs";
import { checkProofing } from "../../../tools/pm/proofing-browser.mjs";
import { checkOrca } from "../../../tools/pm/orca-browser.mjs";
import { createDesktopLinuxTrial } from "../../../tools/pm/desktop-linux.mjs";
import { checkNativeIme } from "../../../tools/pm/native-ime.mjs";
// Verify the ProseMirror surface stays connected to the same collaborative
// document as the existing CodeMirror editor.
import assert from "node:assert/strict";
import { build } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { createServer } from "node:http";

import { fileURLToPath } from "node:url";
import { dirname, join, sep } from "node:path";
import { rmSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { loroAlias, contentType } from "../helpers/loro.mjs";
import { requireChromiumExecutable } from "../helpers/browser-executable.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(dirname(dirname(here)));

async function checkVisualSourcePlan(page) {
  const result = await page.evaluate(() => {
    const host = document.createElement("div");
    document.body.append(host);
    const accepted = [];
    const editor = window.createNativeVisualEditor(host, {
      source: "a😀bc",
      onChange(plan) {
        accepted.push(plan.source);
        return true;
      },
    });
    try {
      const rejectedNewline = editor.applyPlan({
        source: "a😀\r\nbc",
        changes: [{ from: 3, to: 3, expected: "", insert: "\r\n" }],
      });
      const splitEmoji = editor.applyPlan({
        source: "aX\ude00bc",
        changes: [{ from: 1, to: 2, expected: "\ud83d", insert: "X" }],
      });
      const applied = editor.applyPlan({
        source: "a🚀XYBc",
        changes: [
          { from: 1, to: 3, expected: "😀", insert: "🚀" },
          { from: 3, to: 3, expected: "", insert: "X" },
          { from: 3, to: 3, expected: "", insert: "Y" },
          { from: 3, to: 4, expected: "b", insert: "B" },
        ],
      });
      return { rejectedNewline, splitEmoji, applied, projected: editor.getSource(), accepted };
    } finally {
      editor.destroy();
      host.remove();
    }
  });
  assert.deepEqual(result, {
    rejectedNewline: false, splitEmoji: false, applied: true, projected: "a🚀XYBc", accepted: ["a🚀XYBc"],
  });
}

async function checkQuartoItalicReplacement(page) {
  const result = await page.evaluate(() => {
    const host = document.createElement("div");
    document.body.append(host);
    const editor = window.createNativeVisualEditor(host, {
      format: "quarto",
      source: "*Second project image.*\n\nFollowing paragraph.\n",
      onChange: () => true,
    });
    try {
      const { view } = editor;
      const selection = view.state.selection.constructor.create(view.state.doc, 1, 1 + "Second project image.".length);
      view.dispatch(view.state.tr.setSelection(selection));
      const spaces = [];
      for (const character of "Second local image.") {
        const { from, to } = view.state.selection;
        view.props.handleTextInput(view, from, to, character);
        if (character === " ") spaces.push(editor.getSource().split("\n")[0]);
      }
      return {
        spaces,
        source: editor.getSource(),
        emphasis: [...host.querySelectorAll("em")].map(node => node.textContent),
        caret: view.state.selection.$head.parentOffset,
      };
    } finally {
      editor.destroy();
      host.remove();
    }
  });
  assert.deepEqual(result, {
    spaces: ["*Second* ", "*Second local* "],
    source: "*Second local image.*\n\nFollowing paragraph.\n",
    emphasis: ["Second local image."],
    caret: "Second local image.".length,
  });
}

async function checkBackwardSelectionAcrossModes(page) {
  const source = "Alpha🙂é beta.\n\nFollowing paragraph.";
  const expected = { anchor: 13, head: 5 };
  const visual = page.locator(".pmv2-content");
  const sourcePane = page.locator(".editorhost .cm-content");
  const assertSelection = async () => {
    const selection = await page.evaluate(() => {
      const { anchor, head } = window.editorComponent().activeSelection();
      return { anchor, head };
    });
    assert.deepEqual(selection, expected);
    assert.equal(await page.evaluate(() => window.currentText()), source);
  };

  await page.evaluate(source => window.mountCustomPaper("markdown", source), source);
  await visual.waitFor({ state: "visible" });
  await page.evaluate(({ anchor, head }) => window.editorComponent().selectIn(window.activeFile(), anchor, head), expected);
  await assertSelection();
  await page.evaluate(() => window.switchSource(false));
  await sourcePane.waitFor({ state: "visible" });
  await assertSelection();
  assert.equal(await page.evaluate(() => window.editorComponent().text(window.activeFile())), source);
  await page.evaluate(() => window.switchSource(true));
  await visual.waitFor({ state: "visible" });
  await assertSelection();

  await page.evaluate(() => window.switchSource(false));
  await sourcePane.waitFor({ state: "visible" });
  await sourcePane.focus();
  await page.keyboard.press("x");
  assert.equal(await page.evaluate(() => window.currentText()), "Alphax.\n\nFollowing paragraph.");

  await page.keyboard.press("Control+z");
  await page.waitForFunction(({ source, expected }) => {
    const { anchor, head } = window.editorComponent().activeSelection();
    return window.currentText() === source && anchor === expected.anchor && head === expected.head;
  }, { source, expected });
  await assertSelection();
}

async function checkRenameAcrossVisualFormats(page) {
  const initial = "Selected sentence.";
  const visual = page.locator(".pmv2-content");
  const source = page.locator(".editorhost .cm-content");
  await page.evaluate(text => window.mountCustomPaper("markdown", text), initial);
  await visual.getByText(initial, { exact: true }).waitFor();
  const select = () => {
    window.editorComponent().selectIn(window.activeFile(), 8, 0);
  };
  const assertSelection = () => page.waitForFunction(() => {
    const selection = window.editorComponent().activeSelection();
    return selection?.anchor === 8 && selection.head === 0;
  });
  const rename = path => page.evaluate(path => {
    window.renameCurrentFile(path);
    return window.editorComponent().activeSelection();
  }, path);

  await page.evaluate(select);
  await page.waitForFunction(() => window.currentEditorCursor());
  assert.equal(await rename("moved.md"), null);
  await assertSelection();
  const waitForVisualFocus = () => page.waitForFunction(() =>
    document.activeElement?.classList.contains("pmv2-content") && window.currentEditorCursor());
  await waitForVisualFocus();
  await page.keyboard.press("x");
  assert.equal(await page.evaluate(() => window.currentText()), "x sentence.");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(initial => window.currentText() === initial, initial);
  await page.evaluate(select);

  assert.equal(await rename("paper.txt"), null);
  await source.getByText(initial, { exact: true }).waitFor();
  await assertSelection();

  assert.equal(await rename("moved.txt"), null);
  await assertSelection();
  assert.match(await source.getAttribute("aria-label"), /moved\.txt/);

  assert.equal(await rename("renamed.md"), null);
  await visual.getByText(initial, { exact: true }).waitFor();
  await source.waitFor({ state: "hidden" });
  await assertSelection();
  await waitForVisualFocus();
  await page.keyboard.press("x");
  assert.equal(await page.evaluate(() => window.currentText()), "x sentence.");
  await page.keyboard.press("Control+z");
  await page.waitForFunction(initial => window.currentText() === initial, initial);

  assert.equal(await rename("edited.txt"), null);
  await source.getByText(initial, { exact: true }).waitFor();
  await source.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("x");
  assert.equal(await page.evaluate(() => window.currentText()), initial + "x");

  await page.evaluate(() => {
    const button = document.createElement("button");
    button.id = "rename-focus-control";
    button.textContent = "Outside editor";
    document.querySelector(".editorhost").before(button);
  });
  await page.locator("#rename-focus-control").click();
  assert.equal(await rename("unfocused.md"), null);
  await visual.getByText(initial + "x", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), "rename-focus-control");
  assert.equal(await page.evaluate(() => window.currentEditorCursor()), null);
}

async function checkSourceAfterTextReplacement(page) {
  const initial = "Original text.";
  const visual = page.locator(".pmv2-content");
  const source = page.locator(".editorhost .cm-content");

  for (const cached of [false, true]) {
    await page.evaluate(text => window.mountCustomPaper("markdown", text), initial);
    await visual.waitFor({ state: "visible" });
    if (cached) {
      await page.evaluate(() => window.switchSource(false));
      await source.waitFor({ state: "visible" });
      await page.evaluate(() => window.switchSource(true));
      await visual.waitFor({ state: "visible" });
    }

    const replacement = cached ? "Updated text.\r\nAnother line." : "Updated text.";
    const normalized = cached ? "Updated text.\nAnother line." : replacement;
    const { textId, staleSelection } = await page.evaluate(text => {
      const textId = window.replaceCurrentText(text);
      return { textId, staleSelection: window.editorComponent().activeSelection() };
    }, replacement);
    assert.equal(staleSelection, null);
    await visual.getByText("Updated text.", { exact: !cached }).waitFor();
    await page.waitForFunction(id => window.editorComponent().activeSelection()?.textBinding === id, textId);
    await page.evaluate(() => window.switchSource(false));
    await source.waitFor({ state: "visible" });
    const selection = await page.evaluate(() => {
      const editor = window.editorComponent();
      editor.selectIn(window.activeFile(), 0, 7, { focus: true });
      const { anchor, head, textBinding } = editor.activeSelection();
      return { anchor, head, textBinding };
    });
    assert.deepEqual(selection, { anchor: 0, head: 7, textBinding: textId });
    assert.equal(await page.evaluate(() => window.editorComponent().text(window.activeFile())), normalized);
    assert.equal(await page.evaluate(() => window.currentText()), normalized);

    await page.keyboard.press("x");
    assert.equal(await page.evaluate(() => window.currentText()), "x" + normalized.slice(7));
  }

  // Replace the text while Source is still mounted on the previous container.
  const next = "Replaced while Source was open.";
  assert.deepEqual(await page.evaluate(() => {
    const editor = window.editorComponent();
    editor.selectIn(window.activeFile(), 0, 5);
    window.replacementNotices = [];
    editor.$set({ onchange: () => {
      const selection = editor.activeSelection();
      window.replacementNotices.push({
        text: editor.text(window.activeFile()), binding: selection?.textBinding,
        anchor: selection?.anchor, head: selection?.head,
      });
    } });
    const { anchor, head } = editor.activeSelection();
    return { anchor, head };
  }), { anchor: 0, head: 5 });
  const { textId, stale } = await page.evaluate(text => {
    const textId = window.replaceCurrentText(text);
    const stale = window.editorComponent().replaceOutcome(window.activeFile(), [{ from: 0, to: 0, insert: "STALE" }]).accepted;
    return { textId, stale };
  }, next);
  assert.equal(stale, false);
  await source.getByText(next, { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.currentText()), next);
  assert.deepEqual(await page.evaluate(() => {
    window.editorComponent().$set({ onchange: undefined });
    const notices = window.replacementNotices;
    delete window.replacementNotices;
    return notices;
  }), [{ text: next, binding: textId, anchor: 0, head: 0 }]);

  const binding = await page.evaluate(() => {
    const editor = window.editorComponent();
    editor.selectIn(window.activeFile(), 0, 0, { focus: true });
    return editor.activeSelection()?.textBinding;
  });
  assert.equal(binding, textId);
  await page.keyboard.press("y");
  assert.equal(await source.textContent(), "y" + next);
  assert.equal(await page.evaluate(() => window.currentText()), "y" + next);
}

async function checkBackwardSelectionAcrossRemoteBatch(page) {
  const source = "Alpha beta gamma.";
  const updated = "Alpha new beta gamma extra.";
  const visual = page.locator(".pmv2-content");
  const readSelection = () => page.evaluate(() => {
    const { anchor, head } = window.editorComponent().activeSelection();
    return { anchor, head };
  });

  await page.evaluate(source => window.mountCustomPaper("markdown", source), source);
  await visual.waitFor({ state: "visible" });
  await page.evaluate(() => window.editorComponent().selectIn(window.activeFile(), 10, 6));
  assert.deepEqual(await readSelection(), { anchor: 10, head: 6 });

  await page.evaluate(() => window.remoteInsertBatch([
    { at: 16, text: " extra" },
    { at: 5, text: " new" },
  ]));
  await visual.getByText(updated, { exact: true }).waitFor({ state: "visible" });
  assert.equal(await page.evaluate(() => window.currentText()), updated);
  assert.deepEqual(await readSelection(), { anchor: 14, head: 10 });
}

async function checkBackwardSelectionAfterReopeningFile(page) {
  const source = "Alpha beta gamma.";
  const otherSource = "Another file.";
  const visual = page.locator(".pmv2-content");
  const sourcePane = page.locator(".editorhost .cm-content");
  const readSelection = () => page.evaluate(() => {
    const { anchor, head } = window.editorComponent().activeSelection();
    return { anchor, head };
  });

  await page.evaluate(source => window.mountCustomPaper("markdown", source), source);
  await page.evaluate(() => window.switchSource(false));
  await sourcePane.waitFor({ state: "visible" });
  const originalFile = await page.evaluate(() => window.activeFile());
  await page.evaluate(() => window.editorComponent().selectIn(window.activeFile(), 10, 6));
  assert.deepEqual(await readSelection(), { anchor: 10, head: 6 });

  const otherFile = await page.evaluate(source => window.addTestFile("other.md", source), otherSource);
  await page.evaluate(file => window.showTestFile(file, "markdown"), otherFile);
  await page.evaluate(file => window.remoteInsert("new ", 0, file), originalFile);
  await page.evaluate(file => window.remoteInsert("?", 14, file), originalFile);
  await page.evaluate(({ file, at }) => window.remoteInsert("!", at, file), {
    file: originalFile, at: "new ".length + source.length + 1,
  });
  await page.evaluate(() => window.switchSource(true));
  await visual.getByText(otherSource, { exact: true }).waitFor({ state: "visible" });

  await page.evaluate(file => window.showTestFile(file, "markdown"), originalFile);
  await visual.getByText("new Alpha beta? gamma.!", { exact: true }).waitFor({ state: "visible" });
  assert.deepEqual(await readSelection(), { anchor: 14, head: 10 });
}

async function checkVisualWriter(page) {
  const source = "Alpha beta.\n\nFollowing paragraph.";
  const inserted = source.replace("Alpha", "Alpha🙂é");
  const visual = page.locator(".pmv2-content");
  const sourceEditor = page.locator(".editorhost .cm-editor");
  const mount = async (tracking = false) => {
    await page.evaluate(({ source, tracking }) => window.mountCustomPaper("markdown", source, "default", {
      tracking, me: { who: "writer", author: "Writer" },
    }), { source, tracking });
    await visual.waitFor({ state: "visible" });
    assert.equal(await sourceEditor.count(), 0, "fresh Visual mount does not create a Source editor");
    await page.evaluate(() => window.observeVisualWrites());
  };
  const read = () => page.evaluate(() => window.readVisualWrites());
  const assertSource = (result, expected) => {
    assert.equal(result.source, expected);
    const from = expected.indexOf("paragraph");
    assert.deepEqual(result.anchor, { from, to: from + "paragraph".length, exact: "paragraph" });
  };
  const type = insert => page.evaluate(insert => window.typeVisualText(insert), insert);
  const caret = () => page.evaluate(() => window.caretAt("Alpha", 5));
  const selectBeta = () => page.evaluate(() => window.editorComponent().selectIn(window.activeFile(), 6, 10));
  const assertTransition = (result, expected) => {
    assertSource(result, expected);
    assert.equal(result.textBatches, 1, "one committed Loro text batch");
  };
  const assertSwitch = (result, expected) => {
    assertSource(result, expected);
    assert.equal(result.textBatches, 0, "switching editor modes emits no Loro text batches");
  };

  await mount();
  assert.equal(await caret(), true);
  await type("🙂é");
  const insertion = await read();
  assertTransition(insertion, inserted);
  await page.keyboard.press("Control+z");
  assertTransition(await read(), source);
  await page.keyboard.press("Control+Shift+z");
  assertTransition(await read(), inserted);
  await page.evaluate(() => window.switchSource(false));
  await sourceEditor.waitFor({ state: "visible" });
  await sourceEditor.getByText("Alpha🙂é beta.", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await visual.count(), 0, "Source mode detaches the Visual editor");
  assertSwitch(await read(), inserted);
  await page.evaluate(() => window.switchSource(true));
  await visual.getByText("Alpha🙂é beta.", { exact: true }).waitFor({ state: "visible" });
  assert.equal(await sourceEditor.count(), 0, "returning to Visual detaches the Source editor");
  assertSwitch(await read(), inserted);

  await mount(true);
  assert.equal(await caret(), true);
  await type("X");
  const trackedSource = source.replace("Alpha", "AlphaX");
  const tracked = await read();
  assertTransition(tracked, trackedSource);
  const tracking = () => page.evaluate(() => window.changes().map(({ who, inserted, deleted }) => ({ who, inserted, deleted })));
  assert.deepEqual(await tracking(), [{ who: "writer", inserted: "X", deleted: "" }]);
  await page.keyboard.press("Control+z");
  assertTransition(await read(), source);
  assert.deepEqual(await tracking(), []);
  await page.keyboard.press("Control+Shift+z");
  assertTransition(await read(), trackedSource);
  assert.deepEqual(await tracking(), [{ who: "writer", inserted: "X", deleted: "" }]);

  for (const tracked of [false, true]) {
    for (const replacement of ["new", ""]) {
      await mount(tracked);
      await selectBeta();
      if (replacement) await type(replacement);
      else await page.keyboard.press("Backspace");
      const edited = source.replace("beta", replacement);
      const records = tracked ? [{ who: "writer", inserted: replacement, deleted: "beta" }] : [];
      assertTransition(await read(), edited);
      assert.deepEqual(await tracking(), records);
      await page.keyboard.press("Control+z");
      assertTransition(await read(), source);
      assert.deepEqual(await tracking(), []);
      await page.keyboard.press("Control+Shift+z");
      assertTransition(await read(), edited);
      assert.deepEqual(await tracking(), records);
    }
  }

  await mount();
  assert.equal(await caret(), true);
  await page.evaluate(() => {
    window.typeVisualText("X");
    window.typeVisualText("Y");
  });
  const typedOnce = source.replace("Alpha", "AlphaX");
  const typedTwice = source.replace("Alpha", "AlphaXY");
  const typed = await read();
  assertSource(typed, typedTwice);
  assert.equal(typed.textBatches, 2, "consecutive typing commits two Loro text batches");
  assert.deepEqual(typed.rangesByBatch, [
    [{ from: 5, to: 5, insert: "X" }],
    [{ from: 6, to: 6, insert: "Y" }],
  ]);
  await visual.evaluate(element => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "paste");
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  const pasted = source.replace("Alpha", "AlphaXYpaste");
  assertTransition(await read(), pasted);
  await type("Z");
  const typedAfterPaste = source.replace("Alpha", "AlphaXYpasteZ");
  assertTransition(await read(), typedAfterPaste);
  for (const expected of [pasted, typedTwice, source]) {
    await page.keyboard.press("Control+z");
    assertTransition(await read(), expected);
  }
  for (const expected of [typedTwice, pasted, typedAfterPaste]) {
    await page.keyboard.press("Control+Shift+z");
    assertTransition(await read(), expected);
  }

  await mount(true);
  assert.equal(await caret(), true);
  await type("X");
  assertTransition(await read(), typedOnce);
  await page.evaluate(() => window.editorComponent().selectIn(window.activeFile(), 7, 11));
  await page.keyboard.press("Control+b");
  const bold = typedOnce.replace("beta", "**beta**");
  const formatted = await read();
  assertTransition(formatted, bold);
  assert.deepEqual(formatted.rangesByBatch, [
    [{ from: 7, to: 7, insert: "**" }, { from: 11, to: 11, insert: "**" }],
  ]);
  const typedChange = { who: "writer", inserted: "X", deleted: "" };
  const delimiter = { who: "writer", inserted: "**", deleted: "" };
  assert.deepEqual(await tracking(), [typedChange, delimiter, delimiter]);
  await page.keyboard.press("Control+z");
  assertTransition(await read(), typedOnce);
  assert.deepEqual(await tracking(), [typedChange]);
  await page.keyboard.press("Control+z");
  assertTransition(await read(), source);
  assert.deepEqual(await tracking(), []);
  await page.keyboard.press("Control+Shift+z");
  assertTransition(await read(), typedOnce);
  await page.keyboard.press("Control+Shift+z");
  assertTransition(await read(), bold);
  assert.deepEqual(await tracking(), [typedChange, delimiter, delimiter]);

  await mount(true);
  await page.evaluate(from => window.editorComponent().selectIn(window.activeFile(), from, from + "paragraph".length),
    source.indexOf("paragraph"));
  await page.keyboard.press("Backspace");
  const deleted = source.replace("paragraph", "");
  const deletion = await read();
  assert.equal(deletion.textBatches, 1, "detaching the anchor commits one Loro text batch");
  assert.equal(deletion.source, deleted);
  assert.deepEqual(await tracking(), [{ who: "writer", inserted: "", deleted: "paragraph" }]);
  assert.equal(deletion.anchor.detached, true);
  assert.equal(deletion.anchor.length, "paragraph".length);
  assert.equal(deletion.anchor.offset, 0);
  assert.ok(deletion.anchor.fragment);
  await page.keyboard.press("Control+z");
  assertTransition(await read(), source);
  assert.deepEqual(await tracking(), []);
}

async function checkIncrementalVisualEditing(page) {
  const source = "# Heading\n\nA rich paragraph.\n\nTail.";
  const at = source.indexOf("rich") + 2;
  const visual = page.locator(".pmv2-content");
  await page.evaluate(source => window.mountCustomPaper("markdown", source), source);
  await visual.waitFor({ state: "visible" });
  await visual.focus();
  await page.evaluate(at => window.editorComponent().selectIn(window.activeFile(), at, at), at);
  // A full parse allocates fresh marks arrays even for untouched text.
  const tailMarks = () => page.evaluateHandle(() => document.querySelector(".pm-paper").pmV2.getSnapshot().fields.find(field => field.text === "Tail.").marks);
  const step = async (key, insert, incremental) => {
    const unchangedMarks = await tailMarks();
    await page.keyboard.press(key);
    const state = await page.evaluate(() => ({
      source: window.currentText(),
      text: [...document.querySelectorAll(".pmv2-content p")].map(node => node.textContent),
      head: window.editorComponent().activeSelection().head,
    }));
    const expected = source.slice(0, at) + insert + source.slice(at);
    assert.equal(state.source, expected);
    assert.ok(state.text.includes(expected.split("\n\n")[1]));
    assert.equal(state.head, at + insert.length);
    const sameMarks = await page.evaluate(previous => document.querySelector(".pm-paper").pmV2.getSnapshot().fields.find(field => field.text === "Tail.").marks === previous, unchangedMarks);
    await unchangedMarks.dispose();
    assert.equal(sameMarks, incremental, "unchanged marks distinguish incremental edits from full parses");
  };
  await step("x", "x", true);
  await step("Backspace", "", true);
  await step(".", ".", false);
  await step("Backspace", "", false);
  await step("x", "x", true);
}

const temporary = mkdtempSync(join(tmpdir(), "librepaper-prosemirror-browser-"));
const output = join(temporary, "build");
const entry = join(temporary, "entry.js");
const katexDist = join(root, "web/node_modules/katex/dist");
const q2Visual = process.env.LIBREPAPER_Q2_VISUAL;
const exploreV2 = process.env.LIBREPAPER_PM_V2_EXPLORE === "1";
const profileV2 = process.env.LIBREPAPER_PM_V2_BENCH === "1" && Boolean(process.env.LIBREPAPER_PM_V2_FILES);
const projectionFile = join(root, "web/src/lib/projection.js");
const projectionProbe = {
  name: "visual-benchmark-projection",
  transform(code, id) {
    if (id !== projectionFile) return;
    const declaration = /^export function projectDirectory[^\n]+\{$/m;
    assert.match(code, declaration, "Visual benchmark requires a projectDirectory probe");
    return code.replace(declaration, "$&\n  if (globalThis.__v2WorkSample) globalThis.__v2WorkSample.directoryProjections++;");
  },
};
const wasm = Object.fromEntries(["typst", "typst-syntax", "org"].map(name => {
  const bytes = readFileSync(join(root, "web/wasm", name + ".wasm"));
  const digest = createHash("sha256").update(bytes).digest("hex");
  return [name, { bytes, digest }];
}));
const pageSource = [
  `import ${JSON.stringify(join(root, "web/src/styles/app.css"))};`,
  `import { tick } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/index-client.js"))};`,
  `import { SvelteMap } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/reactivity/index-client.js"))};`,
  `import { join as joinSession } from ${JSON.stringify(join(root, "web/src/lib/collab.js"))};`,
  `import { LoroDoc, LoroText } from "loro-crdt";`,
  `import { createAnchor, editsFromDelta } from ${JSON.stringify(join(root, "web/src/lib/anchors.js"))};`,
  `import { listChanges, reject, accept } from ${JSON.stringify(join(root, "web/src/lib/track-changes.js"))};`,
  `import { documentFonts } from ${JSON.stringify(join(root, "web/src/lib/document-fonts.js"))}; window.documentFonts = documentFonts;`,
  `import houseCss from ${JSON.stringify(join(root, "web/src/lib/house-css.js"))}; window.houseCss = houseCss;`,
  `import Editor from ${JSON.stringify(join(root, "web/src/components/Editor.svelte"))};`,
  `import { createEditor as createNativeVisualEditor } from ${JSON.stringify(join(root, "web/src/lib/prosemirror-v2/view.js"))}; window.createNativeVisualEditor = createNativeVisualEditor;`,
  `import { renderTypst } from ${JSON.stringify(join(root, "tools/pm/v2-view.js"))};`,
  `import { createClassComponent } from ${JSON.stringify(join(root, "web/node_modules/svelte/src/legacy/legacy-client.js"))};`,
  `globalThis.LIBREPAPER_MODULES = ${JSON.stringify(Object.fromEntries(Object.entries(wasm).map(([name, value]) => [name, `/wasm/${value.digest}/${name}.wasm`])))};`,
  `document.documentElement.dataset.theme = "librepaper"; document.documentElement.dataset.palette = "librepaper"; document.documentElement.dataset.mode = "light";`,
  `let current; let peerCurrent;`,
  ...(q2Visual ? [
    `import { compilerPage, installArtifactScope } from ${JSON.stringify(join(root, "web/src/lib/compiler-visual/engine.js"))};`,
    `import { q2Draft } from ${JSON.stringify(join(root, "web/src/lib/compiler-visual/q2.js"))};`,
    `Object.assign(window, { compilerPage, q2Draft, installArtifactScope, fileText: id => current.session.textOf(id).toString(), testFileId: path => current.session.idOf(path) });`,
  ] : []),
  ...(profileV2 ? [
    `import { projectDirectory } from ${JSON.stringify(projectionFile)};`,
    `const projectionSample = { directoryProjections: 0 };
    globalThis.__v2WorkSample = projectionSample;
    try {
      projectDirectory(new LoroDoc(), null);
    } finally {
      delete globalThis.__v2WorkSample;
    }
    if (projectionSample.directoryProjections !== 1) throw new Error("Visual benchmark directory projection probe is inactive");
    const readText = LoroText.prototype.toString;
    LoroText.prototype.toString = function (...args) {
      const sample = globalThis.__v2WorkSample;
      if (sample) {
        sample.fullTextReads++;
        if (this.id === window.__v2ActiveTextId) sample.activeTextReads++;
      }
      return readText.apply(this, args);
    };`] : []),
  `window.fixtureBibliography = request => ({entries:request.texts["refs.bib"]?[{key:"smith2020",type:"article",authors:["Jane Smith"],title:"Relevant study",year:"2020",container:"Journal"}]:[],diagnostics:[]});`,
  `window.pmCaretNotices=0; window.mountCustomPaper = async (format, source, keys="default", extraProps={}) => { window.disposePeerPapers?.(); if (current) { current.stopObservingText?.(); current.component.$destroy(); current.session.leave(); current.host.remove(); current = null; } const ext = ({latex:"tex",typst:"typ",markdown:"md",quarto:"qmd"})[format] ?? format; const host=document.createElement("main"); document.body.append(host); const session=joinSession({send:()=>{},mayEdit:true}); const file=session.addText("paper."+ext,source); const props={...extraProps}; if(props.projectFileCount){ const count=props.projectFileCount; delete props.projectFileCount;
    for (let index=1; index<count; index++) {
      const path="notes/chapter-"+Math.floor(index/20)+"/section-"+index+".md";
      session.addText(path, ("Section "+index+" records observations from the study.\\n\\n").repeat(20));
    }
    window.__v2ActiveTextId=session.textOf(file).id;
  } if (props.testAssets) { const fixtures = props.testAssets; delete props.testAssets;
      for (const [path, { digest }] of Object.entries(fixtures)) session.putAsset(path, digest);
      props.compilerAssets = async digests => ({ assets: Object.fromEntries(Object.keys(digests).filter(path => path in fixtures).map(path => [path, Uint8Array.fromBase64(fixtures[path].base64)])), missing: [] });
    } if (props.savedQuarto) { props.quartoResults = window.readQuartoResults; delete props.savedQuarto; } if (props.testFiles) { for (const [path, text] of Object.entries(props.testFiles)) session.addText(path, text); delete props.testFiles; } if(props.assetFixture){for (const [path,sha] of Object.entries(props.assetFixture)) session.putAsset(path,sha);delete props.assetFixture;}if(props.citationFixture){const bib=props.citationFixture;delete props.citationFixture;session.addText("refs.bib",bib);props.analyze=window.fixtureBibliography;} const component=createClassComponent({component:Editor,target:host,props:{session,format,file,keys,visual:true,imageUrl:async () => "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='50'/%3E",editable:true,oncaret:()=>window.pmCaretNotices++,...props}}); await tick(); current={host,session,file,component,format}; return session.textOf(file).toString(); };`,
  `window.editorComponent = () => current.component;`,
  `window.renderTypstDocument = async () => {
    const source = current.session.textOf(current.file).toString();
    return renderTypst(source);
  };`,
  `const quartoResults = new SvelteMap();
  window.readQuartoResults = path => quartoResults.get(path) ?? null;
  window.saveQuartoResults = async (path, results) => { quartoResults.set(path, results); await tick(); };`,
  `window.activePeer = () => current.session.doc.peerIdStr; window.activeFile = () => current.file; window.changes = () => listChanges(current.session.doc); window.decide = (id,yes) => (yes ? accept : reject)(current.session.doc,id);`,
  `window.addTestFile = (path,text) => current.session.addText(path,text);
  window.showTestFile = async (id,format) => { current.file=id; current.format=format; current.component.$set({file:id,format}); await tick(); };`,
  `window.currentText = () => current.session.textOf(current.file).toString();
  window.currentEditorCursor = () => {
    const { doc, ephemeral } = current.session;
    return ephemeral.getAllStates()[doc.peerIdStr + "-cm-cursor"] ?? null;
  };
  window.renameCurrentFile = path => {
    const target = current.session.doc;
    const peer = new LoroDoc();
    peer.import(target.export({ mode: "snapshot" }));
    peer.getMap("paths").set(current.file, path);
    peer.commit();
    target.import(peer.export({ mode: "update", from: target.oplogVersion() }));
  };
  window.replaceCurrentText = source => {
    const { doc } = current.session;
    const text = doc.getMap("files").setContainer(current.file, new LoroText());
    text.insert(0, source);
    doc.commit();
    return text.id;
  };`,
  `window.observeVisualWrites = () => {
    const { doc } = current.session;
    const { file } = current;
    const source = currentText();
    const exact = "paragraph";
    const from = source.indexOf(exact), to = from + exact.length;
    createAnchor(doc, file, "visual-writer-anchor", from, to, {
      exact, prefix: source.slice(0, from), suffix: source.slice(to),
    });
    doc.commit();
    current.session.anchors.load(file);
    const activeTextId = current.session.textOf(file).id;
    const rangesByBatch = [];
    current.stopObservingText?.();
    current.stopObservingText = doc.subscribe(({ events }) => {
      const textEvents = events.filter(({ target, diff }) => target === activeTextId && diff.type === "text");
      if (textEvents.length) rangesByBatch.push(textEvents.flatMap(({ diff }) => editsFromDelta(diff.diff)));
    });
    window.readVisualWrites = () => {
      const { text, anchors } = current.session.anchors.get(file);
      const anchor = anchors.find(item => item.id === "visual-writer-anchor");
      const batches = rangesByBatch.splice(0);
      return {
        rangesByBatch: batches, textBatches: batches.length,
        source: currentText(),
        anchor: anchor && (anchor.detached
          ? { detached: true, length: anchor.length, offset: anchor.offset, fragment: anchor.fragment }
          : { from: anchor.from, to: anchor.to, exact: text.slice(anchor.from, anchor.to) }),
      };
    };
  };`,
  `window.typeVisualText = insert => {
    const view = document.querySelector(".pm-paper").pmV2.view;
    const { from, to } = view.state.selection;
    return view.props.handleTextInput(view, from, to, insert);
  };`,
  `window.staleVisualPaneCheck = async () => { const oldView=document.querySelector('.pm-paper').pmV2.view; const before=current.session.textOf(current.file).toString(); await switchSource(false); const transaction=oldView.state.tr.insertText('STALE',1); try { oldView.dispatch(transaction); } catch (error) { if (!oldView.isDestroyed) throw error; } await tick(); const after=current.session.textOf(current.file).toString(); await switchSource(true); return {before,after,detached:!oldView.dom.isConnected}; };`,
  `window.remoteInsert = (text, at, file = current.file) => { const target=current.session.doc; const peer=new LoroDoc(); peer.import(target.export({mode:"snapshot"})); peer.getMap("files").get(file).insert(at,text); peer.commit(); target.import(peer.export({mode:"update",from:target.oplogVersion()})); };`,
  `window.remoteInsertBatch = inserts => {
    const target = current.session.doc;
    const peer = new LoroDoc();
    peer.import(target.export({ mode: "snapshot" }));
    const file = peer.getMap("files").get(current.file);
    for (const { at, text } of inserts) file.insert(at, text);
    peer.commit();
    target.import(peer.export({ mode: "update", from: target.oplogVersion() }));
  };`,
  `window.remoteDelete = (from, to) => { const target=current.session.doc; const peer=new LoroDoc(); peer.import(target.export({mode:"snapshot"})); peer.getMap("files").get(current.file).delete(from,to-from); peer.commit(); target.import(peer.export({mode:"update",from:target.oplogVersion()})); };`,
  `window.switchSource = async visual => { current.component.$set({visual}); await tick(); };`,
  `window.selectionRange = () => { const selection=document.querySelector(".pm-paper").pmV2.view.state.selection; return [selection.from,selection.to]; };`,
  `window.caretAt = (needle, offset=0) => {
    const host = document.querySelector(".pm-paper"), pm = host.visualEditor.view;
    let target;
    pm.state.doc.descendants((node, pos) => {
      if (target == null && node.isText && node.text.includes(needle)) target = pos + node.text.indexOf(needle) + offset;
    });
    if (target == null) return false;
    pm.dispatch(pm.state.tr.setSelection(pm.state.selection.constructor.near(pm.state.doc.resolve(target))));
    pm.focus();
    return true;
  };`,
  `window.reviewRefreshDoesNotPublishSelection = async () => {
    if (!caretAt("Focused", 2)) throw new Error("Review fixture has no caret target");
    window.pmCaretNotices = 0;
    const pm = document.querySelector(".pm-paper").pmV2.view;
    const dispatch = pm.dispatch.bind(pm);
    let reviewDispatches = 0;
    pm.dispatch = transaction => { reviewDispatches++; return dispatch(transaction); };
    current.component.$set({selectedChange:"review-regression"});
    await tick();
    pm.dispatch = dispatch;
    return {notices:window.pmCaretNotices,reviewDispatches};
  };`,
  `window.mountPeerPapers = async spec => {
    if (current) { current.stopObservingText?.(); current.component.$destroy(); current.session.leave(); current.host.remove(); current = null; }
    window.disposePeerPapers();
    const pair = { file: "", left: null, right: null, events: {left: [], right: []}, delayed: false, queued: [] };
    const forward = (side, message) => {
      const target = pair[side === "left" ? "right" : "left"];
      if (!target) return;
      if (message.type === "doc-update" && spec.untracked && pair.delayed) { pair.queued.push({ side, update: message.update }); return; }
      if (message.type === "doc-update") target.session.apply(message.update);
      else if (message.type === "doc-presence") target.session.applyPresence(message.update);
    };
    pair.left = {session: joinSession({send: message => forward("left",message),mayEdit:true,name:"Reviewer",accountId:"reviewer"})};
    pair.file = pair.left.session.addText("paper."+spec.ext,spec.source);
    pair.right = {session: joinSession({send: message => forward("right",message),mayEdit:true,suggestOnly:!spec.untracked,name:"Writer",accountId:"writer"})};
    pair.right.session.doc.import(pair.left.session.doc.export({mode:"snapshot"}));
    for (const side of ["left","right"]) {
      const host=document.createElement("main"); host.dataset.peer=side; host.style.cssText="width:48vw; min-height:70vh; display:inline-block; vertical-align:top;"; document.body.append(host);
      pair[side].host=host;
      pair[side].component=createClassComponent({component:Editor,target:host,props:{session:pair[side].session,format:spec.format,file:pair.file,keys:"default",visual:true,imageUrl:async()=>"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='50'/%3E",editable:true,tracking:!spec.untracked&&side==="left",suggestOnly:!spec.untracked&&side==="right",me:side==="left"?{who:"reviewer",author:"Reviewer"}:{who:"writer",author:"Writer"},annotating:spec.annotating ?? true,oncomment:id=>pair.events[side].push(["comment",id]),onchangeselect:id=>pair.events[side].push(["change",id]),onannotate:(verb,selection)=>pair.events[side].push([verb,selection])}});
    }
    await tick(); peerCurrent=pair; return spec.source;
  };`,
  `window.peerDelayUpdates = () => { peerCurrent.delayed = true; };
  window.peerReconnect = () => {
    const pair = peerCurrent;
    pair.delayed = false;
    const queued = pair.queued.splice(0);
    for (const item of queued) pair[item.side === "left" ? "right" : "left"].session.apply(item.update);
    return queued.map(item => item.side);
  };`,
  `window.peerText = side => peerCurrent[side].session.textOf(peerCurrent.file).toString();
  window.peerChanges = side => listChanges(peerCurrent[side].session.doc);
  window.peerDecide = (side,id,yes) => (yes?accept:reject)(peerCurrent[side].session.doc,id);
  window.peerCaretAt = (side,needle,offset=0) => { const pm=peerCurrent[side].host.querySelector(".pm-paper").pmV2.view; let target=null; pm.state.doc.descendants((node,pos)=>{if(target==null&&node.isText&&node.text.includes(needle)) target=pos+node.text.indexOf(needle)+offset;}); if(target==null)return false; pm.dispatch(pm.state.tr.setSelection(pm.state.selection.constructor.near(pm.state.doc.resolve(target)))); pm.focus(); return true; };
  window.peerSelectSource = (side,from,to) => peerCurrent[side].component.selectIn(peerCurrent.file,from,to);
  window.peerInsert = (side,at,insert) => peerCurrent[side].component.replaceOutcome(peerCurrent.file,[{from:at,to:at,insert}]).accepted;
  window.peerSetComments = (side,marks) => peerCurrent[side].component.setCommentMarks(marks.map(mark=>({...mark,file:peerCurrent.file})));
  window.peerSetAuthorship = side => { const peer=peerCurrent[side].session.doc.peerIdStr; const name=side==="left"?"Reviewer":"Writer"; peerCurrent[side].component.$set({authorship:{authors:new Map([[peer,{name,accountId:name.toLowerCase(),firstSeen:new Date(),agent:false}]]),only:null}}); };
  window.peerEvents = (side,clear=false) => { if(clear) peerCurrent.events[side]=[]; return peerCurrent.events[side]; };
  window.peerLastEvent = side => peerCurrent.events[side].at(-1);`,
  `window.disposePeerPapers = () => { if (!peerCurrent) return; for (const side of ["left","right"]) { peerCurrent[side].component.$destroy(); peerCurrent[side].session.leave(); peerCurrent[side].host.remove(); } peerCurrent = null; };`,
].join("\n");
writeFileSync(entry, pageSource);

// This suite exercises the V2 DOM and editor API, including the standalone
// demo's historical format fixtures. Production compiler hosts run in the
// compiler-visual UX matrix. Keep these aliases local to this harness.
const v2Engine = join(temporary, "v2-engine.js");
writeFileSync(v2Engine, `export * from ${JSON.stringify(join(root, "web/src/lib/compiler-visual/engine.js"))};
export const compilerEnabled = () => true;`);
const v2Host = join(root, "web/tests/fixtures/prosemirror-v2-host.js");
const v2Fixtures = {
  name: "v2-fixtures",
  enforce: "pre",
  resolveId(id, importer) {
    if (!q2Visual && id === "../lib/compiler-visual/engine.js" && importer?.endsWith(".svelte")) return v2Engine;
    if (!q2Visual && id === "../lib/compiler-visual/host.js" && importer?.endsWith(".svelte")) return v2Host;
    if (!q2Visual && id === "../../src/lib/prosemirror-v2/view.js" && importer?.endsWith("/prosemirror-v2-host.js")) return join(root, "tools/pm/v2-view.js");
  },
};

let server, browser, desktopTrial;
try {
  const q2Assets = q2Visual ? await q2VisualAssets() : new Map();
  await build({
    configFile: false, root: join(root, "web"),
    define: { __KATEX__: JSON.stringify("/katex/"), ...(q2Visual ? {
      "import.meta.env.LP_Q2_VISUAL": "true",
      "import.meta.env.LP_Q2_WORKER": JSON.stringify("/q2-preview-worker.js"),
    } : {}) }, resolve: { alias: loroAlias },
    plugins: [v2Fixtures, tailwindcss(), svelte(), ...(profileV2 ? [projectionProbe] : [])], logLevel: "error",
    build: { outDir: output, emptyOutDir: true, lib: { entry, formats: ["es"], fileName: () => "prosemirror-check.js", cssFileName: "prosemirror-check" } },
  });
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    const q2Asset = q2Assets.get(path);
    if (q2Asset) {
      response.setHeader("Content-Type", contentType(path));
      response.end(q2Asset);
      return;
    }
    if (path.startsWith("/wasm/")) {
      const name = path.split("/").at(-1).replace(/\.wasm$/, "");
      if (wasm[name]) { response.setHeader("Content-Type", "application/wasm"); response.end(wasm[name].bytes); return; }
    }
    if (path.startsWith("/katex/")) {
      const file = join(katexDist, path.slice("/katex/".length));
      if (file.startsWith(katexDist + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    }
    const file = join(output, path.slice(1));
    if (file.startsWith(output + sep) && existsSync(file)) { response.setHeader("Content-Type", contentType(file)); response.end(readFileSync(file)); return; }
    response.setHeader("Content-Type", "text/html"); response.end('<link rel="stylesheet" href="/prosemirror-check.css"><script type="module" src="/prosemirror-check.js"></script>' + (desktopTrial && (path === '/' || path === '/index.html') ? '<script type="module">' + desktopTrial.script + '</script>' : ''));
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  if (process.env.LIBREPAPER_PM_DESKTOP_LINUX === "1") {
    desktopTrial = await createDesktopLinuxTrial({ origin: `http://127.0.0.1:${server.address().port}/` });
    await desktopTrial.run();
  } else if (process.env.LIBREPAPER_PM_NATIVE_WEBKIT === "1") {
    process.env.LIBREPAPER_PM_ORIGIN = `http://127.0.0.1:${server.address().port}/`;
    await import("../../../tools/pm/native-webkit.mjs");
  } else {
    const engineName = process.env.LIBREPAPER_PM_PLATFORM || "chromium";
    const engine = { chromium, firefox, webkit }[engineName];
    assert(engine, `Unknown LIBREPAPER_PM_PLATFORM: ${engineName}`);
    const nativeIme = process.env.LIBREPAPER_PM_NATIVE_IME === "1";
    const orca = process.env.LIBREPAPER_PM_ORCA === "1";
    const nativeX11 = nativeIme || orca;
    assert(!nativeX11 || engineName === "chromium", "Native IME and Orca trials require Chromium");
    assert(!nativeX11 || !process.env.LIBREPAPER_PM_WS, "Native IME and Orca trials launch their own headed X11 Chromium");
    if (nativeX11) {
      assert(process.env.DISPLAY, "Native trials require an isolated X11 DISPLAY");
      assert.match(process.env.XAUTHORITY ?? "", /\/librepaper-x11\.[^/]+\/Xauthority$/, "Use a private X11 launcher");
    }
    browser = process.env.LIBREPAPER_PM_WS ? await engine.connect(process.env.LIBREPAPER_PM_WS) : await engine.launch({
      ...(engineName === "chromium" ? { executablePath: requireChromiumExecutable() } : {}),
      headless: !nativeX11,
      ...(nativeX11 ? { args: ["--ozone-platform=x11", "--gtk-version=3", ...(orca ? ["--force-renderer-accessibility"] : [])] } : {}),
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => { console.error(error); errors.push(error.message); });
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    if (q2Visual) {
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.addInitScript(() => {
        window.q2WorkerPosts = 0;
        const WorkerClass = window.Worker;
        window.Worker = class extends WorkerClass {
          constructor(url, options) {
            super(url, options);
            this.q2 = new URL(url, location.href).pathname === "/q2-preview-worker.js";
          }
          postMessage(...args) {
            if (this.q2) window.q2WorkerPosts++;
            return super.postMessage(...args);
          }
        };
      });
    }
    await page.goto(origin);
    if (engineName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${address.port}` });
    if (q2Visual) await checkQ2Visual(page, q2Visual);
    else if (exploreV2) await checkV2Explore(page, process.env.LIBREPAPER_PM_V2_EXPLORE_SCREENSHOTS);
    else if (process.env.LIBREPAPER_PM_V2_WRITING) {
      const root = process.env.LIBREPAPER_PM_V2_WRITING;
      await checkWriting(page, root); await checkStructure(page, root); await checkWritingPeers(page, root);
    } else if (process.env.LIBREPAPER_PM_V2_FUZZ === "1") await checkV2PeerFuzz(page);
    else if (process.env.LIBREPAPER_PM_V2_BENCH === "1") await checkV2AppBench(page);
    else if (nativeIme) await checkNativeIme(page);
    else if (orca) await checkOrca(page);
    else if (process.env.LIBREPAPER_PM_CONCURRENT_PEER === "1") await checkConcurrentPeer(page);
    else if (process.env.LIBREPAPER_PM_PROOFING === "1") await checkProofing(page);
    else {
      await page.evaluate('mountCustomPaper("markdown", "Focused review refresh.")');
      await page.waitForFunction(() => Boolean(document.querySelector(".pm-paper")?.pmV2));
      const reviewRefresh = await page.evaluate("reviewRefreshDoesNotPublishSelection()");
      assert.ok(reviewRefresh.reviewDispatches > 0, "changing the selected review decoration dispatches a review update");
      assert.equal(reviewRefresh.notices, 0, "a focused review decoration refresh must not republish the selection");
      const stalePane = await page.evaluate("staleVisualPaneCheck()");
      assert.equal(stalePane.after, stalePane.before, "a detached Visual pane cannot commit an edit to the active file");
      assert.equal(stalePane.detached, true, "switching to Source detaches the old Visual pane");
      await checkVisualSourcePlan(page);
      await checkQuartoItalicReplacement(page);
      await checkBackwardSelectionAcrossModes(page);
      await checkSourceAfterTextReplacement(page);
      await checkRenameAcrossVisualFormats(page);
      await checkBackwardSelectionAcrossRemoteBatch(page);
      await checkBackwardSelectionAfterReopeningFile(page);
      await checkVisualWriter(page);
      await checkIncrementalVisualEditing(page);
      await checkV2TableNavigation(page);
      await checkV2Org(page);
      await checkV2Outputs(page);
      await checkV2Recovery(page);
      await checkV2Preview(page);
      await checkV2Lists(page);
      await checkV2Citation(page);
      await checkV2Display(page);
      await checkV2Annotations(page);
      await checkV2Styles(page);
      if (engineName === "chromium") await checkWritingSelections(page);
      await checkV2Search(page);
      await checkV2CopySource(page);
      await checkV2Bridge(page);
      await checkV2Figure(page);
      await checkV2FigureTex(page);
      await checkV2Vim(page);
      await checkV2PeerReview(page);
      await checkV2Review(page);
      await checkV2Peers(page);
      if (engineName === "chromium") await checkV2Touch(page);
    }
    assert.deepEqual(errors, []);
  }
} finally {
  await desktopTrial?.close();
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  rmSync(temporary, {recursive:true,force:true});
}
