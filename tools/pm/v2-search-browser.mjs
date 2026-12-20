import assert from "node:assert/strict";

const spellings = {
  latex: { bold: ["\\textbf{", "}"], escape: "\\%", comment: "% secretword" },
  typst: { bold: ["*", "*"], escape: "\\#", comment: "// secretword" },
  markdown: { bold: ["**", "**"], escape: "\\*", comment: "<!-- secretword -->" },
  quarto: { bold: ["**", "**"], escape: "\\*", comment: "<!-- secretword -->" },
};

/** The app's own search bar over the V2 projection: no source change, no focus theft. */
export async function checkV2Search(page) {
  const input = page.locator("[data-pm-search]"), status = page.locator("[data-pm-search-status]");
  const highlight = page.locator(".pmv2-content .pmv2-search-match");
  const mount = async (format, source, keys = "default") => {
    await page.evaluate(({ format, source, keys }) => window.mountCustomPaper(format, source, keys), { format, source, keys });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    await page.locator(".pmv2-content p").first().click();
  };
  const sourceIs = async expected => {
    await page.waitForFunction(value => window.currentText() === value, expected);
    assert.equal(await page.locator(".pmv2-content").count(), 1, "search retains V2");
  };
  const counted = async (current, total) => {
    await page.waitForFunction(numbers => {
      const text = document.querySelector("[data-pm-search-status]")?.textContent || "";
      return JSON.stringify(text.match(/\d+/g)) === JSON.stringify(numbers);
    }, [String(current), String(total)]);
    assert.equal(await status.getAttribute("data-search-matches"), "true");
  };
  const selected = async (from, to, label) => {
    const range = await page.evaluate(() => window.editorComponent().selection());
    assert.deepEqual(range && [range.from, range.to], [from, to], label);
  };
  const focused = selector => page.evaluate(selector => Boolean(document.activeElement?.matches(selector)), selector);

  for (const [format, { bold: [open, close], escape, comment }] of Object.entries(spellings)) {
    const source = `Alpha target one.\n\nMerge ${open}bold${close} words here.\n\nRate 50${escape} final.\n\n${comment}\n\nTarget two and target three.`;
    const places = text => [...text.toLowerCase().matchAll(/target/g)].map(match => [match.index, match.index + 6]);
    const [first, second, third] = places(source);
    await mount(format, source);
    await page.keyboard.press("Control+f");
    await input.waitFor({ state: "visible" });
    await page.waitForFunction(() => document.activeElement?.matches("[data-pm-search]"));

    await input.fill("target");
    await counted(1, 3);
    await selected(...first, `${format}: first match`);
    assert.equal(await highlight.allTextContents().then(parts => parts.join("")), "target", `${format}: the match shows while the field has focus`);
    assert.equal(await focused("[data-pm-search]"), true, `${format}: the search field keeps the focus`);
    await page.keyboard.press("Enter");
    await counted(2, 3);
    await selected(...second, `${format}: Enter moves on and ignores case`);
    await page.locator("[data-pm-search-next]").click();
    await counted(3, 3);
    await selected(...third, `${format}: next button`);
    await page.locator("[data-pm-search-next]").click();
    await counted(1, 3);
    await selected(...first, `${format}: next wraps around`);
    await page.locator("[data-pm-search-previous]").click();
    await counted(3, 3);
    await selected(...third, `${format}: previous wraps around`);
    await input.press("Shift+Enter");
    await counted(2, 3);
    await selected(...second, `${format}: Shift+Enter moves back`);

    await input.fill("TARGET ONE");
    await counted(1, 1);
    await selected(first[0], first[1] + 4, `${format}: different case`);
    await input.fill("rge bold wor");
    await counted(1, 1);
    await selected(source.indexOf("rge "), source.indexOf("words") + 3, `${format}: match across bold text`);
    assert.equal(await highlight.allTextContents().then(parts => parts.join("")), "rge bold wor");
    await input.fill(escape[1]);
    await counted(1, 1);
    await selected(source.indexOf(escape), source.indexOf(escape) + 2, `${format}: escaped character`);
    for (const query of ["secretword", open + "bold", "50\\"]) {
      await input.fill(query);
      await page.waitForFunction(() => /no matches/i.test(document.querySelector("[data-pm-search-status]")?.textContent || ""));
      assert.equal(await status.getAttribute("data-search-matches"), "false", `${format}: ${query} is not visible text`);
      assert.equal(await highlight.count(), 0);
    }
    await sourceIs(source);

    // A change made while the bar is open: the next step searches the new text.
    await input.fill("target");
    await counted(1, 3);
    await page.evaluate(() => window.remoteInsert("target ", 0));
    const changed = "target " + source;
    await sourceIs(changed);
    await input.press("Enter");
    await counted(3, 4);
    const place = places(changed)[2];
    await selected(...place, `${format}: search after an edit`);

    await page.keyboard.press("Escape");
    await input.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.matches(".pmv2-content"));
    assert.equal(await highlight.count(), 0, `${format}: closing removes the highlight`);
    await selected(...place, `${format}: closing keeps the match selected`);
    await page.keyboard.type("goal");
    await sourceIs(changed.slice(0, place[0]) + "goal" + changed.slice(place[1]));

    if (format !== "typst") {
      const math = "Sum $y^2$ ends.";
      await mount(format, math);
      await page.locator(".pmv2-content .katex-html").waitFor();
      await page.keyboard.press("Control+f");
      await input.fill("y^2");
      await page.waitForFunction(() => /no matches/i.test(document.querySelector("[data-pm-search-status]")?.textContent || ""));
      await input.fill("y2");
      await counted(1, 1);
      await selected(math.indexOf("$"), math.lastIndexOf("$") + 1, `${format}: rendered math is selected as a whole`);
      await page.keyboard.press("Escape");
    }

    // Source lines of one paragraph look like one paragraph, and a match may cross them.
    const wrapped = `First line\nsecond ${open}line${close}.\n\nLast.`;
    await mount(format, wrapped);
    const spacing = async label => {
      const gaps = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll(".pmv2-content p")].map(node => node.getBoundingClientRect());
        return boxes.slice(1).map((box, index) => box.top - boxes[index].bottom);
      });
      assert.equal(gaps.length, 2);
      assert.ok(Math.abs(gaps[0]) < 1, `${format} ${label}: no extra gap between soft lines`);
      assert.ok(gaps[1] > 1, `${format} ${label}: blank line keeps a normal paragraph gap`);
    };
    await spacing("initial");
    await page.keyboard.press("Control+f");
    await input.fill("line second li");
    await counted(1, 1);
    await selected(wrapped.indexOf("line"), wrapped.lastIndexOf("line") + 2, `${format}: match across a soft line break`);
    assert.equal(await highlight.allTextContents().then(parts => parts.join("|")), "line|second |li");
    await page.keyboard.press("Escape");
    await sourceIs(wrapped);
    await page.locator(".pmv2-content p").first().click();
    await page.keyboard.press("Home");
    await page.keyboard.type("X");
    await sourceIs("X" + wrapped);
    await page.keyboard.press("Control+z");
    await sourceIs(wrapped);
    await page.locator(".pmv2-content p").nth(1).click();
    await page.keyboard.press("Home");
    await page.keyboard.type("X");
    await sourceIs(wrapped.replace("\nsecond", "\nXsecond"));
    await page.keyboard.press("Control+z");
    await sourceIs(wrapped);
    await page.locator(".pmv2-content p").first().click();
    await page.keyboard.press("Control+Home");
    await page.waitForFunction(() => {
      const selection = window.getSelection();
      return selection.isCollapsed && selection.anchorOffset === 0 && document.querySelector(".pmv2-content p").contains(selection.anchorNode);
    });
    await page.keyboard.type("X");
    await sourceIs("X" + wrapped);
    await page.keyboard.press("Control+z");
    await sourceIs(wrapped);
    await spacing("after undo");

    const long = Array.from({ length: 80 }, (_, index) => `Filler ${index}.`).join("\n\n") + "\n\nThe needle is here.\n\nLast.";
    await mount(format, long, "vim");
    await page.keyboard.press("/");
    await input.waitFor({ state: "visible" });
    await input.fill("needle");
    await counted(1, 1);
    const box = await highlight.evaluate(node => {
      const { top, bottom } = node.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    });
    assert.equal(box, true, `${format}: the match is scrolled into view`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.matches(".pmv2-content"));
    await selected(long.indexOf("needle"), long.indexOf("needle") + 6, `${format}: Vim keeps the match`);
    await page.keyboard.press("0");
    assert.equal(await page.evaluate(() => document.querySelector(".pm-paper").pmV2.view.state.selection.empty), true, `${format}: Vim is still in normal mode`);
    await sourceIs(long);
  }

  for (const [format, [open, close]] of Object.entries({
    ...Object.fromEntries(Object.entries(spellings).map(([name, spec]) => [name, spec.bold])),
    org: ["*", "*"],
  })) {
    const source = `Lead text.\n\nA ${open}marked${close} word and old text.`;
    const word = source.indexOf("marked"), old = source.indexOf("old");
    await page.evaluate(({ format, source }) => {
      window.v2AnnotationEvents = [];
      return window.mountCustomPaper(format, source, "default", {
        annotating: true, tracking: true, me: { who: "writer", author: "Writer" },
        oncomment: id => window.v2AnnotationEvents.push(id),
      });
    }, { format, source });
    await page.locator(".pmv2-content").waitFor({ state: "visible" });
    const select = (from, to) => page.evaluate(({ from, to }) =>
      window.editorComponent().selectIn(window.activeFile(), from, to), { from, to });
    await select(old, old + 3);
    await page.keyboard.insertText("new");
    const edited = source.replace("old", "new");
    await sourceIs(edited);
    const changes = () => page.evaluate(() => window.changes().map(({ inserted, deleted }) => ({ inserted, deleted })));
    assert.deepEqual(await changes(), [{ inserted: "new", deleted: "old" }], format);

    await page.evaluate(({ from, to }) => window.editorComponent().setCommentMarks([{
      id: "search-comment", file: window.activeFile(), from, to, highlight: false, color: null, selected: false,
    }]), { from: word, to: word + 6 });
    const comment = page.locator('.pmv2-content [data-review-comment="search-comment"]');
    const added = page.locator(".pmv2-content .pm-review-added");
    const removed = page.locator(".pmv2-content .pm-review-removed");
    const overlays = async () => {
      await counted(1, 1);
      assert.equal(await comment.textContent(), "marked", format);
      assert.equal(await highlight.textContent(), "marked", format);
      assert.equal(await highlight.evaluate(node => Boolean(
        node.closest('[data-review-comment="search-comment"]') || node.querySelector('[data-review-comment="search-comment"]'),
      )), true, `${format}: the search and comment decorations overlap`);
      assert.equal(await added.textContent(), "new", format);
      assert.equal(await removed.textContent(), "old", format);
    };
    await page.keyboard.press("Control+f");
    await input.fill("marked");
    await overlays();
    await selected(word, word + 6, `${format}: search selects the native word range`);

    await page.evaluate(() => window.remoteInsert("Remote ", 0));
    const moved = "Remote " + edited;
    await sourceIs(moved);
    await input.press("Enter");
    await overlays();
    await selected(word + 7, word + 13, `${format}: search range moves with the comment`);
    await comment.click();
    assert.deepEqual(await page.evaluate(() => window.v2AnnotationEvents.splice(0)), ["search-comment"], format);
    await sourceIs(moved);
    assert.deepEqual(await changes(), [{ inserted: "new", deleted: "old" }], format);
    await page.evaluate(() => { delete window.v2AnnotationEvents; });
  }
}
