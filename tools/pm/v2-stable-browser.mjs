import assert from "node:assert/strict";

const math = "$x^2$";
const markdown = { display: "$$y^2$$", object: "@smith2020", figure: "![A caption](images/chart.svg){width=50%}" };
const spellings = {
  latex: { display: "$$y^2$$", object: "\\cite{smith2020}" },
  typst: { display: "$ y^2 $", object: "@smith2020", figure: '#figure(image("images/chart.svg"), caption: [A caption])' },
  markdown, quarto: markdown,
};
/** Replace the nth occurrence; a function keeps "$" literal. */
const replaceNth = (source, text, next, nth = 0) => {
  let seen = 0;
  return source.replaceAll(text, () => seen++ === nth ? next : text);
};

/** An edit elsewhere keeps later objects, yet each still owns its current native range. */
export async function checkV2Stable(page) {
  await page.waitForFunction(() => Boolean(window.pmV2Demo));
  const dialog = page.locator(".pmv2-source-overlay"), input = dialog.locator("textarea");
  const formula = index => page.locator(".pmv2-rendered-math").nth(index);
  const formulas = count => page.waitForFunction(value => document.querySelectorAll(".pmv2-rendered-math").length === value, count);
  const sourceIs = async (expected, label) => {
    await page.waitForFunction(value => window.pmV2Demo.source === value && window.pmV2Demo.editor.getSource() === value, expected)
      .catch(() => { /* The assertion below shows the difference. */ });
    assert.deepEqual(await page.evaluate(() => [window.pmV2Demo.source, window.pmV2Demo.editor.getSource()]), [expected, expected], label);
  };
  const open = async (target, expected, label) => {
    await target.click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), expected, label);
  };
  const finish = async (action, text = null) => {
    if (text != null) await input.fill(text);
    await dialog.locator(`[data-pmv2-object="${action}"]`).click();
    await dialog.waitFor({ state: "hidden" });
  };
  // Every block after the first, and every protected object or figure in them.
  const capture = () => page.evaluate(() => {
    const { view } = window.pmV2Demo.editor;
    const read = () => {
      const blocks = [], objects = [];
      view.state.doc.forEach((node, pos, index) => { if (index) blocks.push({ node, dom: view.nodeDOM(pos) }); });
      view.state.doc.descendants((node, pos) => {
        if (["opaque", "inline_opaque", "figure"].includes(node.type.name)) objects.push({ node, dom: view.nodeDOM(pos) });
      });
      return { blocks, objects };
    };
    const before = read(), records = [];
    const observer = new MutationObserver(found => records.push(...found));
    for (const { dom } of before.blocks) observer.observe(dom, { subtree: true, childList: true, attributes: true, characterData: true });
    window.v2Stable = () => {
      records.push(...observer.takeRecords());
      observer.disconnect();
      const after = read();
      const compare = name => before[name].map(({ node, dom }, index) => ({ type: node.type.name,
        equal: Boolean(after[name][index]) && node.eq(after[name][index].node), sameDom: dom === after[name][index]?.dom && dom.isConnected }));
      return { blocks: compare("blocks"), objects: compare("objects"), mutations: records.length };
    };
  });
  const compared = () => page.evaluate(() => { const result = window.v2Stable(); delete window.v2Stable; return result; });
  const retained = list => list.every(({ equal, sameDom }) => equal && sameDom);
  const copied = (from, to) => page.evaluate(([from, to]) => {
    const { editor } = window.pmV2Demo, clipboardData = new DataTransfer();
    editor.selectSource(from, to);
    editor.view.dom.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData("text/plain");
  }, [from, to]);

  for (const [format, { display, object, figure }] of Object.entries(spellings)) {
    const original = ["Before here.", `See ${math} now.`, display, `Read ${object} too.`, ...(figure ? [figure] : []), `See ${math} again.`].join("\n\n");
    await page.evaluate(({ format, source }) => window.pmV2Demo.mount(format, source), { format, source: original });
    await formulas(3);
    await capture();
    await page.evaluate(() => window.pmV2Demo.editor.selectSource(6));
    await page.keyboard.type("abc");
    let source = original.replace("Before", "Beforeabc");
    await sourceIs(source, `${format}: earlier typing`);
    let result = await compared();
    assert.deepEqual(result.objects.map(item => item.type),
      ["inline_opaque", "opaque", "inline_opaque", ...(figure ? ["figure"] : []), "inline_opaque"], `${format}: projected objects`);
    assert.equal(retained(result.blocks) && retained(result.objects), true,
      `${format}: later nodes stay equal and keep their DOM: ${JSON.stringify(result)}`);
    assert.equal(result.mutations, 0, `${format}: earlier typing does not touch later DOM`);

    // These views were never updated, so only a current lookup finds their source.
    for (const [from, to] of [[source.lastIndexOf("See"), source.length], [source.indexOf("Read"), source.indexOf(" too.")],
      [source.indexOf("now."), source.lastIndexOf(" again.")]])
      assert.equal(await copied(from, to), source.slice(from, to), `${format}: copy the current native slice`);
    const protectedObject = page.locator(".pmv2-opaque").filter({ hasText: object });
    for (const [target, text] of [[formula(0), math], [formula(1), display], [protectedObject, object]]) {
      await open(target, text, `${format}: a later object opens its own source`);
      await finish("cancel");
    }
    if (figure) {
      await open(page.locator(".pmv2-figure-source"), figure, `${format}: the figure opens its own source`);
      await finish("apply", figure.replace("caption]", "title]"));
      source = source.replace("A caption]", "A title]");
      await sourceIs(source, `${format}: edit the figure source`);
      assert.equal(await page.locator(".pmv2-figure figcaption").innerText(), "A title");
    }

    // Its own source redraws one object and leaves the others alone.
    await capture();
    await open(formula(2), math, `${format}: the second of two identical formulas`);
    await finish("apply", "$x^4$");
    source = replaceNth(source, math, "$x^4$", 1);
    await sourceIs(source, `${format}: edit the second of two identical formulas`);
    await page.waitForFunction(() => document.querySelectorAll(".pmv2-rendered-math")[2]?.getAttribute("aria-description") === "x^4");
    result = await compared();
    assert.equal(retained(result.objects.slice(0, -1)), true, `${format}: the other objects stay equal`);
    assert.equal(result.objects.at(-1).equal, false, `${format}: the changed object differs`);

    // A new identical object shifts every later ordinal.
    await page.locator("#v2-source").fill(original);
    await sourceIs(original, `${format}: restore`);
    const added = `New ${math} first.\n\n`;
    source = added + original;
    await page.locator("#v2-source").fill(source);
    await sourceIs(source, `${format}: insert an identical object first`);
    await formulas(4);
    for (const [index, nth, next] of [[3, 2, "$x^10$"], [0, 0, "$x^11$"], [1, 0, "$x^12$"]]) {
      await open(formula(index), math, `${format}: identical formula ${index}`);
      await finish("apply", next);
      source = replaceNth(source, math, next, nth);
      await sourceIs(source, `${format}: edit identical formula ${index}`);
    }
    // Removing it shifts them back.
    source = source.slice(source.indexOf("Before"));
    await page.locator("#v2-source").fill(source);
    await sourceIs(source, `${format}: remove the first object`);
    await formulas(3);
    await open(formula(2), "$x^10$", `${format}: the last formula after a removal`);
    await finish("apply", "$x^13$");
    source = replaceNth(source, "$x^10$", "$x^13$");
    await sourceIs(source, `${format}: edit the last formula after a removal`);
  }
}
