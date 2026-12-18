import assert from "node:assert/strict";

const styles = {
  latex: [text => `\\textbf{${text}}`, text => `\\emph{${text}}`],
  typst: [text => `*${text}*`, text => `_${text}_`],
  markdown: [text => `**${text}**`, text => `_${text}_`],
  quarto: [text => `**${text}**`, text => `_${text}_`],
  org: [text => `*${text}*`, text => `/${text}/`],
};

export async function checkWritingSelections(page) {
  const content = page.locator(".pmv2-content");
  for (const [format, [bold, emphasis]] of Object.entries(styles)) {
    const mount = async source => {
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await content.waitFor({ state: "visible" });
    };
    const select = (from, to = from) => page.evaluate(({ from, to }) =>
      window.editorComponent().selectIn(window.activeFile(), from, to), { from, to });
    const sourceIs = async (expected, label) => {
      assert.equal(await page.evaluate(() => window.currentText()), expected, `${format}: ${label}`);
    };
    const undo = async source => {
      await page.keyboard.press("ControlOrMeta+z");
      await sourceIs(source, "undo restores exact native source");
    };

    const mixed = `Alpha ${bold("boldword")} end.`;
    await mount(mixed);
    await select(mixed.indexOf("pha"), mixed.indexOf("word"));
    await page.keyboard.insertText("X ");
    await sourceIs(`AlX ${bold("word")} end.`, "typing replaces a mixed partial selection");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["word"]);
    await undo(mixed);

    const paragraphs = `Alpha ${bold("bold words")} end.\n\nSecond ${emphasis("styled")} after.`;
    await mount(paragraphs);
    await select(paragraphs.indexOf(" after."), paragraphs.indexOf(" words"));
    await page.keyboard.press("Backspace");
    await sourceIs(`Alpha ${bold("bold")} after.`, "deleting across styled paragraphs joins the surviving text");
    assert.deepEqual(await content.locator("p").allTextContents(), ["Alpha bold after."]);
    await undo(paragraphs);

    const passage = `Before Alpha ${bold("boldword")} end.\n\nPaste here.`;
    await mount(passage);
    await select(passage.indexOf("Alpha"), passage.indexOf("word"));
    await page.keyboard.press("ControlOrMeta+x");
    const cut = `Before ${bold("word")} end.\n\nPaste here.`;
    await sourceIs(cut, "cut removes only the mixed partial selection");
    const target = cut.indexOf("here");
    await select(target, target + 4);
    await page.keyboard.press("ControlOrMeta+v");
    await sourceIs(cut.replace("here", `Alpha ${bold("bold")}`), "pasting retains bold on just the selected text");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["word", "bold"]);
    await undo(cut);
    await undo(passage);

    const nested = `Before ${bold(`outer ${emphasis("inner")} tail`)} after.`;
    await mount(nested);
    assert.deepEqual(await content.locator("strong em").allTextContents(), ["inner"]);
    await select(nested.indexOf("inner") + "inner".length);
    await page.keyboard.press("ControlOrMeta+i");
    await page.keyboard.insertText(" next");
    await sourceIs(nested.replace(" tail", " next tail"), "exiting inner emphasis keeps the outer bold");
    assert.deepEqual(await content.locator("strong em").allTextContents(), ["inner"]);
    assert.deepEqual(await content.locator("strong").allTextContents(), ["outer inner next tail"]);
    await undo(nested);
    await select(nested.indexOf("inner") + "inner".length);
    for (let step = 0; step < " tail ".length; step++) await page.keyboard.press("ArrowRight");
    await page.keyboard.type("X");
    await sourceIs(nested.replace(" after.", " Xafter."), "typing after leaving nested styling stays plain");
    assert.deepEqual(await content.locator("strong").allTextContents(), ["outer inner tail"]);
    await undo(nested);
  }
}
