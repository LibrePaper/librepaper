// Run with Node against a server built with the experimental reader embedded.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { ephemeralMirror } from "../../tests/helpers/ephemeral-mirror.mjs";
import { deploymentBinary, startDeployment, until } from "../../tests/helpers/deployment.mjs";

const root = resolve(import.meta.dirname, "../../..");
const entry = "survey-notes.tex";
const chapter = "Observations from Montréal.\n";

// Same 1x1 PNG as the LaTeXML HTML browser fixture.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJXcAAAAASUVORK5CYII=", "base64");
const inputs = {
  markdown: "# Trial\n\nHello world.\n",
  typst: "= Trial\n\nHello world.\n",
  html: "<!doctype html><html><body><h1>Trial</h1><p>Hello world.</p></body></html>\n",
  quarto: "---\ntitle: Trial\nformat: html\n---\n\nHello world.\n",
  latex: String.raw`\documentclass{article}
\newcommand{\regionname}{Canada}
\begin{document}
\regionname{} and \regionname{}.

\section{Survey methods}

Café à Québec, hello world.

\begin{tabular}{lr}
Region & Count \\
Western coast & 73
\end{tabular}
\end{document}
`,
};
const cases = [
  ...Object.keys(inputs).map(format => ({ name: format, format })),
  ...Object.keys(inputs).map(format => ({ name: format + "-enter", format })),
  ...Object.keys(inputs).map(format => ({ name: format + "-keys", format })),
  ...Object.keys(inputs).map(format => ({ name: format + "-split", format })),
  { name: "typst-lorem", format: "typst", typed: " #lorem(10) ", lorem: true },
  ...Object.keys(inputs).map(format => ({ name: format + "-format", format })),
  ...Object.keys(inputs).map(format => ({ name: format + "-toolbar", format })),
  { name: "html-escape", format: "html", typed: "<&", native: "&lt;&amp;" },
  { name: "latex-unicode", format: "latex", word: "Québec", typed: "é" },
  { name: "latex-escape", format: "latex", typed: "%", native: "\\%" },
  { name: "latex-figure", format: "latex", figure: true },
  { name: "latex-chapter", format: "latex", word: "Observations", included: true },
  { name: "latex-heading", format: "latex", word: "methods" },
  { name: "latex-table", format: "latex", word: "coast" },
  { name: "latex-overlay", format: "latex" },
  { name: "latex-math", format: "latex", equation: "\\[\nx^2 + 7\n\\]" },
  { name: "typst-math", format: "typst", equation: "$ x^2 + 7 $" },
  { name: "markdown-math", format: "markdown", equation: "$$\nx^2 + 7\n$$" },
  { name: "latex-inline", format: "latex", equation: "$x^2 + 7$", inline: true },
  { name: "typst-inline", format: "typst", equation: "$x^2 + 7$", inline: true },
  { name: "markdown-shortcuts", format: "markdown" },
  { name: "markdown-inline", format: "markdown", equation: "$x^2 + 7$", inline: true },
  ...["markdown", "typst", "quarto"].map(format => ({ name: format + "-tight", format })),
  { name: "typst-before-call", format: "typst" },
  { name: "typst-after-call", format: "typst" },
  { name: "typst-empty-call", format: "typst" },
  { name: "typst-delete", format: "typst" },
  { name: "typst-fresh-call", format: "typst" },
];
const selected = cases.filter(test =>
  (!process.env.FORMATS || process.env.FORMATS.split(",").includes(test.format)) &&
  (!process.env.CASES || process.env.CASES.split(",").includes(test.name)));
assert.ok(selected.length, "No matching browser cases");
let mirror, deployment, browser;

async function checkModePosition(page, mode) {
  const selector = page.locator(".editorpane .editor-mode-picker:visible");
  await selector.locator(`button[data-mode="${mode}"][aria-pressed="true"]`).waitFor();
  const inset = await selector.evaluate(el =>
    el.closest(".editorpane").getBoundingClientRect().right - el.getBoundingClientRect().right);
  assert.ok(inset >= -1 && inset <= 20, mode + " picker inset " + inset);
}

async function publish(format, source, included, figure) {
  if (format !== "latex") return deployment.publish({ title: "Compiler " + format, source_format: format, source });
  const body = new FormData();
  body.append("title", "Compiler LaTeX");
  body.append("file", new Blob([source]), entry);
  if (figure) body.append("file", new Blob([png], { type: "image/png" }), "pixel.png");
  if (included) body.append("file", new Blob([chapter]), "chapter.tex");
  const result = await fetch(deployment.base + "/api/documents", { method: "POST", body,
    headers: { cookie: deployment.cookie, "x-librepaper-client": "1" } });
  assert.equal(result.status, 201);
  return result.json();
}

async function exercise(page, { name, format, word = "world", typed = "x", native = typed, lorem = false, included = false, figure = false, equation = null, inline = false }) {
  const insert = text => word.slice(0, 2) + text + word.slice(2);
  const expected = insert(native);
  const marker = name === "latex-overlay" ? "Ontario" : lorem ? "wo " : insert(typed);
  const rendered = lorem ? /wo\s+(?:\S+\s+){10}rld/ : null;
  let source = inputs[format];
  const tight = name.endsWith("-tight");
  if (tight) {
    await page.setViewportSize({ width: 2200, height: 950 });
    source += "\nAlpha\n\nOmega\n";
  }
  const formatting = name.endsWith("-format");
  if (formatting) {
    await page.setViewportSize({ width: 2200, height: 950 });
    const samples = ["Heading sample", "Bullet sample", "Number sample", "Try heavy slant upper lower."];
    source = format === "html" ? source.replace("</body>", samples.map(t => "<p>" + t + "</p>").join("") + "</body>")
      : source.replace("world.", "world.\n\n" + samples.join("\n\n"));
  }
  const keys = name.endsWith("-keys");
  if (keys) {
    const list = format === "latex" ? "\\begin{itemize}\n\\item Alpha\n\\item Omega\n\\end{itemize}" : "- Alpha\n- Omega";
    source = format === "html" ? source.replace("</body>", "<ul><li>Alpha</li><li>Omega</li></ul></body>")
      : source.replace("world.", "world.\n\n" + list);
  }
  const enter = name.endsWith("-enter");
  if (enter || name.endsWith("-split")) source = format === "html"
    ? source.replace("</body>", "<p>Following text.</p></body>")
    : source.replace("world.", "world.\n\nFollowing text.");
  if (equation) {
    const list = format === "latex"
      ? "\\begin{itemize}\n\\item First sample\n\\item Second sample\n\\end{itemize}"
      : "- First sample\n- Second sample";
    const next = inline && format !== "latex" ? " $y^2 + 5$" : "";
    const paragraph = inline ? "Compare " + equation + next + " across samples." : equation + "\n\nNow compare samples.";
    source = source.replace("world.", () => "world.\n\n" + paragraph + "\n\n" + list);
  }
  if (included) source = source.replace("\\end{document}", "\\input{chapter}\n\\end{document}");
  if (figure) source = source.replace("\\begin{document}", String.raw`\usepackage{graphicx}
\begin{document}
\begin{figure}
\includegraphics[width=0.12\linewidth]{pixel.png}
\end{figure}
`);
  if (name === "markdown-shortcuts") source += "\n| Left | Right |\n| --- | --- |\n| Alpha | Beta |\n\nClosing\n";
  const afterCall = name.endsWith("-call");
  const freshCall = name === "typst-fresh-call";
  const words = name === "typst-empty-call" ? 0 : 10;
  const call = "#lorem(" + words + ")";
  if (name === "typst-delete") source = source.replace("Hello world.", "Hello " + call + " world.");
  if (afterCall) source = source.trimEnd() + (freshCall ? "" : "\n\n" + call);
  const active = included ? "chapter.tex" : entry;
  const { slug } = await publish(format, source, included, figure);
  // Observe actual replies so the stock renderer fallback cannot pass the test.
  await page.addInitScript(({ marker, lorem, active }) => {
    window.compiledEdits = [];
    window.unmappedLatex = 0;
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener("message", ({ data }) => {
          const html = data?.html ?? data?.page?.html ?? data?.result?.html ?? data?.result;
          if (typeof html === "string") {
            const text = new DOMParser().parseFromString(html, "text/html").body.textContent;
            if (lorem ? !/wo\s+(?:\S+\s+){10}rld/.test(text) : !text.includes(marker)) return;
            if (data.cmd === "compile" && !data.provenance) window.unmappedLatex++;
            if (data.cmd === "compile" && typeof data.provenance === "string") {
              const rows = JSON.parse(data.provenance);
              // An escaped glyph may have a separate transformed run.
              if (rows.some(row => row.text.includes(marker.split("%")[0]) && row.runs.some(run =>
                ["Literal", "MacroArgument"].includes(run.origin) && run.source?.file.split("/").at(-1) === active))) {
                window.compiledEdits.push("latex");
              }
            }
            if (data.page?.map) window.compiledEdits.push("mapped");
            if (/q2/i.test(new URL(url, location.href).pathname)) window.compiledEdits.push("q2");
          }
        });
      }
    };
  }, { marker: afterCall ? "Aftercall" : marker, lorem, active });
  await page.goto(deployment.browserBase + "/docs/" + slug);
  const split = page.locator('.layout-picker button[data-layout="split"]');
  await split.waitFor();
  if (await split.getAttribute("aria-pressed") !== "true") await split.click();
  const picker = mode => page.locator('.editor-mode-picker button[data-mode="' + mode + '"]');
  await picker("visual").waitFor({ timeout: 60000 });
  if (format === "typst" || format === "latex") {
    const menu = page.locator('[data-menubar="view"]');
    const html = page.locator('[data-part="item"][data-value="format-html"]');
    await menu.click();
    // Reader initialization can dismiss the menu as the file gains focus.
    if (!await html.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
      await page.keyboard.press("Escape");
      await menu.click();
    }
    await html.click();
    await page.keyboard.press("Escape");
  }
  if (name.endsWith("-toolbar")) {
    if (await picker("source").getAttribute("aria-pressed") !== "true") await picker("source").click();
    await page.locator(".cm-content:visible").first().waitFor();
    await checkModePosition(page, "source");
    assert.equal(await page.locator(".source-toolbar button:visible:not(.editor-mode-picker button)").count(), 0);
    assert.equal(await page.locator(".editorpane .band-items button[aria-label=Bold]:visible").count(), 0);
  }
  if (included) {
    if (!await page.locator(".filelist.explorer").isVisible())
      await page.locator('.sidebar-activity button[aria-controls="sidebar-panel-files"]').click();
    await page.locator('.filelist [role="treeitem"]').filter({ hasText: active }).click();
  }
  if (await picker("visual").getAttribute("aria-pressed") !== "true") await picker("visual").click();
  // Quarto deliberately exercises the existing Visual path.
  const paper = page.locator(format === "quarto" ? ".pm-paper .ProseMirror:visible" :
    ".compiler-visual[contenteditable=true]:visible");
  await paper.waitFor({ timeout: 60000 });
  if (name === "typst-delete") {
    const paragraph = paper.locator("p").filter({ hasText: "Hello" });
    await paragraph.locator("[data-locked][data-jump]").first().click();
    const dialog = page.locator("dialog.pmv2-source-overlay[open]");
    assert.equal(await dialog.locator("textarea").inputValue(), call);
    await dialog.locator("[data-pmv2-object=delete]").click();
    await dialog.waitFor({ state: "hidden" });
    await until(name + " saved only the call deletion", async () =>
      Object.values((await deployment.snapshot(slug)).texts).includes(source.replace(call, "")));
    const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
    for (const pane of [paper, preview]) {
      await pane.locator("p").filter({ hasText: /^Hello\s+world\.$/ }).waitFor();
    }
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    console.log(name + " removed the entire invocation and preserved neighboring prose");
    return;
  }
  if (afterCall) {
    const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
    const exact = text => until(name + " exact source", async () => {
      const { texts } = await deployment.snapshot(slug);
      return Object.values(texts).length === 1 && Object.values(texts)[0] === text;
    });
    await paper.locator("p").filter({ hasText: "Hello world." }).first().click();
    await page.keyboard.press("Control+End");
    if (freshCall) {
      await page.keyboard.type(" " + call);
      source += " " + call;
      await exact(source);
    }
    // Let the compiler replace the user's literal spelling with its output.
    for (const pane of [paper, preview]) {
      await until(name + " generated text", async () => {
        const text = (await pane.locator("p").allTextContents()).join(" ").trim();
        return text.startsWith("Hello world.") && !text.includes("#lorem") &&
          text.split(/\s+/).length === words + 2;
      });
    }
    if (name === "typst-before-call") {
      const last = paper.locator("p").last();
      const generated = await last.textContent();
      await page.keyboard.press("Home");
      await page.keyboard.type("Before ");
      source = source.replace(call, "Before " + call);
      await exact(source);
      await preview.locator("p").filter({ hasText: /^Before / }).waitFor();
      await page.keyboard.type("more ");
      source = source.replace(call, "more " + call);
      await exact(source);
      for (const pane of [paper, preview]) {
        await until(name + " preserved generated text", async () =>
          await pane.locator("p").last().textContent() === "Before more " + generated);
      }
      await page.keyboard.press("Control+End");
    }
    await page.keyboard.type("Aftercall");
    await exact(source + "Aftercall");
    await until(name + " mapped worker reply", () => page.evaluate(() => window.compiledEdits.includes("mapped")));
    await preview.locator("p").filter({ hasText: "Aftercall" }).first().waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("New paragraph.");
    await exact(source + "Aftercall\n\nNew paragraph.");
    for (const pane of [paper, preview]) {
      await pane.locator("p").filter({ hasText: /^New paragraph\.$/ }).first().waitFor();
      const paragraphs = await pane.locator("p").allTextContents();
      assert.ok(paragraphs.at(-2).trimEnd().endsWith("Aftercall"));
    }
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    console.log(name + " kept typing after the generated call and into a new paragraph");
    return;
  }
  if (format !== "quarto") {
    const typography = element => {
      const style = getComputedStyle(element);
      return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight) };
    };
    const heading = await paper.locator("h1,h2,h3,h4,h5,h6")
      .filter({ hasText: format === "latex" ? "Survey methods" : "Trial" }).first().evaluate(typography);
    const prose = await paper.locator("p").filter({ hasText: "world" }).first().evaluate(typography);
    assert.ok(heading.size > prose.size, `${name} heading must be larger than prose`);
    assert.ok(heading.weight >= 600 && heading.weight > prose.weight, `${name} heading must be bold`);
  }
  if (format === "latex") {
    const locked = await paper.locator('[data-locked][contenteditable="false"]').allTextContents();
    assert.equal(locked.join("").match(/Canada/g)?.length, 2, "Both macro expansions must be locked");
    assert.equal(await paper.locator("[data-editable]").filter({ hasText: "Canada" }).count(), 0);
  }
  if (equation) {
    const item = paper.locator("ul li").filter({ hasText: "First sample" }).first();
    const bullet = await item.evaluate(el => {
      const style = getComputedStyle(el);
      return style.display === "list-item" && style.listStyleType !== "none" &&
        !["none", '""'].includes(getComputedStyle(el, "::marker").content);
    });
    assert.ok(bullet, name + " list item must show a marker");
    const atoms = paper.locator(inline ? '[data-rich="inline"]' : "[data-rich]");
    const math = atoms.first();
    const adjacent = inline && format !== "latex";
    if (adjacent) await atoms.nth(1).waitFor();
    if (!inline) assert.ok(await math.evaluate(el => el.clientHeight > 0 && el.scrollHeight <= el.clientHeight),
      name + " must fit the entire display equation vertically");
    const before = await math.evaluate(el => el.shadowRoot.innerHTML);
    await math.click();
    const dialog = page.locator("dialog.pmv2-source-overlay[open]");
    const input = dialog.locator("textarea");
    assert.equal(await input.inputValue(), equation);
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    const revised = equation.replace("7", "9");
    await input.fill(revised);
    await dialog.locator('[data-pmv2-object="apply"]').click();
    await dialog.waitFor({ state: "hidden" });
    const edited = source.replace(equation, () => revised);
    await until(name + " exact source", async () => {
      const { texts } = await deployment.snapshot(slug);
      return Object.values(texts).length === 1 && Object.values(texts)[0] === edited;
    });
    await until(name + " redrawn equation", () =>
      math.evaluate((el, old) => el.shadowRoot.innerHTML !== old, before));
    if (adjacent) {
      await atoms.nth(1).click();
      assert.equal(await input.inputValue(), "$y^2 + 5$");
      await dialog.locator('[data-pmv2-object="cancel"]').click();
    }
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    console.log(name + " displayed bullets and updated a single equation in Visual");
    return;
  }
  async function selectWord(paragraph, word) {
    await paragraph.evaluate((element, word) => {
      element.closest("[contenteditable=true]").focus();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const at = node.data.indexOf(word);
        if (at < 0) continue;
        window.getSelection().setBaseAndExtent(node, at, node, at + word.length);
        return;
      }
      throw Error("Cannot select toolbar test word");
    }, word);
  }
  if (tight) {
    const button = page.locator(".pm-app-toolbar .band-items:visible")
      .getByRole("button", { name: "Bulleted list", exact: true });
    const items = paper.locator(format === "quarto" ? 'p[data-kind="item"]' : "ul li");
    for (const text of ["Alpha", "Omega"]) {
      await paper.locator("p").filter({ hasText: text }).click();
      await button.click();
      await items.filter({ hasText: text }).waitFor();
    }
    await selectWord(items.first(), "Alpha");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Beta");
    const expectedList = source.replace("Alpha\n\nOmega", "- Alpha\n- Beta\n- Omega");
    await until(name + " saved contiguous markers", async () =>
      Object.values((await deployment.snapshot(slug)).texts).includes(expectedList));
    assert.deepEqual(await items.allTextContents(), ["Alpha", "Beta", "Omega"]);
    const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
    await preview.locator("ul li").filter({ hasText: "Beta" }).waitFor();
    const lists = preview.locator("ul").filter({ hasText: "Alpha" });
    assert.deepEqual(await lists.locator("li").allTextContents().then(rows => rows.map(t => t.trim())),
      ["Alpha", "Beta", "Omega"]);
    console.log(name + " converted two paragraphs and inserted a tight list item");
    return;
  }
  if (formatting) {
    const toolbar = page.locator(".pm-app-toolbar .band-items:visible");
    const button = label => toolbar.getByRole("button", { name: label, exact: true });
    const block = (text, selector = "p") => paper.locator(selector).filter({ hasText: text }).first();
    const verify = async (label, text, selector, expected) => {
      await until(name + " saved " + label, async () => {
        const { texts } = await deployment.snapshot(slug);
        return Object.values(texts).some(value => value.includes(expected));
      }, 12000);
      await block(text, selector).waitFor({ timeout: 12000 });
    };
    const title = "Heading sample";
    for (const style of ["h2", "paragraph"]) {
      await block(title, style === "h2" ? "p" : "h2,h3").click();
      await toolbar.locator(".pm-heading-control").click();
      await page.locator(`.explorer-menu [data-block-style="${style}"]:visible`).click();
      if (style === "h2") {
        const heading = { latex: "\\subsection{Heading sample}", typst: "== Heading sample", html: "<h2>Heading sample</h2>" };
        await verify(style, title, "h2,h3", heading[format] ?? "## Heading sample");
      } else {
        await until(name + " restored paragraph", async () => Object.values((await deployment.snapshot(slug)).texts).includes(source));
        await block(title).waitFor();
      }
    }
    for (const [label, text, tag, env, prefix] of [
      ["Bulleted list", "Bullet sample", "ul", "itemize", "- "],
      ["Numbered list", "Number sample", "ol", "enumerate", format === "typst" ? "+ " : "1. "],
    ]) {
      await block(text).click();
      await button(label).click();
      const expected = format === "html" ? "<" + tag + "><li>" : format === "latex"
        ? "\\begin{" + env + "}\n\\item " + text : prefix + text;
      await verify(label, text, format === "quarto" ? 'p[data-kind="item"]' : tag + " li", expected);
    }
    for (const [label, text, tag, latex, typst, markdown] of [
      ["Bold", "heavy", "strong", "textbf", "*heavy*", "**heavy**"],
      ["Italic", "slant", "em", "emph", "_slant_", "*slant*"],
      ["Superscript", "upper", "sup", "textsuperscript", "#super[upper]", "^upper^"],
      ["Subscript", "lower", "sub", "textsubscript", "#sub[lower]", "~lower~"],
    ]) {
      await selectWord(block(text), text);
      await button(label).click();
      const html = "<" + tag + ">" + text + "</" + tag + ">";
      const native = { html, typst, latex: "\\" + latex + "{" + text + "}" };
      const script = format === "markdown" && (tag === "sup" || tag === "sub");
      await verify(label, text, tag, script ? html : native[format] ?? markdown);
    }
    const paragraphEnd = async () => {
      await selectWord(block(title), title);
      await page.keyboard.press("ArrowRight");
    };
    await paragraphEnd();
    await page.keyboard.press("Enter");
    await toolbar.locator(".pm-heading-control").click();
    await page.locator('.explorer-menu [data-block-style="h2"]:visible').click();
    await page.keyboard.type("Title");
    const newHeading = { latex: "\\subsection{Title}", typst: "== Title", html: "<h2>Title</h2>" };
    await verify("empty heading", "Title", "h2,h3", newHeading[format] ?? "## Title");
    await paragraphEnd();
    await button("Bold").click();
    await page.keyboard.type("Test");
    const pending = { latex: "\\textbf{Test}", typst: "*Test*", html: "<strong>Test</strong>" };
    await verify("pending bold", "Test", "strong", title + (pending[format] ?? "**Test**"));
    console.log(name + " rendered headings, paragraphs, both lists and all inline marks");
    return;
  }
  if (name.endsWith("-toolbar")) {
    await checkModePosition(page, "visual");
    const bold = page.locator(".pm-app-toolbar .band-items button[aria-label=Bold]:visible");
    await bold.waitFor();
    const paragraph = paper.locator("p").filter({ hasText: word }).first();
    await selectWord(paragraph, word);
    await bold.click();
    const marked = { typst: "*world*", html: "<strong>world</strong>", latex: "\\textbf{world}" }[format] ?? "**world**";
    await until(name + " saved Bold", async () => {
      const { texts } = await deployment.snapshot(slug);
      return Object.values(texts).includes(source.replace(word, marked));
    });
    await checkModePosition(page, "visual");
    console.log(name + " saved bold text and kept both mode pickers right-aligned");
    return;
  }
  if (name === "markdown-shortcuts") {
    const press = chord => page.keyboard.press(chord);
    const caretIn = (selector, text, offset) => until(name + " caret in " + text, () =>
      paper.evaluate((root, { selector, text, offset }) => {
        const selection = window.getSelection();
        const node = selection.anchorNode;
        const block = node?.parentElement?.closest(selector);
        return selection.isCollapsed && root.contains(block) && block.textContent === text &&
          selection.anchorOffset === offset;
      }, { selector, text, offset }));
    await paper.locator("td").filter({ hasText: "Alpha" }).click();
    await press("Tab");
    await caretIn("td", "Beta", 0);
    await press("Shift+Tab");
    await caretIn("td", "Alpha", 0);
    await press("Control+Home");
    await caretIn("h1", "Trial", 0);
    await press("Control+End");
    await caretIn("p", "Closing", 7);

    await press("Control+Shift+ArrowLeft");
    await press("Control+i");
    await paper.locator("em").filter({ hasText: "Closing" }).waitFor();
    await paper.locator("p").filter({ hasText: "Hello world." }).click();
    await press("Home");
    for (let i = 0; i < 5; i++) await press("Shift+ArrowRight");
    await press("Control+b");
    await paper.locator("strong").filter({ hasText: "Hello" }).waitFor();
    const edited = source.replace("Closing", "*Closing*").replace("Hello", "**Hello**");
    await until(name + " saved marks", async () =>
      Object.values((await deployment.snapshot(slug)).texts).includes(edited));

    await press("Control+f");
    const search = page.locator("[data-pm-search]");
    await search.fill("Beta");
    await paper.locator(".pmv2-search-match").filter({ hasText: "Beta" }).waitFor();
    await press("Escape");
    await search.waitFor({ state: "hidden" });
    console.log(name + " moved between cells and document edges, formatted selections and searched");
    return;
  }
  if (name === "latex-overlay") {
    // A macro expansion may be split across several locked text nodes.
    const first = paper.locator("[data-locked][data-jump]").filter({ hasText: /C/ }).first();
    const dialog = page.locator("dialog.pmv2-source-overlay[open]");
    const input = dialog.locator("textarea");
    for (const action of ["cancel", "apply"]) {
      await first.click();
      await dialog.waitFor();
      assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
      // Only the call is a valid target. Never replace its shared definition.
      const call = await input.inputValue();
      assert.match(call, /^\\regionname(?:\{\})?$/);
      await input.fill(action === "apply" ? marker : "Discarded");
      await dialog.locator("[data-pmv2-object=" + action + "]").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
      if (action === "cancel") {
        assert.deepEqual((await deployment.snapshot(slug)).texts, { [entry]: source });
        continue;
      }
      const at = source.indexOf("\\regionname{} and");
      assert.ok(at >= 0);
      const edited = source.slice(0, at) + marker + source.slice(at + call.length);
      await until("overlay saved", async () => (await deployment.snapshot(slug)).texts[entry] !== source);
      assert.deepEqual((await deployment.snapshot(slug)).texts, { [entry]: edited });
    }
    const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
    for (const pane of [paper, preview]) {
      await pane.getByText("Ontario and Canada", { exact: false }).first().waitFor();
    }
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    assert.ok(await page.evaluate(() => window.compiledEdits.includes("latex") && !window.unmappedLatex));
    console.log(name + " cancelled and applied a single invocation while staying in Visual");
    return;
  }
  const target = format === "quarto" ? paper : paper.locator("[data-editable]").filter({ hasText: word }).first();
  await target.waitFor();
  await target.evaluate((element, word) => {
    element.closest("[contenteditable=true]").focus();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const start = node.data.indexOf(word);
      if (start < 0) continue;
      window.getSelection().collapse(node, start + 2);
      return;
    }
    throw Error("No editable word");
  }, word);
  if (name.endsWith("-split")) {
    const undo = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Meta+z" : "Control+z");
    const saved = (label, expected) => until(name + " " + label, async () => {
      const { texts } = await deployment.snapshot(slug);
      return Object.values(texts).length === 1 && Object.values(texts)[0] === expected;
    }, 5000);
    const separator = format === "html" ? "</p><p>" : "\n\n";
    const splitSource = source.replace("world.", "wo" + separator + "rld.");
    // No delay or selection restoration between the split and typing.
    await page.keyboard.press("Enter");
    await page.keyboard.type("X");
    await saved("immediate typing", splitSource.replace("rld.", "Xrld."));
    await paper.locator("p").filter({ hasText: /^\s*Xrld\.\s*$/ }).first().waitFor({ timeout: 5000 });
    await page.keyboard.press(undo);
    await saved("undo typing", splitSource);
    await page.keyboard.press(undo);
    await saved("undo split", source);
    await paper.locator("p").filter({ hasText: "world." }).first().waitFor({ timeout: 5000 });
    await paper.locator("p").filter({ hasText: "Following text." }).first().click({ timeout: 5000 });
    await page.keyboard.press("Home");
    await page.keyboard.press("Backspace");
    const joined = source.replace("world." + separator + "Following", "world.Following");
    assert.notEqual(joined, source);
    await saved("join filled paragraphs", joined);
    await paper.locator("p").filter({ hasText: "world.Following" }).first().waitFor({ timeout: 5000 });
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    console.log(name + " split prose, typed immediately, undid both and joined filled paragraphs");
    return;
  }
  if (keys) {
    const press = key => page.keyboard.press(key);
    const saved = (label, expected) => until(name + " " + label, async () => {
      const { texts } = await deployment.snapshot(slug);
      return Object.values(texts).length === 1 && Object.values(texts)[0] === expected;
    }, 5000);
    const item = 'li,p[data-kind="item"]';
    const caret = (label, text, inList, count) => until(name + " " + label, () => paper.evaluate((root, args) => {
      const sel = window.getSelection();
      const anchor = sel.anchorNode;
      const el = anchor?.nodeType === 3 ? anchor.parentElement : anchor;
      const block = el?.closest("p,li");
      return sel.isCollapsed && root.contains(block) && block.textContent.trim().endsWith(args.text) &&
        (args.text || !block.textContent.trim()) && Boolean(block.closest(args.item)) === args.inList &&
        root.querySelectorAll(args.item).length === args.count;
    }, { text, inList, count, item }, { timeout: 1000 }), 5000);
    await press("End");
    await press("Enter");
    await caret("blank paragraph", "", false, 2);
    await press("Backspace");
    await caret("removed paragraph", "world.", false, 2);
    await saved("original prose", source);

    await paper.locator(item).filter({ hasText: "Alpha" }).first().click({ timeout: 3000 });
    await press("End");
    await press("Enter");
    await caret("new bullet", "", true, 3);
    await press("Backspace");
    await caret("empty bullet became prose", "", false, 2);
    await press("Backspace");
    await caret("rejoined the list", "Alpha", true, 2);
    await saved("original list", source);

    // Repeat after a compiler pass that might omit the empty item.
    await press("Enter");
    await page.waitForTimeout(1200);
    await caret("blank bullet after refresh", "", true, 3);
    await press("Backspace");
    await page.waitForTimeout(1200);
    await caret("empty prose after refresh", "", false, 2);
    await press("Backspace");
    await caret("delayed rejoin", "Alpha", true, 2);
    await saved("rejoined after refresh", source);

    await press("Enter");
    await page.keyboard.type("Beta");
    await caret("typed bullet", "Beta", true, 3);
    const separator = format === "latex" ? "\n\\item " : format === "html" ? "</li><li>" : "\n- ";
    await saved("inserted bullet", source.replace("Alpha", "Alpha" + separator + "Beta"));
    await press("Home");
    await press("Backspace");
    await caret("typed bullet became prose", "Beta", false, 2);
    await press("End");
    for (const _ of "Beta") await press("Backspace");
    await caret("empty between lists", "", false, 2);
    await press("Backspace");
    await caret("restored list", "Alpha", true, 2);
    await saved("exact round trip", source);
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    console.log(name + " removed paragraph, continued, broke and rejoined list");
    return;
  }
  if (enter) {
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    // Let the background renderer discard empty prose before any typing.
    await page.waitForTimeout(1200);
    const fresh = "New paragraph.";
    await page.keyboard.type(fresh);
    const edited = format === "html"
      ? source.replace("world.</p>", "world.</p><p>" + fresh + "</p>")
      : source.replace("world.", "world.\n\n" + fresh);
    await until(name + " exact paragraph insertion", async () => {
      const { texts } = await deployment.snapshot(slug);
      return Object.values(texts).length === 1 && Object.values(texts)[0] === edited;
    });
    const preview = page.locator('iframe[src*="/raw/"]:visible').first().contentFrame();
    for (const pane of [paper, preview]) {
      await pane.locator("p").filter({ hasText: /^\s*New paragraph\.\s*$/ }).first().waitFor();
      const paragraphs = (await pane.locator("p").allTextContents()).map(s => s.trim());
      const i = paragraphs.indexOf(fresh);
      assert.ok(paragraphs[i - 1]?.endsWith("world."));
      assert.equal(paragraphs[i + 1], "Following text.");
    }
    assert.equal(await picker("visual").getAttribute("aria-pressed"), "true");
    console.log(name + " saved a new paragraph between intact neighbours in Visual and Preview");
    return;
  }
  if (format === "latex") await page.keyboard.insertText(typed);
  else await page.keyboard.type(typed);
  const edited = (included ? chapter : source).replace(word, expected);
  const saved = await until(format + " exact Visual edit", async () => {
    const snapshot = await deployment.snapshot(slug);
    if (format !== "latex") return Object.values(snapshot.texts).includes(edited);
    return snapshot.texts[active] === edited && snapshot;
  });
  if (format === "latex") {
    assert.deepEqual(saved.texts, included ? { [entry]: source, [active]: edited } : { [entry]: edited });
    if (figure) assert.equal(saved.files["pixel.png"].digest, createHash("sha256").update(png).digest("hex"));
  }
  const preview = page.locator('iframe[src*="/raw/"]:visible').first();
  await preview.waitFor();
  await until(format + " visible edited Preview", async () => {
    const text = await preview.contentFrame().locator("body").innerText({ timeout: 1500 });
    return rendered ? rendered.test(text) : text.includes(marker);
  });
  const route = format === "quarto" ? "q2" : format === "latex" ? "latex" : "mapped";
  await until(format + " edited " + route + " worker reply", () =>
    page.evaluate(key => window.compiledEdits.includes(key), route));
  if (format === "latex") {
    assert.equal(await page.evaluate(() => window.unmappedLatex), 0, "Stock worker compiled the edited document");
    await paper.waitFor();
    if (figure) {
      for (const pane of [paper, preview.contentFrame()]) {
        const image = pane.locator("img[src]").first();
        await image.waitFor();
        await until("decoded LaTeXML figure", () => image.evaluate(el =>
          el.complete && el.naturalWidth === 1 && el.naturalHeight === 1));
      }
    }
  }
  await picker("source").click();
  await page.locator(".cm-content .cm-line").filter({ hasText: expected }).waitFor();
  if (format === "latex") {
    const caret = edited.indexOf(expected) + 2 + native.length;
    await until(name + " Source caret", () => page.locator(".cm-content:visible").evaluate((element, caret) => {
      const selection = element.cmTile.root.view.state.selection.main;
      return selection.anchor === caret && selection.head === caret;
    }, caret));
  }
  console.log(name + " persisted exact source, updated HTML Preview and returned to Source mode");
}

try {
  if (selected.some(test => test.format === "latex")) {
    mirror = await ephemeralMirror(process.env.MIRROR || join(root, "../wasm-latex/mirror"));
  }
  deployment = await startDeployment({ label: "compiler_visual", binary: process.argv[2] || deploymentBinary(),
    advanced: mirror ? "[assets]\nmirror = " + JSON.stringify(mirror.url) + "\n" : null });
  if (!deployment?.browserBase) throw Error(deployment?.unavailable || "Missing test binary");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim() });
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 }, ignoreHTTPSErrors: true, serviceWorkers: "block" });
  await context.addCookies([{ name: "librepaper_session", value: deployment.cookie.split("=").slice(1).join("="), url: deployment.browserBase }]);
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    const file = join(root, "web/wasm", basename(url.pathname));
    if (file.endsWith(".wasm") && existsSync(file)) return route.fulfill({ path: file,
      contentType: "application/wasm", headers: { "access-control-allow-origin": "*" } });
    return /^(?:127\.0\.0\.1|(?:[a-z0-9-]+\.)*localhost)$/.test(url.hostname) ? route.continue() : route.abort();
  });
  const failures = [];
  for (const test of selected) {
    const page = await context.newPage();
    page.on("pageerror", error => console.error(test.name, error.message));
    try { await exercise(page, test); }
    catch (error) { console.error(test.name, error.message); failures.push(test.name); }
    finally { await page.close(); }
  }
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  await deployment?.stop?.();
  if (mirror) {
    await new Promise(done => mirror.server.close(done));
    await rm(mirror.tls, { recursive: true, force: true });
  }
}
