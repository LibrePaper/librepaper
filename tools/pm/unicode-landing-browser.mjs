import assert from "node:assert/strict";

const wrap = (format, body) => format === "latex"
  ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`
  : format === "quarto" ? `---\ntitle: Landing fixture\n---\n\n${body}\n` : body + "\n";

/** Source selections originate in the real CodeMirror editor, never in PM. */
export async function checkUnicodeLanding(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const sourceIs = source => page.waitForFunction(value => window.currentText() === value, source);
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    for (const cluster of ["e\u0301", "😀", "👩‍🔬"]) for (const reversed of [false, true]) {
      const entity = (format === "markdown" || format === "quarto") && cluster === "😀";
      const paragraph = `Later ${entity ? "&amp; " : ""}${cluster} middle ${cluster} end.`;
      const visible = paragraph.replace("&amp;", "&");
      const original = wrap(format,`First paragraph must not receive the caret.\n\n${paragraph}\n\nHistory marker.`);
      await page.evaluate(({format,source}) => window.mountCustomPaper(format,source), {format,source:original});
      await editor.waitFor({state:"visible"});
      await page.evaluate(() => window.switchSource(false));
      await page.locator(".cm-content").waitFor({state:"visible"});
      // A genuine preceding source edit supplies an undo witness. Merely
      // checking unchanged bytes would miss a selection-only history entry.
      await page.evaluate(() => {
        const component=window.editorComponent(), source=window.currentText();
        const at=source.indexOf("History marker.");
        component.replaceIn(window.activeFile(),[{from:at,to:at,insert:"Saved "}]);
      });
      const edited=original.replace("History marker.","Saved History marker.");
      await sourceIs(edited);
      const base=edited.indexOf(paragraph), first=visible.indexOf(cluster), second=visible.lastIndexOf(cluster);
      const inside=cluster === "👩‍🔬" ? 3 : 1;
      const head=base+paragraph.indexOf(cluster)+inside;
      const anchor=reversed ? base+paragraph.lastIndexOf(cluster)+inside : head;
      await page.evaluate(({anchor,head}) => window.editorComponent().selectIn(window.activeFile(),anchor,head), {anchor,head});
      await page.evaluate(() => window.switchSource(true));
      await editor.waitFor({state:"visible"});
      const selected=await page.evaluate(() => {
        const selection=document.querySelector(".pm-paper").pmEditor.state.selection;
        return {anchor:selection.$anchor.parentOffset,head:selection.$head.parentOffset,
          anchorText:selection.$anchor.parent.textContent,headText:selection.$head.parent.textContent,empty:selection.empty};
      });
      assert.equal(selected.anchorText,visible,`${format}: source landing remains in its non-first paragraph`);
      assert.equal(selected.headText,visible);
      const anchorStart=reversed?second:first;
      assert([anchorStart,anchorStart+cluster.length].includes(selected.anchor),`${format}: anchor snaps to a grapheme edge`);
      assert([first,first+cluster.length].includes(selected.head),`${format}: head snaps to a grapheme edge`);
      if(reversed) {
        assert.equal(selected.anchor,second+cluster.length);
        assert.equal(selected.head,first);
      }
      else assert.equal(selected.empty,true,`${format}: collapsed source caret remains collapsed`);
      assert.equal(await page.evaluate(() => window.currentText()),edited,`${format}: source/visual switching preserves exact bytes`);
      await editor.focus();
      await page.keyboard.press("Control+z");
      await sourceIs(original);
      await page.keyboard.press("Control+Shift+z");
      await sourceIs(edited);
      assert.equal(await page.locator(".pm-app-recovery").count(),0,`${format}: grapheme landing requires no recovery`);
    }
  }
}
