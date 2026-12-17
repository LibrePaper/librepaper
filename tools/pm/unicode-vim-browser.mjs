import assert from "node:assert/strict";

const wrap = (format, body) => format === "latex"
  ? `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`
  : format === "quarto" ? `---\ntitle: Unicode navigation\n---\n\n${body}\n` : body + "\n";
const strong = (format, text) => format === "latex" ? `\\textbf{${text}}`
  : format === "typst" ? `*${text}*` : `**${text}**`;
const selection = page => page.evaluate(() => {
  const { selection } = document.querySelector(".pm-paper").pmEditor.state;
  return { from: selection.from, to: selection.to, offset: selection.$head.parentOffset };
});

/** Native Vim input must respect grapheme and Unicode word boundaries. */
export async function checkUnicodeVim(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const sourceIs = async source => {
    assert.equal(await page.evaluate(() => window.currentText()), source);
  };
  const mount = async (format, source) => {
    await page.evaluate(({format,source}) => window.mountCustomPaper(format,source,"vim"), {format,source});
    await editor.waitFor({state:"visible"});
    await sourceIs(source);
  };
  const caret = async (text, offset = 0) => {
    assert.equal(await page.evaluate(({text,offset}) => window.caretAt(text,offset), {text,offset}), true);
    await page.keyboard.press("Escape");
  };
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    for (const cluster of ["e\u0301", "👩‍🔬", "🇨🇦"]) {
      const prose = `Before ${cluster} after.`;
      const source = wrap(format, prose + "\n\nFollowing paragraph.");
      await mount(format,source);
      await caret(cluster);
      const start = await selection(page);
      await page.keyboard.press("a");
      const append = await selection(page);
      assert.equal(append.from,start.from+cluster.length,`${format}: a skips the entire grapheme`);
      assert.equal(append.from,append.to,`${format}: append is a collapsed insertion`);
      await page.keyboard.type("x");
      const changed = source.replace(cluster,cluster+"x");
      await sourceIs(changed);
      await page.keyboard.press("Escape");
      const escaped = await selection(page);
      assert.equal(escaped.from,start.from+cluster.length,`${format}: Escape lands on the inserted character, outside the cluster`);
      await page.keyboard.press("u");
      await sourceIs(source);
      // A second append after undo proves source/map positions were restored.
      await caret(cluster);
      await page.keyboard.press("a");
      await page.keyboard.type("y");
      await page.keyboard.press("Escape");
      await sourceIs(source.replace(cluster,cluster+"y"));
      await page.keyboard.press("u");
      await sourceIs(source);
    }
    for (const word of ["שָׁלוֹם", "cafe\u0301"]) {
      const source = wrap(format,`${strong(format,word)} nextword finalword.\n\nFollowing paragraph.`);
      await mount(format,source);
      await caret(word);
      const first = await selection(page);
      await page.keyboard.press("w");
      const next = await selection(page);
      assert.equal(next.from,first.from+word.length+1,`${format}: w crosses the complete Unicode word`);
      await page.keyboard.press("b");
      assert.equal((await selection(page)).from,first.from,`${format}: b returns to the original Unicode word`);
      await sourceIs(source);
      // Start inside the word on a codepoint boundary, never on half a
      // surrogate. ciw must consume combining marks with the owning letters.
      await caret(word,word === "cafe\u0301" ? 2 : 3);
      for (const key of ["c","i","w"]) await page.keyboard.press(key);
      await page.keyboard.type("changed");
      await page.keyboard.press("Escape");
      const changed = source.replace(word,"changed");
      await sourceIs(changed);
      assert.equal(await editor.locator("strong").textContent(),"changed",`${format}: ciw retains the original mark`);
      await page.keyboard.press("u");
      await sourceIs(source);
      await caret("Following");
      await page.keyboard.press("a");
      await page.keyboard.type("x");
      await page.keyboard.press("Escape");
      await sourceIs(source.replace("Following","Fxollowing"));
      await page.keyboard.press("u");
      await sourceIs(source);
    }
  }
}
