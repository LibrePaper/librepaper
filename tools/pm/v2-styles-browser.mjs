import assert from "node:assert/strict";
import { chooseBlockStyle, headingControl } from "./heading-control-browser.mjs";
import { pressUndo, pressRedo } from "./v2-toolbar-shortcuts-browser.mjs";

/** App toolbar and native source host, with real browser selections. */
export async function checkV2Styles(page) {
  const sourceIs = async expected => {
    const acceptable = Array.isArray(expected) ? expected : [expected];
    await page.waitForFunction(values => values.includes(window.currentText()), acceptable);
    const actual = await page.evaluate(() => window.currentText());
    assert.ok(acceptable.includes(actual), `Expected one of ${JSON.stringify(acceptable)}, got ${JSON.stringify(actual)}`);
    assert.equal(await page.locator(".pmv2-content").count(), 1, "the case remains in V2");
  };
  const caret = async (text, offset = 0) => {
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
  const selectWord = async (word, fragment = word) => {
    await caret(fragment);
    for (let index = 0; index < word.length; index++) await page.keyboard.press("Shift+ArrowRight");
    await page.waitForFunction(word => { const {doc,selection} = document.querySelector(".pm-paper").pmV2.view.state;return doc.textBetween(selection.from,selection.to) === word; },word,{timeout:2500});
    assert.equal(await page.evaluate(() => {
      const view = document.querySelector(".pm-paper").pmV2.view;
      return view.state.doc.textBetween(view.state.selection.from, view.state.selection.to);
    }), word);
  };
  const toolbar = page.locator(".pm-app-toolbar");
  const refused = async (source, label) => {
    await sourceIs(source);
    await page.waitForFunction(() => Boolean(document.querySelector(".pmv2-edit-status")?.textContent.trim()));
    assert.equal(await page.evaluate(() => document.querySelector(".pm-paper").pmV2.view.hasFocus()), true, `${label}: editor keeps focus`);
  };
  const cleared = async label => assert.equal(await page.locator(".pmv2-edit-status").textContent(), "", `${label}: accepted typing clears feedback`);
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    {
      const markedMiddle = format === "latex" ? String.raw`\emph{Remove} \textbf{this} paragraph.`
        : format === "typst" ? "_Remove_ *this* paragraph." : "*Remove* **this** paragraph.";
      const visibleMiddle = "Remove this paragraph.";
      const before = "First paragraph.", after = "Last paragraph.";
      const paragraphs = page.locator(".pmv2-content p");
      for (const [middle, trailingBreak] of [[markedMiddle, false], [visibleMiddle, true]]) {
        const source = [before, middle, after].join("\n\n");
        await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
        await page.locator(".pmv2-content").waitFor({ state: "visible" });
        await sourceIs(source);
        await selectWord(visibleMiddle, "Remove");
        if (trailingBreak) {
          await page.keyboard.press("Shift+ArrowRight");
          await page.waitForFunction(({ middle, after }) => {
            const { $from, $to } = document.querySelector(".pm-paper").pmV2.view.state.selection;
            return $from.parent.textContent === middle && $from.parentOffset === 0 &&
              $to.parent.textContent === after && $to.parentOffset === 0;
          }, { middle: visibleMiddle, after });
        }

        await page.keyboard.press("Delete");
        if (trailingBreak) await sourceIs(`${before}\n\n${after}`);
        else await page.waitForFunction(source => window.currentText() !== source, source);
        assert.deepEqual((await paragraphs.allTextContents()).filter(text => text.trim()), [before, after]);
        await cleared(`${format}: paragraph Delete`);
        await page.keyboard.press("Control+z");
        await sourceIs(source);
        assert.deepEqual(await paragraphs.allTextContents(), [before, visibleMiddle, after]);
      }
    }
    if (format !== "latex") {
      const heading = format === "typst" ? "== + Results" : "## 1. Results", source = heading + "\n\nFollowing.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await caret("Results", 7);
      const level = headingControl(page);
      assert.equal(await level.getAttribute("data-block-style"), "h2");
      await chooseBlockStyle(page, "paragraph");
      await refused(source, `${format}: demotion cannot reinterpret heading text as a list`);
      assert.equal(await level.getAttribute("data-block-style"), "h2", `${format}: refused demotion restores heading selection`);
      assert.equal(await page.locator(".pmv2-content h2").textContent(), heading.slice(3));
      await page.keyboard.type("X");
      await sourceIs(source.replace("Results", "ResultsX"));
      await cleared(`${format}: accepted heading typing`);
      assert.equal(await page.locator(".pmv2-content h2").textContent(), heading.slice(3) + "X");
      assert.equal(await level.getAttribute("data-block-style"), "h2");
      await page.keyboard.press("Control+z");
      await sourceIs(source);
      assert.equal(await page.locator(".pmv2-content h2").textContent(), heading.slice(3));
    }
    {
      const item = format === "latex" ? "\\begin{itemize}\n\\item Entry text.\n\\end{itemize}\n\nFollowing." : "- Entry text.\n\nFollowing.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source: item });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await caret("Entry", 5);
      const level = headingControl(page);
      await chooseBlockStyle(page, "h2");
      await refused(item, `${format}: heading inside list item`);
      assert.equal(await level.getAttribute("data-block-style"), "paragraph", `${format}: refused heading restores block style`);
      await page.keyboard.type("X");
      await sourceIs(item.replace("Entry", "EntryX"));
      await cleared(format);
      await page.keyboard.press("Control+z");
      await sourceIs(item);
    }
    {
      const italicize = text => format === "latex" ? `\\emph{${text}}` : format === "typst" ? `_${text}_` : `*${text}*`;
      const source = `Start blue ${italicize("sky high")} later.`;
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const italic = toolbar.getByRole("button", { name: "Italic", exact: true });
      const bold = toolbar.getByRole("button", { name: "Bold", exact: true });
      const markedText = async tag => (await page.locator(`.pmv2-content ${tag}`).allTextContents()).join(" ").replace(/\s+/g, " ").trim();
      const selection = () => page.evaluate(() => {
        const { doc, selection } = document.querySelector(".pm-paper").pmV2.view.state;
        return doc.textBetween(selection.from, selection.to);
      });

      await selectWord("high");
      await italic.click();
      await page.waitForFunction(source => window.currentText() !== source, source);
      const partlyItalic = await page.evaluate(() => window.currentText());
      assert.equal(await markedText("em"), "sky");
      assert.equal(await selection(), "high");

      await selectWord("blue sky", "blue");
      assert.equal(await italic.getAttribute("aria-pressed"), "mixed", `${format}: italic applies to part of the selection`);
      await bold.click();
      await page.waitForFunction(source => window.currentText() !== source, partlyItalic);
      assert.equal(await markedText("strong"), "blue sky");
      assert.equal(await markedText("em"), "sky");
      assert.equal(await selection(), "blue sky");
      assert.equal(await bold.getAttribute("aria-pressed"), "true");
      assert.equal(await italic.getAttribute("aria-pressed"), "mixed");

      await page.keyboard.press("Control+z");
      await sourceIs(partlyItalic);
      assert.equal(await markedText("strong"), "");
      assert.equal(await markedText("em"), "sky");
      await page.keyboard.press("Control+z");
      await sourceIs(source);
      assert.equal(await markedText("em"), "sky high");
    }
    {
      const source = "Start  later.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await caret(source, 6);
      const styles = [["Bold", "strong"], ["Italic", "em"], ["Superscript", "sup"]];
      for (const [label] of styles) {
        const button = toolbar.getByRole("button", { name: label, exact: true });
        await button.click();
        assert.equal(await button.getAttribute("aria-pressed"), "true", `${format}: pending ${label} is announced`);
      }
      await sourceIs(source);
      await page.keyboard.type("Ion");
      await page.waitForFunction(() => document.querySelector(".pmv2-content").textContent === "Start Ion later.");
      for (const [label, tag] of styles) {
        assert.deepEqual(await page.locator(`.pmv2-content ${tag}`).allTextContents(), ["Ion"]);
        const button = toolbar.getByRole("button", { name: label, exact: true });
        assert.equal(await button.getAttribute("aria-pressed"), "true", `${format}: pending ${label} survives typing`);
      }
      assert.notEqual(await page.evaluate(() => window.currentText()), source);
      await cleared(format);
    }
    {
      const strong = format === "latex" ? "\\textbf{sky}" : format === "typst" ? "*sky*" : "**sky**";
      const source = `Start blue ${strong} later.`;
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await selectWord("blue sky", "blue");
      await page.keyboard.type("R");
      await sourceIs("Start R later.");
      await page.keyboard.press("Control+z");
      await sourceIs(source);
      await page.keyboard.press("Control+Shift+z");
      await sourceIs("Start R later.");
    }

    for (const [label, shortcut, tex, typ, md] of [["Bold", "Control+b", "\\textbf{", "*", "**"], ["Italic", null, "\\emph{", "_", "*"]]) {
      const source = "Start  later.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      const button = toolbar.getByRole("button", { name: label, exact: true });
      const open = format === "latex" ? tex : format === "typst" ? typ : md, close = format === "latex" ? "}" : open;
      await caret("Start  later.", 6);
      if (shortcut) await page.keyboard.press(shortcut); else await button.click();
      assert.equal(await button.getAttribute("aria-pressed"), "true", `${format}: pending ${label} is announced`);
      await sourceIs(source);
      const styled = phrase => {
        if (format === "latex") return `${open}${phrase}${close}`;
        if (format === "typst") return phrase.split(" ").map(word => word ? `${open}${word}${close}` : "").join(" ");
        const body = phrase.trimEnd();
        return `${open}${body}${close}${phrase.slice(body.length)}`;
      };
      let word = "";
      for (const key of "Word two") {
        await page.keyboard.type(key); word += key;
        await sourceIs(`Start ${styled(word)} later.`);
        assert.equal(await button.getAttribute("aria-pressed"), "true");
      }
      await button.click();
      assert.equal(await button.getAttribute("aria-pressed"), "false", `${format}: ${label} turns off at the caret`);
      await page.keyboard.type(" plain");
      const expected = `Start ${styled("Word two")} plain later.`;
      await sourceIs(expected);
      await caret("later", 1);
      await button.click();
      assert.equal(await button.getAttribute("aria-pressed"), "true");
      await sourceIs(expected);
      await caret("Start", 2);
      assert.equal(await button.getAttribute("aria-pressed"), "false", `${format}: caret movement clears pending ${label}`);
      await sourceIs(expected);
      await page.evaluate(() => window.switchSource(false));
      await page.locator(".cm-content").first().waitFor({ state: "visible" });
      assert.equal(await page.locator(".cm-content").first().textContent(), expected,
        `${format}: Source mode retains exact ${label} spelling`);
      await page.evaluate(() => window.switchSource(true));
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await sourceIs(expected);
      const tag = label === "Bold" ? "strong" : "em";
      const markedWords = () => page.locator(`.pmv2-content ${tag}`).allTextContents();
      assert.equal((await markedWords()).join(" ").replace(/\s+/g, " "), "Word two");
      // A selected toolbar mark is an isolated native history operation; the
      // earlier typing burst may be grouped differently by Loro.
      await selectWord("plain");
      await button.click();
      const marked = expected.replace(" plain ", ` ${open}plain${close} `);
      await sourceIs(marked);
      assert.equal((await markedWords()).join(" ").replace(/\s+/g, " "), "Word two plain");
      await page.locator(".pmv2-content").focus();
      await page.keyboard.press("Control+z");
      await sourceIs(expected);
      assert.equal((await markedWords()).join(" ").replace(/\s+/g, " "), "Word two");
      await page.keyboard.press("Control+Shift+z");
      await sourceIs(marked);
      assert.equal((await markedWords()).join(" ").replace(/\s+/g, " "), "Word two plain");
    }

    {
      const styles = [
        { label: "Bold", tag: "strong" },
        { label: "Italic", tag: "em" },
        { label: "Superscript", tag: "sup" },
      ];
      const spellings = {
        latex: [String.raw`\textbf{Ion}`, String.raw`\textbf{\emph{Ion}}`, String.raw`\textbf{\emph{\textsuperscript{Ion}}}`,
          String.raw`\textbf{\textsuperscript{Ion}}`, String.raw`\textsuperscript{Ion}`],
        typst: ["*Ion*", "*_Ion_*", "*_#super[Ion]_*", "*#super[Ion]*", "#super[Ion]"],
        markdown: ["**Ion**", ["***Ion***", "**_Ion_**", "__*Ion*__"], ["***^Ion^***", "**_^Ion^_**", "__*^Ion^*__"],
          ["**^Ion^**", "__^Ion^__"], "^Ion^"],
      };
      const [bold, boldItalic, all, boldSuper, superOnly] = spellings[format === "quarto" ? "markdown" : format];
      const source = "Before Ion after.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await selectWord("Ion");

      for (const [toggle, spelling, active] of [
        ["Bold", bold, ["Bold"]],
        ["Italic", boldItalic, ["Bold", "Italic"]],
        ["Superscript", all, ["Bold", "Italic", "Superscript"]],
        ["Italic", boldSuper, ["Bold", "Superscript"]],
        ["Bold", superOnly, ["Superscript"]],
        ["Superscript", "Ion", []],
      ]) {
        await toolbar.getByRole("button", { name: toggle, exact: true }).click();
        await sourceIs([spelling].flat().map(value => source.replace("Ion", value)));
        assert.equal(await page.evaluate(() => {
          const { doc, selection } = document.querySelector(".pm-paper").pmV2.view.state;
          return doc.textBetween(selection.from, selection.to);
        }), "Ion", `${format}: selection after toggling ${toggle}`);
        for (const { label, tag } of styles) {
          const enabled = active.includes(label);
          const button = toolbar.getByRole("button", { name: label, exact: true });
          assert.equal(await button.getAttribute("aria-pressed"), String(enabled), `${format}: ${label} after toggling ${toggle}`);
          assert.deepEqual(await page.locator(`.pmv2-content ${tag}`).allTextContents(), enabled ? ["Ion"] : []);
        }
      }
    }

    if (page.context().browser()?.browserType().name() === "chromium") {
      const source = "Start  later.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await caret(source, 6);
      await page.keyboard.press("Control+b");
      assert.equal(await toolbar.getByRole("button", { name: "Bold", exact: true }).getAttribute("aria-pressed"), "true");
      const cdp = await page.context().newCDPSession(page);
      try {
        for (const text of ["か", "かん", "漢"]) {
          await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
          await page.waitForFunction(text => document.querySelector(".pmv2-content")?.textContent.includes(`Start ${text}`), text);
          await sourceIs(source);
        }
        await cdp.send("Input.insertText", { text: "漢" });
        const wrap = text => format === "latex" ? `\\textbf{${text}}` : format === "typst" ? `*${text}*` : `**${text}**`;
        const committed = source.replace("Start ", `Start ${wrap("漢")}`);
        await sourceIs(committed);
        assert.equal(await page.locator(".pmv2-content strong").textContent(), "漢");
        await page.keyboard.type("x");
        const continued = committed.replace(wrap("漢"), wrap("漢x"));
        await sourceIs(continued);
        assert.equal(await page.locator(".pmv2-content strong").textContent(), "漢x", `${format}: composition caret remains inside bold`);
        await page.keyboard.press("Control+z");
        await sourceIs(committed);
        assert.equal(await page.locator(".pmv2-content strong").textContent(), "漢");
        await page.keyboard.press("Control+z");
        await sourceIs(source);
        assert.equal(await page.locator(".pmv2-content strong").count(), 0);
        assert.equal(await page.locator(".pm-app-recovery").count(), 0);
      } finally { await cdp.detach(); }
    }

    for (const [command, label, typst, latex, markdown, tag] of [
      ["superscript", "Superscript", "#super[", "\\textsuperscript{", "^", "sup"],
      ["subscript", "Subscript", "#sub[", "\\textsubscript{", "~", "sub"],
    ]) {
      const source = "Before Ion after.\n\nFollowing prose.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source, "default"), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      await sourceIs(source);
      const button = toolbar.getByRole("button", { name: label, exact: true });
      assert.equal(await button.isEnabled(), true, `${format}: ${command} is available`);
      await selectWord("Ion");
      await button.click();
      const open = format === "latex" ? latex : format === "typst" ? typst : markdown;
      const close = format === "latex" ? "}" : format === "typst" ? "]" : markdown;
      const styled = source.replace("Ion", `${open}Ion${close}`);
      await sourceIs(styled);
      assert.equal(await button.getAttribute("aria-pressed"), "true", `${format}: ${command} selection is announced`);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).textContent(), "Ion");
      await pressUndo(page);
      await sourceIs(source);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).count(), 0);
      await pressRedo(page);
      await sourceIs(styled);
      await caret("Ion", 1);
      await page.keyboard.type("Z");
      const continued = styled.replace("Ion", "IZon");
      await sourceIs(continued);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).textContent(), "IZon");
      await caret("Following", 9);
      await page.keyboard.type("Q");
      const following = continued.replace("Following", "FollowingQ");
      await sourceIs(following);
      await selectWord("IZon");
      await button.click();
      const unstyled = following.replace(`${open}IZon${close}`, "IZon");
      await sourceIs(unstyled);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).count(), 0);
      await pressUndo(page);
      await sourceIs(following);
      assert.equal(await page.locator(`.pmv2-content ${tag}`).textContent(), "IZon");
    }
  }
}
