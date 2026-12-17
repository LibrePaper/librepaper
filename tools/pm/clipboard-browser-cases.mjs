import assert from "node:assert/strict";

export async function readCopyEventText(page) {
  await page.evaluate(() => {
    window.__pmCopyEventText = null;
    document.addEventListener("copy", event => {
      window.__pmCopyEventText = event.clipboardData?.getData("text/plain") ?? null;
    }, {once: true});
  });
  await page.keyboard.press("Control+c");
  const copied = await page.evaluate(() => window.__pmCopyEventText);
  assert.equal(typeof copied, "string", "a real copy event exposes plain text without clipboard-read permission");
  return copied;
}

export async function checkClipboard(page, {nativeRead = true} = {}) {
  const cases = {
    latex: String.raw`Before \% literal \verb|x_y| $a+b$ \cite{smith2020} \mystery{raw} % hidden note
after`,
    typst: "Before \\_literal\\_ `x_y` $a+b$ @smith2020 #mystery(value: 1) // hidden note\nafter",
    markdown: "Before \\_literal\\_ `x_y` $a+b$ [@smith2020] <!-- hidden note --> after",
    quarto: "Before \\_literal\\_ `x_y` $a+b$ [@smith2020] {{< badge >}} <!-- hidden note --> after",
  };
  for (const [format, source] of Object.entries(cases)) {
    await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format, source });
    await page.locator(".pm-paper .ProseMirror").waitFor();
    const copied = await page.evaluate(() => {
      const view = document.querySelector(".pm-paper").pmEditor;
      const { doc } = view.state;
      view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(doc, 1, doc.content.size - 1)));
      const data = new DataTransfer();
      const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data });
      if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
      view.dom.dispatchEvent(event);
      return { plain: data.getData("text/plain"), html: data.getData("text/html") };
    });
    assert.match(copied.plain, /x_y/, `${format} plain copy includes inline-code payload`);
    assert.match(copied.plain, /a\+b/, `${format} plain copy includes math content`);
    assert.match(copied.plain, /smith2020/, `${format} plain copy includes citations`);
    assert.match(copied.plain, /literal/, `${format} plain copy includes escaped literal text`);
    assert.doesNotMatch(copied.plain, /hidden note/, `${format} plain copy omits native comments`);
    assert.doesNotMatch(copied.html, /hidden note/, `${format} rich copy omits native comments`);
    if (format === "quarto") assert.match(copied.plain, /\{\{< badge >\}\}/, "Quarto plain copy includes protected shortcode source");
    if (format === "latex") assert.match(copied.plain, /\\mystery\{raw\}/, "LaTeX plain copy includes protected raw source");
  }

  await page.evaluate(() => window.mountCustomPaper("markdown", "Paste TARGET here."));
  await page.locator(".pm-paper .ProseMirror").waitFor();
  await page.evaluate(() => {
    const view = document.querySelector(".pm-paper").pmEditor;
    const { doc } = view.state;
    let range = null;
    doc.descendants((node, pos) => {
      if (!range && node.isText && node.text.includes("TARGET")) range = [pos + node.text.indexOf("TARGET"), pos + node.text.indexOf("TARGET") + 6];
    });
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(doc, range[0], range[1])));
    const data = new DataTransfer();
    data.setData("text/plain", "x_y");
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    if (event.clipboardData !== data) Object.defineProperty(event, "clipboardData", { value: data });
    view.dom.dispatchEvent(event);
  });
  await page.waitForFunction(() => window.currentText() === "Paste x\\_y here.");
  assert.equal(await page.evaluate(() => window.currentText()), "Paste x\\_y here.", "plain paste escapes Markdown syntax in native source");

  if (page.context().browser()?.browserType().name() === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => window.mountCustomPaper("markdown", "Copy Alpha here."));
  await page.locator(".pm-paper .ProseMirror").waitFor();
  await page.evaluate(() => {
    const view = document.querySelector(".pm-paper").pmEditor;
    const { doc } = view.state;
    let range = null;
    doc.descendants((node, pos) => {
      if (!range && node.isText && node.text.includes("Alpha")) range = [pos + node.text.indexOf("Alpha"), pos + node.text.indexOf("Alpha") + 5];
    });
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(doc, range[1], range[0])));
    view.focus();
  });
  if (nativeRead) {
    const nativeCopy = page.locator("[data-pm-copy-native-source]");
    await nativeCopy.waitFor();
    assert.equal(await nativeCopy.isEnabled(), true, "native copy is enabled only for a mapped nonempty selection");
    await nativeCopy.click();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "Alpha", "native copy preserves reverse selection bounds and source spelling");
  } else {
    assert.equal(await readCopyEventText(page), "Alpha", "WebKit copy event preserves reverse selection bounds and source spelling");
  }
}
