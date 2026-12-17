import assert from "node:assert/strict";

const papers = {
  markdown: body => body,
  quarto: body => `---\ntitle: Paper\n---\n\n${body}`,
  latex: body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`,
  typst: body => body,
};
const three = (second, first = "First", third = "Third") => `${first}\n\n${second}\n\n${third}`;

const pasteText = (page, value) => page.evaluate(pasted => {
  const data = new DataTransfer();
  data.setData("text/plain", pasted);
  const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
  if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
  document.querySelector(".pm-paper .ProseMirror").dispatchEvent(event);
}, value);

/** Empty a paragraph with real keys, then go on typing there, elsewhere, after undo and after a remote edit. */
export async function checkEmptyParagraph(page) {
  const text = () => page.evaluate(() => window.currentText());
  const caret = async (needle, offset) => assert.equal(await page.evaluate(([value, at]) => window.caretAt(value, at), [needle, offset]), true);
  const inBlank = () => page.evaluate(() => {
    const { $head, empty } = document.querySelector(".pm-paper").pmEditor.state.selection;
    return empty && $head.parent.type.name === "paragraph" && $head.parent.content.size === 0;
  });
  for (const [format, paper] of Object.entries(papers)) {
    const open = async (body, keys = "default") => {
      await page.evaluate(([name, value, mode]) => window.mountCustomPaper(name, value, mode), [format, paper(body), keys]);
      await page.locator(".pm-paper .ProseMirror").waitFor({ state: "visible" });
    };
    const empty = async (body = three) => {
      await open(body("Second"));
      await caret("Second", 0);
      for (let index = 0; index < "Second".length; index++) await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.press("Backspace");
      assert.equal(await text(), paper(body("")), `${format}: the paragraph is emptied`);
      assert.equal(await inBlank(), true, `${format}: the caret stays in the emptied paragraph`);
    };
    const clickBlank = async () => {
      await page.locator(".pm-paper .ProseMirror p").filter({ hasNotText: /\S/ }).click();
      assert.equal(await inBlank(), true, `${format}: a click puts the caret in the blank paragraph`);
    };

    await empty();
    await page.waitForTimeout(1100); // Separate the host undo groups.
    await page.keyboard.type("New");
    assert.equal(await text(), paper(three("New")), `${format}: text goes into the emptied paragraph`);
    await page.keyboard.press("Control+z");
    assert.equal(await text(), paper(three("")), `${format}: undo removes the new text`);
    assert.equal(await inBlank(), true, `${format}: undo leaves the caret in the blank paragraph`);
    await page.keyboard.type("Other");
    assert.equal(await text(), paper(three("Other")), `${format}: text goes there again after undo`);

    await empty();
    await caret("Third", 5);
    await page.keyboard.type("!?");
    assert.equal(await text(), paper(three("", "First", "Third!?")), `${format}: the next paragraph stays editable`);
    await caret("First", 5);
    await page.keyboard.type("!");
    assert.equal(await text(), paper(three("", "First!", "Third!?")), `${format}: the previous paragraph stays editable`);

    await empty();
    await page.evaluate(() => window.remoteInsert("Remote ", window.currentText().indexOf("First")));
    const remote = second => paper(three(second, "Remote First"));
    await page.waitForFunction(value => window.currentText() === value, remote(""));
    assert.equal(await inBlank(), true, `${format}: a remote edit leaves the caret in the blank paragraph`);
    await page.keyboard.type("New");
    assert.equal(await text(), remote("New"), `${format}: text after a remote edit goes into the blank paragraph`);

    await empty();
    await page.keyboard.press("Backspace");
    assert.equal(await text(), paper(three("")), `${format}: removing the blank paragraph keeps the source`);
    await caret("Third", 5);
    await page.keyboard.type("!");
    assert.equal(await text(), paper(three("", "First", "Third!")), `${format}: editing goes on after removing it`);

    // Choose Heading 2 in an emptied paragraph, then in one that Enter just opened.
    const chooseStyle = value => page.getByRole("combobox", { name: "Block style" }).selectOption(value);
    const markers = { latex: title => `\\subsection{${title}}`, typst: title => `== ${title}` };
    const heading = markers[format] ?? (title => `## ${title}`);
    const inBlankHeading = () => page.evaluate(() => {
      const { $head, empty } = document.querySelector(".pm-paper").pmEditor.state.selection;
      return empty && $head.parent.type.name === "heading" && $head.parent.content.size === 0;
    });
    await empty();
    await chooseStyle("h2");
    assert.equal(await text(), paper(three("")), `${format}: a heading without a title is not written`);
    await caret("Third", 5);
    await page.keyboard.type("!");
    assert.equal(await text(), paper(three("", "First", "Third!")), `${format}: a blank heading does not block another edit`);
    await page.waitForTimeout(1100);
    await page.locator(".pm-paper .ProseMirror h2").click();
    assert.equal(await inBlankHeading(), true, `${format}: a click puts the caret in the blank heading`);
    await page.keyboard.type("My title");
    assert.equal(await text(), paper(three(heading("My title"), "First", "Third!")), `${format}: the heading is written with its title`);
    await page.keyboard.press("Control+z");
    assert.equal(await text(), paper(three("", "First", "Third!")), `${format}: undo removes the heading`);
    assert.equal(await inBlankHeading(), true, `${format}: undo leaves the caret in the blank heading`);
    await page.keyboard.type("Other");
    assert.equal(await text(), paper(three(heading("Other"), "First", "Third!")), `${format}: a title after undo writes the heading again`);

    await open("First\n\nThird");
    await caret("First", 5);
    await page.keyboard.press("Enter");
    await chooseStyle("h2");
    await chooseStyle("paragraph");
    assert.equal(await inBlank(), true, `${format}: a blank heading becomes a paragraph again`);
    await chooseStyle("h2");
    assert.equal(await inBlankHeading(), true, `${format}: the paragraph from Enter becomes a blank heading`);
    await page.keyboard.type("Title");
    assert.equal(await text(), paper(three(heading("Title"))), `${format}: the heading after Enter gets its blank lines`);

    // Enter at the end of a paragraph, then an edit elsewhere before any text.
    await open("First\n\nThird");
    await caret("First", 5);
    await page.keyboard.press("Enter");
    await caret("Third", 5);
    await page.keyboard.type("!");
    assert.equal(await text(), paper("First\n\nThird!"), `${format}: a blank paragraph from Enter does not block another edit`);

    // Paste into that blank paragraph, then edit and undo, each in its own host undo group.
    await page.waitForTimeout(1100);
    await clickBlank();
    await pasteText(page, "one\n\ntwo");
    const pasted = (last = "two", first = "First") => paper(`${first}\n\none\n\n${last}\n\nThird!`);
    assert.equal(await text(), pasted(), `${format}: pasted paragraphs stay separate`);
    await page.waitForTimeout(1100);
    await page.keyboard.type("X");
    assert.equal(await text(), pasted("twoX"), `${format}: typing goes on after the pasted text`);
    await page.waitForTimeout(1100);
    await caret("First", 5);
    await page.keyboard.type("?");
    assert.equal(await text(), pasted("twoX", "First?"), `${format}: the paragraph before the paste stays editable`);
    await page.waitForTimeout(1100);
    for (const [expected, undone] of [[pasted("twoX"), "the edit"], [pasted(), "the typing"], [paper("First\n\nThird!"), "the paste"]]) {
      await page.keyboard.press("Control+z");
      assert.equal(await text(), expected, `${format}: undo removes ${undone}`);
    }

    await empty();
    await pasteText(page, "one");
    assert.equal(await text(), paper(three("one")), `${format}: one pasted paragraph goes into the emptied paragraph`);
    await page.keyboard.type("X");
    assert.equal(await text(), paper(three("oneX")), `${format}: typing goes on after one pasted paragraph`);

    await empty();
    await page.keyboard.press("Enter");
    assert.equal(await text(), paper(three("")), `${format}: Enter in an emptied paragraph adds nothing`);
    assert.equal(await inBlank(), true, `${format}: Enter leaves the caret in the emptied paragraph`);
    await page.keyboard.type("New");
    assert.equal(await text(), paper(three("New")), `${format}: text after Enter goes into the emptied paragraph`);

    if (format === "markdown" || format === "quarto") {
      const spaced = (second, first = "First", third = "Third") => `${first}\n\n&nbsp;\n\n${second}\n\n${third}`;
      await empty(spaced);
      await page.keyboard.type("New");
      assert.equal(await text(), paper(spaced("New")), `${format}: text goes after the &nbsp; paragraph`);
      await caret("Third", 5);
      await page.keyboard.type("!");
      assert.equal(await text(), paper(spaced("New", "First", "Third!")), `${format}: the next paragraph keeps &nbsp;`);
      await caret("First", 5);
      await page.keyboard.type("!");
      assert.equal(await text(), paper(spaced("New", "First!", "Third!")), `${format}: the previous paragraph keeps &nbsp;`);
    }

    // Vim p from the paragraph before the blank one, then from the blank one itself.
    for (const fromBlank of [false, true]) {
      await open(three("X"), "vim");
      await caret("X", 0);
      for (const key of ["d", "d"]) await page.keyboard.press(key);
      assert.equal(await text(), paper("First\n\nThird"), `${format}: dd removes the paragraph`);
      await caret("First", 5);
      for (const key of ["A", "Enter"]) await page.keyboard.press(key);
      assert.equal(await inBlank(), true, `${format}: Enter opens a blank paragraph`);
      await page.keyboard.press("Escape");
      if (fromBlank) await clickBlank();
      await page.keyboard.press("p");
      assert.equal(await text(), paper(three("X")), `${format}: p writes a separate paragraph`);
      for (const key of ["A", "Y"]) await page.keyboard.press(key);
      assert.equal(await text(), paper(three("XY")), `${format}: the paragraph from p stays editable`);
      await caret("Third", 5);
      await page.keyboard.type("!");
      assert.equal(await text(), paper(three("XY", "First", "Third!")), `${format}: the paragraph after p stays editable`);
    }
  }
}
