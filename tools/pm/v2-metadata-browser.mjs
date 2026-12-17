// Standalone V2 browser checks for editable YAML front matter (Markdown and
// Quarto), quoted Quarto cell captions, and Typst string literals.
import assert from "node:assert/strict";

const crlf = text => text.replaceAll("\n", "\r\n");
/** Front matter with three editable values and two hidden keys. */
const yaml = (title, author, abstract) =>
  `---\ntitle: ${title}\nauthor: ${author}\nabstract: ${abstract}\nformat: html\nbibliography: refs.bib\n---\n\nBody text.\n`;
/** Typst template with an editable title and abstract, a computed author list, then one #text call. */
const typst = (title, text) =>
  `#show: paper.with(\n  title: ${title},\n  authors: ((name: "Private author"),),\n  abstract: "Short abstract.",\n)\n\n#text("${text}")\n\nBody text.\n`;
/** Closed Quarto cell with one caption option; the label, echo option and code stay protected. */
const cell = (option, label = "fig-a") =>
  `Before.\n\n\`\`\`{r}\n#| label: ${label}\n#| ${option}\n#| echo: false\nplot(x)\n\`\`\`\n\nAfter.\n`;
const metadata = 'p[data-kind="metadata"]';

/** Standalone V2 page is already loaded; every edit is real keyboard or clipboard input. */
export async function checkV2Metadata(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta" : "Control");
  const mount = (format, source) => page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source });
  const select = (anchor, head = anchor) => page.evaluate(({ anchor, head }) =>
    window.pmV2Demo.editor.selectSource(anchor, head), { anchor, head });
  const type = text => page.keyboard.type(text);
  const press = key => page.keyboard.press(key);
  const paste = text => page.evaluate(value => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    document.querySelector(".pmv2-content").dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, text);
  const nativeSource = () => page.evaluate(() => window.pmV2Demo.source);
  const settle = async (predicate, arg, label) => {
    try {
      await page.waitForFunction(predicate, arg);
    } catch (error) {
      throw new Error(`${label}: ${error.message.split("\n")[0]}`);
    }
  };
  const expectSource = async (expected, label) => {
    await settle(value => window.pmV2Demo.source === value, expected, `${label}: source did not reach the expected bytes`);
    assert.equal(await nativeSource(), expected, `${label}: source`);
    assert.equal(await page.locator("#v2-source").inputValue(), expected.replace(/\r\n/g, "\n"), `${label}: native textarea`);
  };
  const expectVisible = async ([selector, values], label) => {
    await settle(([selector, values]) => {
      const texts = [...document.querySelectorAll(`.pmv2-content ${selector}`)].map(node => node.textContent);
      return texts.length === values.length && texts.every((text, index) => text === values[index]);
    }, [selector, values], `${label}: visible ${selector} did not reach ${JSON.stringify(values)}`);
    assert.deepEqual(await page.locator(`.pmv2-content ${selector}`).allTextContents(), values, `${label}: visible ${selector}`);
  };
  const hiddenText = async (words, label) => {
    const text = await page.locator(".pmv2-content").textContent();
    for (const word of words) assert.equal(text.includes(word), false, `${label}: hidden text "${word}" must not be visible`);
  };
  const actions = {
    Enter: () => press("Enter"),
    bold: () => press(`${modifier}+b`),
    italic: () => press(`${modifier}+i`),
    "multiline paste": () => paste("a\nb"),
  };
  /**
   * A refused edit leaves source and text unchanged. One accepted key afterwards
   * proves the editor still answers, so a slow change cannot pass as a refusal.
   */
  const refuse = async ({ label, format, base, range: [from, to], act, probe, expected, visible }) => {
    await mount(format, base);
    await select(from, to);
    await act();
    assert.equal(await nativeSource(), base, `${label}: refused edit must not change the source`);
    await select(probe);
    await type("Z");
    await expectSource(expected, label);
    await expectVisible(visible, label);
  };

  // YAML front matter, Markdown and Quarto: title is a heading; author and abstract are paragraphs.
  for (const format of ["markdown", "quarto"]) {
    const label = `${format} YAML`;
    const base = yaml('"Old title"', "'Jane Doe'", "Plain abstract");
    const renamed = yaml('"New title"', "'Jane Doe'", "Plain abstract");
    await mount(format, base);
    await expectVisible(["h1", ["Old title"]], `${label}: title`);
    await expectVisible([metadata, ["Jane Doe", "Plain abstract"]], `${label}: author and abstract`);
    await hiddenText(["refs.bib", "bibliography", "format"], label);

    // Middle insertion and Backspace, then undo and redo on a fresh history.
    const middle = base.indexOf("Old") + 2;
    const typedX = yaml('"OlXd title"', "'Jane Doe'", "Plain abstract");
    await select(middle);
    await type("X");
    await expectSource(typedX, `${label}: X in the middle of the title`);
    await expectVisible(["h1", ["OlXd title"]], `${label}: X visible`);
    await press("Backspace");
    await expectSource(base, `${label}: Backspace removes X`);
    await expectVisible(["h1", ["Old title"]], `${label}: Backspace visible`);
    await mount(format, base);
    await select(middle);
    await type("X");
    await expectSource(typedX, `${label}: X again`);
    await press(`${modifier}+z`);
    await expectSource(base, `${label}: undo restores the title`);
    await press(`${modifier}+Shift+z`);
    await expectSource(typedX, `${label}: redo restores X`);

    // Selecting a word and typing replaces it one key at a time.
    await mount(format, base);
    const word = base.indexOf("Old");
    await select(word, word + 3);
    await type("New");
    await expectSource(renamed, `${label}: New replaces Old`);
    await expectVisible(["h1", ["New title"]], `${label}: New visible`);

    // Double quotes and backslashes are escaped in the double-quoted title; typing continues after them.
    const escaped = yaml(String.raw`"a\"b\\c title"`, "'Jane Doe'", "Plain abstract");
    await select(renamed.indexOf("New"), renamed.indexOf("New") + 3);
    await type('a"b\\c');
    await expectSource(escaped, `${label}: quote and backslash in the title`);
    await expectVisible(["h1", ['a"b\\c title']], `${label}: escaped title visible`);

    // An apostrophe is doubled in the single-quoted author; typing continues after it.
    const apostrophe = yaml(String.raw`"a\"b\\c title"`, "'Jane O''Neil'", "Plain abstract");
    await select(escaped.indexOf("Doe"), escaped.indexOf("Doe") + 3);
    await type("O'Neil");
    await expectSource(apostrophe, `${label}: apostrophe in the author`);
    await expectVisible([metadata, ["Jane O'Neil", "Plain abstract"]], `${label}: apostrophe visible`);

    // CRLF: offsets come from the CRLF text, which is the text the editor mounts.
    const crlfBase = crlf(base);
    await mount(format, crlfBase);
    await select(crlfBase.indexOf("Old"), crlfBase.indexOf("Old") + 3);
    await type("New");
    await expectSource(crlf(renamed), `${label}: CRLF title edit keeps CRLF bytes`);
    await expectVisible(["h1", ["New title"]], `${label}: CRLF visible`);

    // Refusals: Enter, bold and italic in each value, and a multiline paste.
    const targets = [
      { name: "title", word: "Old", probe: base.indexOf("Old") + 3,
        expected: yaml('"OldZ title"', "'Jane Doe'", "Plain abstract"), visible: ["h1", ["OldZ title"]] },
      { name: "author", word: "Jane", probe: base.indexOf("Doe") + 3,
        expected: yaml('"Old title"', "'Jane DoeZ'", "Plain abstract"), visible: [metadata, ["Jane DoeZ", "Plain abstract"]] },
      { name: "abstract", word: "Plain", probe: base.indexOf("Plain") + 5,
        expected: yaml('"Old title"', "'Jane Doe'", "PlainZ abstract"), visible: [metadata, ["Jane Doe", "PlainZ abstract"]] },
    ];
    for (const target of targets) for (const [action, act] of Object.entries(actions)) {
      const from = base.indexOf(target.word);
      await refuse({ label: `${label} ${target.name} ${action}`, format, base, range: [from, from + target.word.length],
        act, probe: target.probe, expected: target.expected, visible: target.visible });
    }

    // Unquoted values promote to one double-quoted scalar when the new text would read differently.
    const plain = yaml("Old title", "'Jane Doe'", "Plain abstract");
    // A colon typed after "Plain" promotes the abstract; one more key lands right after the colon.
    await mount(format, plain);
    await select(plain.indexOf("Plain") + 5);
    await type(":");
    await expectSource(yaml("Old title", "'Jane Doe'", '"Plain: abstract"'), `${label}: colon promotes the abstract`);
    await expectVisible([metadata, ["Jane Doe", "Plain: abstract"]], `${label}: colon visible`);
    await type("Q");
    await expectSource(yaml("Old title", "'Jane Doe'", '"Plain:Q abstract"'), `${label}: caret right after the colon`);
    await expectVisible([metadata, ["Jane Doe", "Plain:Q abstract"]], `${label}: Q visible`);
    // One undo after the promoting keystroke restores the unquoted source, on a fresh history.
    await mount(format, plain);
    await select(plain.indexOf("Plain") + 5);
    await type(":");
    await press(`${modifier}+z`);
    await expectSource(plain, `${label}: one undo restores the unquoted abstract`);
    // A leading "#" promotes the title; the next key lands after the "#".
    await mount(format, plain);
    await select(plain.indexOf("Old"), plain.indexOf("Old") + 3);
    await type("#");
    await expectSource(yaml('"# title"', "'Jane Doe'", "Plain abstract"), `${label}: # promotes the title`);
    await type("x");
    await expectSource(yaml('"#x title"', "'Jane Doe'", "Plain abstract"), `${label}: x after #`);
    await expectVisible(["h1", ["#x title"]], `${label}: # visible`);
    // Quote and backslash in the unquoted value are escaped when the colon promotes it.
    const escapeBase = yaml('a"b\\c title', "'Jane Doe'", "Plain abstract");
    await mount(format, escapeBase);
    await select(escapeBase.indexOf(" title") + 6);
    await type(":");
    await expectSource(yaml(String.raw`"a\"b\\c title:"`, "'Jane Doe'", "Plain abstract"), `${label}: escaped promotion`);
    await expectVisible(["h1", ['a"b\\c title:']], `${label}: escaped promotion visible`);
    // Clearing a whole unquoted title leaves "", then typing refills it without reselecting; undo returns to the original.
    const original = yaml("Old title", "'Jane Doe'", "Plain abstract");
    await mount(format, original);
    await select(original.indexOf("Old"), original.indexOf("Old") + 9);
    await press("Backspace");
    await expectSource(yaml('""', "'Jane Doe'", "Plain abstract"), `${label}: cleared title`);
    await expectVisible(["h1", [""]], `${label}: cleared heading`);
    await type("New title");
    await expectSource(yaml('"New title"', "'Jane Doe'", "Plain abstract"), `${label}: refilled title`);
    await expectVisible(["h1", ["New title"]], `${label}: refilled heading`);
    for (let step = 0; step < 20 && (await nativeSource()) !== original; step++) {
      const before = await nativeSource();
      await press(`${modifier}+z`);
      await settle(previous => window.pmV2Demo.source !== previous, before, `${label}: undo step ${step} changed nothing`);
    }
    await expectSource(original, `${label}: undo reaches the original unquoted source`);
    await expectVisible(["h1", ["Old title"]], `${label}: undo visible`);
    // CRLF: a trailing inline comment stays on its line and the colon promotion keeps the other keys.
    const commented = crlf(`---\ntitle: Old # retained\nauthor: 'Jane Doe'\nformat: html\n---\n\nBody text.\n`);
    await mount(format, commented);
    await select(commented.indexOf("Old") + 3);
    await type(":");
    await expectSource(crlf(`---\ntitle: "Old:" # retained\nauthor: 'Jane Doe'\nformat: html\n---\n\nBody text.\n`),
      `${label}: CRLF promotion keeps comment and keys`);
    await expectVisible(["h1", ["Old:"]], `${label}: CRLF promotion visible`);
  }

  // Quarto cell captions: the caption text is visible; the fence, label, echo option and code are protected objects.
  {
    const label = "quarto caption";
    const base = cell('fig-cap: "Histogram of the sample."');
    const at = base.indexOf("Histogram") + 9;
    await mount("quarto", base);
    await expectVisible(["p", ["Before.", "Histogram of the sample.", "After."]], label);

    // Clicking each protected part opens the exact native slice; cancelling changes nothing.
    for (const [filter, slice] of [
      ["label: fig-a", '```{r}\n#| label: fig-a\n#| fig-cap: "'],
      ["plot(x)", '"\n#| echo: false\nplot(x)\n```'],
    ]) {
      await page.locator(".pmv2-opaque").filter({ hasText: filter }).click();
      await settle(value => document.querySelector(".pmv2-object-source")?.value === value, slice,
        `${label}: overlay for ${filter} must show the exact native slice`);
      await page.locator('.pmv2-source-overlay [data-pmv2-object="cancel"]').click();
      assert.equal(await nativeSource(), base, `${label}: cancelling ${filter} must not change the source`);
    }
    await select(at);
    await type("Z");
    await expectSource(cell('fig-cap: "HistogramZ of the sample."'), `${label}: edit after cancelling the overlays`);
    await expectVisible(["p", ["Before.", "HistogramZ of the sample.", "After."]], `${label}: visible after overlays`);

    // Typing in the middle, Backspace, then undo and redo on a fresh history.
    await mount("quarto", base);
    await select(at);
    await type("X");
    await expectSource(cell('fig-cap: "HistogramX of the sample."'), `${label}: X in the middle`);
    await expectVisible(["p", ["Before.", "HistogramX of the sample.", "After."]], `${label}: X visible`);
    await press("Backspace");
    await expectSource(base, `${label}: Backspace removes X`);
    await mount("quarto", base);
    await select(at);
    await type("X");
    await press(`${modifier}+z`);
    await expectSource(base, `${label}: undo restores the caption`);
    await press(`${modifier}+Shift+z`);
    await expectSource(cell('fig-cap: "HistogramX of the sample."'), `${label}: redo restores X`);

    // Selecting a word and typing replaces it.
    await mount("quarto", base);
    const sample = base.indexOf("sample");
    await select(sample, sample + 6);
    await type("plot");
    await expectSource(cell('fig-cap: "Histogram of the plot."'), `${label}: plot replaces sample`);
    await expectVisible(["p", ["Before.", "Histogram of the plot.", "After."]], `${label}: plot visible`);

    // Double quotes: the Markdown "*" is escaped, then YAML doubles the backslash; typing continues after it.
    await mount("quarto", base);
    await select(base.indexOf("Histogram"), at);
    await type("A*x");
    await expectSource(cell(String.raw`fig-cap: "A\\*x of the sample."`), `${label}: star in a double-quoted caption`);
    await expectVisible(["p", ["Before.", "A*x of the sample.", "After."]], `${label}: star visible`);

    // Single quotes: an apostrophe is doubled and a Markdown "*" takes one backslash.
    const single = cell("fig-cap: 'Sample'");
    await mount("quarto", single);
    await select(single.indexOf("Sample"), single.indexOf("Sample") + 6);
    await type("It's *");
    await expectSource(cell(String.raw`fig-cap: 'It''s \*'`), `${label}: apostrophe and star in a single-quoted caption`);
    await expectVisible(["p", ["Before.", "It's *", "After."]], `${label}: single-quoted visible`);

    // CRLF with a table caption: the other option and the code keep their CRLF bytes.
    const table = crlf(cell("tbl-cap: 'Table one'", "tbl-a"));
    await mount("quarto", table);
    await select(table.indexOf("one"), table.indexOf("one") + 3);
    await type("two's");
    await expectSource(crlf(cell("tbl-cap: 'Table two''s'", "tbl-a")), `${label}: CRLF table caption`);
    await expectVisible(["p", ["Before.", "Table two's", "After."]], `${label}: CRLF visible`);

    // Refusals: Enter, bold, italic and a multiline paste in the caption.
    for (const [action, act] of Object.entries(actions)) {
      const from = base.indexOf("sample");
      await refuse({ label: `${label} ${action}`, format: "quarto", base, range: [from, from + 6], act, probe: at,
        expected: cell('fig-cap: "HistogramZ of the sample."'), visible: ["p", ["Before.", "HistogramZ of the sample.", "After."]] });
    }
  }

  // Typst string literals: the text inside #text("...") and the template title and abstract.
  {
    const label = "typst string";
    const base = typst('"Old title"', "Alpha beta.");
    await mount("typst", base);
    await expectVisible(["h1", ["Old title"]], `${label}: title`);
    await expectVisible(["p", ["Short abstract.", "Alpha beta.", "Body text."]], `${label}: abstract and text`);
    await hiddenText(["Private", "paper.with", "authors"], label);

    // Middle insertion and Backspace, then undo and redo on a fresh history.
    const middle = base.indexOf("Alpha") + 2;
    await select(middle);
    await type("X");
    await expectSource(typst('"Old title"', "AlXpha beta."), `${label}: X in the middle`);
    await expectVisible(["p", ["Short abstract.", "AlXpha beta.", "Body text."]], `${label}: X visible`);
    await press("Backspace");
    await expectSource(base, `${label}: Backspace removes X`);
    await mount("typst", base);
    await select(middle);
    await type("X");
    await press(`${modifier}+z`);
    await expectSource(base, `${label}: undo restores the text`);
    await press(`${modifier}+Shift+z`);
    await expectSource(typst('"Old title"', "AlXpha beta."), `${label}: redo restores X`);

    // Selecting a word and typing replaces it, in the text and in the title.
    await mount("typst", base);
    const beta = base.indexOf("beta");
    await select(beta, beta + 4);
    await type("gamma");
    await expectSource(typst('"Old title"', "Alpha gamma."), `${label}: gamma replaces beta`);
    await expectVisible(["p", ["Short abstract.", "Alpha gamma.", "Body text."]], `${label}: gamma visible`);
    await mount("typst", base);
    await select(base.indexOf("Old"), base.indexOf("Old") + 3);
    await type("New");
    await expectSource(typst('"New title"', "Alpha beta."), `${label}: New replaces Old`);
    await expectVisible(["h1", ["New title"]], `${label}: New visible`);

    // Quote and backslash are escaped in the title; a quote typed into the text is escaped and typing continues.
    await mount("typst", base);
    await select(base.indexOf("Old"), base.indexOf("Old") + 3);
    await type('a"b\\c');
    await expectSource(typst(String.raw`"a\"b\\c title"`, "Alpha beta."), `${label}: quote and backslash in the title`);
    await expectVisible(["h1", ['a"b\\c title']], `${label}: escaped title visible`);
    await mount("typst", base);
    await select(beta, beta + 4);
    await type('"x');
    await expectSource(typst('"Old title"', String.raw`Alpha \"x.`), `${label}: quote in the text, then x`);
    await expectVisible(["p", ["Short abstract.", 'Alpha "x.', "Body text."]], `${label}: escaped text visible`);

    // CRLF: the mounted text carries CRLF bytes, so offsets come from it.
    const crlfBase = crlf(base);
    await mount("typst", crlfBase);
    await select(crlfBase.indexOf("beta"), crlfBase.indexOf("beta") + 4);
    await type("gamma");
    await expectSource(crlf(typst('"Old title"', "Alpha gamma.")), `${label}: CRLF text edit keeps CRLF bytes`);
    await expectVisible(["p", ["Short abstract.", "Alpha gamma.", "Body text."]], `${label}: CRLF visible`);

    // Refusals: Enter, bold, italic and a multiline paste in the text and in the title.
    const targets = [
      { name: "text", word: "beta", probe: base.indexOf("Alpha") + 5,
        expected: typst('"Old title"', "AlphaZ beta."), visible: ["p", ["Short abstract.", "AlphaZ beta.", "Body text."]] },
      { name: "title", word: "Old", probe: base.indexOf("Old") + 3,
        expected: typst('"OldZ title"', "Alpha beta."), visible: ["h1", ["OldZ title"]] },
    ];
    for (const target of targets) for (const [action, act] of Object.entries(actions)) {
      const from = base.indexOf(target.word);
      await refuse({ label: `${label} ${target.name} ${action}`, format: "typst", base, range: [from, from + target.word.length],
        act, probe: target.probe, expected: target.expected, visible: target.visible });
    }
  }
}
