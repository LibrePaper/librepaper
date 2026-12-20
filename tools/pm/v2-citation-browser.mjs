import assert from "node:assert/strict";

/** Real bibliography picker, native guarded insertion and app host undo. */
export async function checkV2Citation(page) {
  const sourceIs = async source => {
    await page.waitForFunction(expected => window.currentText() === expected, source);
    assert.equal(await page.evaluate(() => window.currentText()), source);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  };
  const caret = async (text, offset) => {
    const point = await page.evaluate(({ text, offset }) => {
      const view = document.querySelector(".pm-paper")?.pmV2?.view;
      if (!view) return null;
      let position = null;
      view.state.doc.descendants((node, at) => {
        if (position == null && node.isText && node.text.includes(text)) position = at + node.text.indexOf(text) + offset;
      });
      if (position == null) return null;
      const box = view.coordsAtPos(position);
      return { x: box.left, y: (box.top + box.bottom) / 2 };
    }, { text, offset });
    assert.ok(point);
    await page.mouse.click(point.x, point.y);
  };
  const bib = "@article{smith2020,\n author={Jane Smith},\n title={Relevant study},\n year={2020},\n journal={Journal}\n}";
  const action = page.locator("[data-pm-insert-citation]:visible"), dialog = page.locator(".pm-citation-picker");
  const choose = async () => {
    await dialog.locator("[data-pm-citation-search]").fill("Relevant");
    await dialog.locator('[data-pm-citation-entry="smith2020"]').click();
  };
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const preamble = format === "latex" ? "\\documentclass{article}\n\\bibliography{refs}\n\\begin{document}\n\n"
      : format === "typst" ? '#bibliography("refs.bib")\n\n' : "---\nbibliography: refs.bib\n---\n\n";
    const source = preamble + "Body prose.\n\nFollowing prose." + (format === "latex" ? "\n\\end{document}\n" : "");
    const syntax = format === "latex" ? "\\cite{smith2020}" : format === "typst" ? "#cite(<smith2020>)" : "[@smith2020]";
    await page.evaluate(({ format, source, bib }) => window.mountCustomPaper(format, source, "default", { citationFixture: bib }), { format, source, bib });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    assert.equal(await action.isEnabled(), true);
    await caret("Body", 2);
    await action.click();
    await choose();
    await dialog.waitFor({ state: "hidden" });
    const inserted = source.replace("Body", `Bo${syntax}dy`);
    await sourceIs(inserted);
    await caret("Following", 9);
    await page.keyboard.type("X");
    await sourceIs(inserted.replace("Following", "FollowingX"));
    await page.locator(".pm-app-toolbar").getByRole("button", { name: "Undo", exact: true }).click();
    await sourceIs(inserted);
    await page.locator(".pm-app-toolbar").getByRole("button", { name: "Undo", exact: true }).click();
    await sourceIs(source);
    // The picker owns its opening snapshot; remote changes require reopening.
    await caret("Body", 2);
    await action.click();
    await page.evaluate(at => window.remoteInsert("Remote ", at), source.indexOf("Following"));
    const remote = source.replace("Following", "Remote Following");
    await sourceIs(remote);
    await choose();
    await dialog.getByRole("alert").waitFor({ state: "visible" });
    await sourceIs(remote);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await caret("Body", 2);
    await action.click();
    // Restoring the opening source still invalidates the picker snapshot.
    const remoteOffset = remote.indexOf("Following");
    await page.evaluate(at => window.remoteInsert("Peer ", at), remoteOffset);
    await sourceIs(remote.replace("Following", "Peer Following"));
    await page.evaluate(at => window.remoteDelete(at, at + "Peer ".length), remoteOffset);
    await sourceIs(remote);
    await choose();
    await dialog.getByRole("alert").waitFor({ state: "visible" });
    await sourceIs(remote);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await caret("Body", 2);
    await action.click();
    await choose();
    await dialog.waitFor({ state: "hidden" });
    await sourceIs(remote.replace("Body", `Bo${syntax}dy`));
  }
  for (const format of ["markdown", "quarto"]) for (const [key, typed] of [["smith2020", "X"], ["Müller2020", "é"]]) {
    const paragraph = `Read @${key} now.`, source = paragraph + "\n\nFollowing prose.";
    await page.evaluate(({ format, source, bib }) => window.mountCustomPaper(format, source, "default", { citationFixture: bib }), { format, source, bib });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await caret("Read ", 4);
    await page.keyboard.press("ArrowRight");
    if (typed === "X") await page.keyboard.type(typed);
    else await page.keyboard.insertText(typed);
    await sourceIs(source);
    const status = page.locator(".pmv2-edit-status");
    await status.waitFor({ state: "visible" });
    assert.match(await status.textContent(), /\S/);
    assert.equal(await page.locator(".pmv2-content .pmv2-opaque").filter({ hasText: key }).count(), 1,
      `${format}/${key}: refused citation-boundary typing preserves the citation object`);
    assert.equal(await page.locator(".pmv2-content p").first().textContent(), paragraph);
    await caret("Following", 9);
    await page.keyboard.type("Y");
    await sourceIs(source.replace("Following", "FollowingY"));
    await page.keyboard.press("Control+z");
    await sourceIs(source);
    assert.equal(await page.locator(".pmv2-content p").first().textContent(), paragraph);
  }

}
