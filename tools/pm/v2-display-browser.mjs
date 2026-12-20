import assert from "node:assert/strict";

async function checkSoloPageLayout(page) {
  const { solo, withPreview, withComments } = await page.locator(".pm-app-page").evaluate(article => {
    const main = article.closest("main");
    const originalClass = main.className;
    const measure = () => {
      const bounds = article.getBoundingClientRect();
      const scroller = article.closest(".pm-app-scroll");
      const scrollBounds = scroller.getBoundingClientRect();
      const pageStyle = getComputedStyle(article);
      const content = article.querySelector(".pmv2-content");
      return {
        fillsWidth: Math.abs(bounds.left - (scrollBounds.left + scroller.clientLeft)) <= 1 &&
          Math.abs(bounds.width - scroller.clientWidth) <= 1,
        flat: pageStyle.boxShadow === "none" &&
          parseFloat(pageStyle.marginTop) === 0 && parseFloat(pageStyle.marginBottom) === 0,
        contentFills: Math.abs(content.getBoundingClientRect().width -
          (bounds.width - parseFloat(pageStyle.paddingLeft) - parseFloat(pageStyle.paddingRight))) <= 1,
        fontSize: parseFloat(getComputedStyle(article.querySelector(".pmv2-content p")).fontSize),
      };
    };
    try {
      main.classList.add("reader", "editing", "no-preview", "no-comments");
      const solo = measure();
      main.classList.remove("no-preview");
      const withPreview = measure();
      main.classList.add("no-preview");
      main.classList.remove("no-comments");
      return { solo, withPreview, withComments: measure() };
    } finally {
      main.className = originalClass;
    }
  });
  assert.deepEqual(withPreview, withComments);
  for (const [name, layout] of Object.entries({ solo, withPreview, withComments })) {
    assert.ok(layout.fillsWidth, `${name}: the editor fills its scroll container`);
    assert.ok(layout.flat, `${name}: the editor has no shadow or vertical margins`);
    assert.ok(layout.contentFills, `${name}: editor content fills the width between its insets`);
  }
  assert.ok(solo.fontSize < withPreview.fontSize, "the solo editor has smaller body type");
}

async function checkTypstTemplate(page) {
  const source = [
    "#let article(title: none, body) = {",
    "  align(center, title)",
    "  context [Heading count: #query(heading).len()]",
    "  body",
    "}",
    "#show: article.with(title: [A Typst Paper])",
    "",
    "First paragraph.",
    "",
    "= A section",
    "",
    "#align(center)[Centred words.]",
    "",
    "Inline $p+q$ stays with prose.",
    "",
    "$ x + y $",
    "",
    "$",
    "a &= b " + "\\",
    "c &= d",
    "$",
    "",
    "= Another section",
  ].join("\n");
  await page.evaluate(source => window.mountCustomPaper("typst", source), source);
  const paper = page.locator(".pmv2-content");
  await paper.waitFor({ state: "visible" });

  const output = () => page.evaluate(async () => {
    const html = await window.renderTypstDocument();
    const { body } = new DOMParser().parseFromString(html, "text/html");
    return {
      text: body.textContent,
      centered: [...body.querySelectorAll("div[style]")]
        .some(element => element.style.textAlign === "center" && element.textContent.trim() === "Centred words."),
    };
  });
  const checkOutput = async paragraph => {
    assert.deepEqual(await paper.locator(".pmv2-document-title").allTextContents(), ["A Typst Paper"]);
    assert.deepEqual(await paper.locator("p").filter({ hasText: "Centred words." }).allTextContents(), ["Centred words."]);
    const { text, centered } = await output();
    assert.match(text, /Heading count:\s*2(?!\d)/);
    assert.equal(text.match(/A Typst Paper/g)?.length, 1, "the template writes one title");
    assert.ok(centered, "Typst renders the aligned paragraph centered");
    assert.ok(text.includes(paragraph), "Typst compiles the current editor text");
  };
  await checkOutput("First paragraph.");

  const displayMath = paper.locator(".pmv2-rendered-display");
  await page.waitForFunction(() => document.querySelectorAll(".pmv2-content .pmv2-rendered-math math").length === 3);
  assert.equal(await displayMath.count(), 2);
  assert.equal(await displayMath.last().locator("mtable mtr").count(), 2, "aligned display math has two rows");
  assert.equal(await paper.locator("p").filter({ hasText: "stays with prose." }).locator("math").count(), 1);

  const start = source.indexOf("First paragraph.");
  await page.evaluate(start => window.editorComponent().selectIn(window.activeFile(), start, start), start);
  await page.keyboard.type("Edited ");
  await page.waitForFunction(expected => window.currentText() === expected, source.replace("First paragraph.", "Edited First paragraph."));
  await checkOutput("Edited First paragraph.");
}

async function checkNativeBlockScopes(page) {
  const result = await page.evaluate(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const table = String.raw`\begin{table}\caption{Same}\end{table}`;
    const latexSource = table + "\n\n" + table;
    const typstSource = "#let greet() = [One]\n\n#greet()\n\n#let greet() = [Two]\n\n#greet()";
    const latexCalls = [], typstCalls = [];
    const make = (source, format, options) => window.createNativeVisualEditor(host, {
      source, format,
      onChange: () => true,
      renderLatexBlock(documentSource, text, { blockFrom }) {
        latexCalls.push({ documentSource, text, blockFrom });
        return null;
      },
      renderTypstBlock(text, { prefix }) {
        typstCalls.push({ text, prefix });
        return null;
      },
      ...options,
    });
    let editor;
    try {
      editor = make(latexSource, "latex");
      await Promise.resolve();
      editor.destroy();
      editor = make(typstSource, "typst");
      await Promise.resolve();
      return { latexCalls, typstCalls };
    } finally {
      editor?.destroy();
      host.remove();
    }
  });
  assert.deepEqual(result.latexCalls.map(({ blockFrom }) => blockFrom), [0, String.raw`\begin{table}\caption{Same}\end{table}`.length + 2]);
  assert.deepEqual(result.typstCalls.map(({ prefix }) => prefix), [
    "#let greet() = [One]\n",
    "#let greet() = [One]\n#let greet() = [Two]\n",
  ]);
}

/** Real app toolbar, V2 source overlay and host undo for inserted equations. */
export async function checkV2Display(page) {
  const originalUrl = await page.evaluate(() => location.href);
  const sourceIs = async expected => {
    assert.equal(await page.evaluate(() => window.currentText()), expected);
    assert.equal(await page.locator(".pmv2-content").count(), 1);
  };
  try {
    for (const format of ["latex", "typst", "markdown", "quarto"]) {
      const source = "Before selected after.\n\nFollowing.";
      await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
      await page.locator(".pmv2-content").waitFor({ state: "visible" });
      if (format === "latex") await checkSoloPageLayout(page);
      const from = source.indexOf("selected");
      await page.evaluate(from => window.editorComponent().selectIn(window.activeFile(), from, from + 8), from);
      const button = page.getByRole("button", { name: "Display equation", exact: true });
      assert.equal(await button.isEnabled(), true);
      await button.click();
      const overlay = page.locator(".pmv2-source-overlay"), input = overlay.locator("textarea");
      await overlay.waitFor({ state: "visible" });
      const raw = format === "latex" ? "\\begin{equation}\nx\n\\end{equation}" : format === "typst" ? "$\nx\n$" : "$$\nx\n$$";
      assert.equal(await input.inputValue(), raw);
      assert.equal(await input.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), "x");
      const inserted = source.replace("selected", () => `\n\n${raw}\n\n`);
      await sourceIs(inserted);
      await page.keyboard.type("y^2");
      await overlay.locator('[data-pmv2-object="apply"]').click();
      const revised = inserted.replace(raw, () => raw.replace("\nx\n", "\ny^2\n"));
      await sourceIs(revised);
      await page.keyboard.press("Control+z");
      await sourceIs(inserted);
      await page.keyboard.press("Control+z");
      await sourceIs(source);
      await page.keyboard.press("Control+Shift+z");
      await sourceIs(inserted);
      await page.keyboard.press("Control+Shift+z");
      await sourceIs(revised);
      const following = revised.indexOf("Following") + 9;
      await page.evaluate(at => window.editorComponent().selectIn(window.activeFile(), at, at), following);
      await page.keyboard.type("X");
      await sourceIs(revised.replace("Following", "FollowingX"));
    }
    await checkNativeBlockScopes(page);
    await checkTypstTemplate(page);
  } finally { await page.evaluate(url => history.replaceState(null, "", url), originalUrl); }
}
