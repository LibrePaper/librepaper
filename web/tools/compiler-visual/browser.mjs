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
  { name: "typst-lorem", format: "typst", typed: " #lorem(10) ", lorem: true },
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
  { name: "markdown-inline", format: "markdown", equation: "$x^2 + 7$", inline: true },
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
  const enter = name.endsWith("-enter");
  if (enter) source = format === "html"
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
  }, { marker, lorem, active });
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
  if (name.endsWith("-toolbar")) {
    await checkModePosition(page, "visual");
    const bold = page.locator(".pm-app-toolbar .band-items button[aria-label=Bold]:visible");
    await bold.waitFor();
    const paragraph = paper.locator("p").filter({ hasText: word }).first();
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
