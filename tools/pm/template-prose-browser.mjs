import assert from "node:assert/strict";

/** Real Chromium typing through literal template metadata and multiline cell alt text. */
export async function checkTemplateProse(page) {
  const editor = page.locator(".pm-paper .ProseMirror");
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected, { timeout: 3500 }).catch(async () => assert.equal(await page.evaluate(() => window.currentText()), expected));
    assert.equal(await page.evaluate(() => window.currentText()), expected);
  };
  const mount = async (format, source) => {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await editor.waitFor({ state: "visible" });
    await sourceIs(source);
  };
  const insert = async (needle, text) => {
    assert.ok(await page.evaluate(value => window.caretAt(value, value.length), needle));
    await page.keyboard.type(text);
  };
  const undo = async expected => {
    await page.keyboard.press("Control+z");
    await sourceIs(expected);
  };
  const insertAt = async (needle, offset, text) => {
    assert.ok(await page.evaluate(({needle, offset}) => window.caretAt(needle, offset), {needle, offset}));
    await page.keyboard.type(text);
  };
  const emptyNoteSource = "Before \\todo[inline]{Review} after.\n\nFollowing.";
  await mount("latex", emptyNoteSource);
  await editor.locator("p").filter({ hasText: "Review" }).waitFor({ state: "visible" });
  assert.ok(await page.evaluate(() => window.caretAt("Review", 6)));
  for (let index = 0; index < 6; index++) await page.keyboard.press("Backspace");
  await sourceIs("Before  after.\n\nFollowing.");
  // Backspace retains the active mark for immediate retyping at this caret.
  await page.keyboard.type("z");
  const refilledNote = emptyNoteSource.replace("Review", "z");
  await sourceIs(refilledNote);
  await insert("Following", "X");
  await sourceIs(refilledNote.replace("Following", "FollowingX"));

  await mount("latex", emptyNoteSource);
  await editor.locator("p").filter({ hasText: "Review" }).waitFor({ state: "visible" });
  await insertAt("Review", 3, "\\");
  const escapedNote = emptyNoteSource.replace("Review", "Rev\\textbackslash{}iew");
  await sourceIs(escapedNote);
  // Continue at the browser's live caret after the newly escaped character.
  await page.keyboard.type("z");
  const continuedNote = emptyNoteSource.replace("Review", "Rev\\textbackslash{}ziew");
  await sourceIs(continuedNote);
  await insert("Following", "X");
  await sourceIs(continuedNote.replace("Following", "FollowingX"));

  let linked = String.raw`\documentclass{article}
\begin{document}
\href{https://example.test/manual}{Read \emph{Manual} and \textbf{Results}}

Following linked paragraph.
\end{document}
`;
  await mount("latex", linked);
  for (const [needle, offset, typed, oldSource, newSource] of [
    ["Read", 0, "Please ", "{Read ", "{Please Read "],
    ["Manual", 3, "x", "Manual", "Manxual"],
    ["Manxual", 7, "y", "Manxual}", "Manxualy}"],
    // At a shared boundary the caret inherits the preceding plain link text.
    ["Results", 0, "New ", String.raw`\textbf{Results}`, String.raw`New \textbf{Results}`],
    ["Results", 7, "!", "Results}", "Results!}"],
  ]) {
    await insertAt(needle, offset, typed);
    linked = linked.replace(oldSource, newSource);
    await sourceIs(linked);
  }
  await page.waitForTimeout(1100);
  await insert("Following linked", " revised");
  await sourceIs(linked.replace("Following linked", "Following linked revised"));
  await undo(linked);

  const noteSource = linked.replace("\n\nFollowing linked paragraph.", "\n\n\\todo[inline]{Review wording}\n\nFollowing linked paragraph.");
  await mount("latex", noteSource);
  await insertAt("Review wording", 6, " 50%");
  const noted = noteSource.replace("Review wording", "Review 50\\% wording");
  await sourceIs(noted);
  await page.waitForTimeout(1100); // Keep the adjacent prose edit a separate undo group.
  await insert("Following linked", " checked");
  await sourceIs(noted.replace("Following linked", "Following linked checked"));
  await undo(noted);
  assert.equal((await editor.textContent()).includes("Review 50% wording"), true, "note remains editable prose after adjacent undo");
  assert.equal(await page.evaluate(() => window.currentText()), noted, "note options, escaped percent and neighboring link stay exact");

  let variants = String.raw`#show: paper.with(
  authors: ("Ada", [Bert], (name: [Cora], affiliation: [North \# lab]),),
  affiliation: [West lab],
  abstract: "Measured \"quote\" effects.",
  keywords: ([Rain], "Yield", computed-key),
)

Body stays.
`;
  await mount("typst", variants);
  for (const [needle, offset, typed, oldSource, newSource] of [
    ["Ada", 0, "Dr ", '"Ada"', '"Dr Ada"'],
    ["Bert", 2, "x", "Bert", "Bexrt"],
    ["Bexrt", 5, ' (', "Bexrt", "Bexrt ("],
    ["Bexrt (", 7, '"A', "Bexrt (", 'Bexrt ("A'],
    ["Cora", 4, " Smith", "Cora", "Cora Smith"],
    ["North", 5, " #", "North", String.raw`North \#`],
    ["West", 0, "New ", "West", "New West"],
    ["Measured", 8, ' "new"', "Measured", String.raw`Measured \"new\"`],
    ["effects", 3, "x", "effects", "effxects"],
    ["Rain", 0, "Wet ", "Rain", "Wet Rain"],
    ["Yield", 5, ' "net"', "Yield", String.raw`Yield \"net\"`],
  ]) {
    await insertAt(needle, offset, typed);
    variants = variants.replace(oldSource, newSource);
    await sourceIs(variants);
  }
  await page.waitForTimeout(1100);
  await insert("Body", " revised");
  await sourceIs(variants.replace("Body stays.", "Body revised stays."));
  await undo(variants);

  // The host normalizes CRLF at import. Unit cases also exercise native CRLF.
  const typst = '#show: paper.with(\n  title: [Rain and fields],\n  abstract: [First paragraph.\n\nSecond paragraph.],\n)\n\nFollowing body.\n';
  await mount("typst", typst);
  const title = editor.locator(".pm-document-title");
  await title.click();
  await page.keyboard.press("Home");
  await page.waitForFunction(() => document.querySelector(".pm-paper").pmEditor.state.selection.from === 1);
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.type("fall");
  const titled = typst.replace("Rain and fields", "Rainfall and fields");
  await sourceIs(titled);
  const abstract = editor.locator(".pm-document-abstract");
  await insert("Second", " revised");
  const revised = titled.replace("Second paragraph.", "Second revised paragraph.");
  await sourceIs(revised);
  await page.waitForTimeout(1100); // Separate host undo groups.
  await insert("Following", " revised");
  await sourceIs(revised.replace("Following body.", "Following revised body."));
  await undo(revised);
  assert.equal(await title.textContent(), "Rainfall and fields");
  assert.ok((await abstract.textContent()).endsWith("Second revised paragraph."));

  // A second synthetic mount combines bracket authors, quoted index terms,
  // and a caption-first table whose native style functions remain untouched.
  let literalTable = String.raw`#show: paper.with(
  title: [District report],
  authors: ((name: [Alex \# One],),),
  index-terms: ("Rain", "Fields"),
)

#figure(
  caption: [District measurements],
  placement: top,
  table(
    // Preserve this private styling note.
    columns: (6em, auto),
    align: (left, right),
    stroke: (col, row) => if row >= 2 { (bottom: 1pt + red) },
    fill: (col, row) => if calc.rem(row, 2) == 0 { gray },
    table.header[Region][Count],
    [North], [57.9],
    [South], [108.2],
  ),
) <tab:districts>

Following district body.
`;
  await mount("typst", literalTable);
  for (const [needle, text, encoded] of [
    ["Alex", " #", String.raw` \#`],
    ["One", " revised", " revised"],
    ["Rain", ' "wet"', String.raw` \"wet\"`],
    ["Fields", " revised", " revised"],
    ["District measurements", " revised", " revised"],
    ["Region", " name", " name"],
    ["North", " east", " east"],
    ["Following district", " revised", " revised"],
  ]) {
    await insert(needle, text);
    literalTable = literalTable.replace(needle, needle + encoded);
    await sourceIs(literalTable);
  }
  assert.equal((await editor.textContent()).includes("private styling note"), false);
  await page.waitForTimeout(1100);
  await insert("108.2", "0");
  await sourceIs(literalTable.replace("108.2", "108.20"));
  await undo(literalTable);

  // A click in the second paragraph must not suppress the very next native
  // document-start key, even when the editor was previously unfocused.
  const navigation = "First paragraph stays.\n\nSecond paragraph stays.\n";
  await mount("markdown", navigation);
  await editor.locator("p").filter({ hasText: /^Second paragraph stays\.$/ }).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Start ");
  await sourceIs("Start " + navigation);

  // Find an actual wrapped visual line from DOM geometry, independently of
  // ProseMirror selection mapping. Home should edit its start, not the block start.
  const wrappedText = "A field survey records rainfall and harvest outcomes across many villages while researchers compare seasonal changes and explain the resulting estimates in ordinary prose.";
  const wrapped = "Earlier paragraph.\n\n" + wrappedText + "\n";
  await mount("markdown", wrapped);
  const paragraph = editor.locator("p").filter({ hasText: wrappedText });
  const width = await page.addStyleTag({ content: ".pm-paper .ProseMirror p { max-width: 280px !important; }" });
  try {
    const line = await paragraph.evaluate(element => {
      const text = [...element.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
      if (!text) throw Error("Wrapped prose has no DOM text");
      const positions = [];
      for (let offset = 0; offset < text.length; offset++) {
        const range = document.createRange();
        range.setStart(text, offset); range.setEnd(text, offset + 1);
        const rect = range.getBoundingClientRect();
        positions.push({ offset, top: rect.top, left: rect.left, right: rect.right, height: rect.height });
      }
      const next = positions.find(position => position.top > positions[0].top + 1);
      if (!next) throw Error("Prose did not wrap");
      const sameLine = positions.filter(position => Math.abs(position.top - next.top) < 1);
      const click = sameLine[Math.min(8, sameLine.length - 1)];
      return { start: next.offset, x: (click.left + click.right) / 2, y: click.top + click.height / 2 };
    });
    await page.mouse.click(line.x, line.y);
    await page.keyboard.press("Home");
    await page.keyboard.type("Line ");
    const changed = wrappedText.slice(0, line.start) + "Line " + wrappedText.slice(line.start);
    await sourceIs(wrapped.replace(wrappedText, changed));
  } finally {
    await width.evaluate(style => style.remove());
  }

  const quarto = 'Before stays.\n\n```{r}\n#| fig-alt: |\n#|   Blue dots indicate observations.  \n#|   A line indicates their trend.\nplot(x)\n```\n\nFollowing body.\n';
  await mount("quarto", quarto);
  const alt = page.locator('.pm-quarto-cell-caption p[data-layout-label="fig-alt"]');
  assert.equal(await alt.count(), 2, "both literal alt lines retain their field meaning");
  const second = alt.filter({ hasText: /^A line indicates their trend\.$/ });
  await insert("A line", " clearly");
  const described = quarto.replace("A line indicates", "A line clearly indicates");
  await sourceIs(described);
  assert.equal(await second.count(), 0);
  assert.equal(await alt.filter({ hasText: /^A line clearly indicates their trend\.$/ }).count(), 1);
  await page.waitForTimeout(1100); // Separate host undo groups.
  await insert("Following", " revised");
  await sourceIs(described.replace("Following body.", "Following revised body."));
  await undo(described);
  assert.equal(await alt.count(), 2);
  assert.equal(await alt.filter({ hasText: /^A line clearly indicates their trend\.$/ }).count(), 1);
}
