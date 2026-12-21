// From web/: node tools/compiler-visual/org/bench.mjs
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { requireChromiumExecutable } from "../../../tests/helpers/browser-executable.mjs";
import { startServer } from "../../../tests/browser/corpus/server.mjs";

const root = resolve(import.meta.dirname, "../../../..");
const read = path => readFile(resolve(root, path), "utf8");
const tutorial = await read("docs/examples/tutorial-org/librepaper.org");
const chapter = await read("docs/examples/tutorial-org/sections/rendering.org");
const bibliography = await read("docs/examples/tutorial-org/references.bib");
const fixtures = [
  ["tutorial", tutorial, "Welcome to LibrePaper", { "sections/rendering.org": chapter, "references.bib": bibliography }],
  ["chapter", chapter, "Synchronize source"],
  ["include", 'Before.\n\n#+INCLUDE: "child.org"\n\nAfter child.', "After child", { "child.org": "🙂 Child text & more.\n" }],
  ["edge", await read("web/tests/fixtures/visual-tokens/edge/edge.org"), "Plain paragraph"],
  ["unicode", "* Déjà vu\r\n\r\n🙂 Apple & mango < pear.\r\n\r\nApple again.\r\n", "Apple &"],
  ["large", Array.from({ length: 200 }, (_, i) => chapter.replace("Where rendering happens", "Section " + i)).join("\n"), "Synchronize source"],
];
const edits = Number(process.env.EDITS || 10);
if (!Number.isSafeInteger(edits) || edits < 1) throw Error("Expected positive EDITS");
const modes = ["v2", "compiler"];
const server = await startServer({ entry: resolve(import.meta.dirname, "org-client.js"), org: true });
let browser, failures = 0;
function report(row, failed) {
  console.log(JSON.stringify(row));
  if (failed) failures++;
}
try {
  browser = await chromium.launch({ executablePath: await requireChromiumExecutable(), args: ["--enable-precise-memory-info"] });
  const page = await browser.newPage();
  page.setDefaultTimeout(3000);
  page.on("pageerror", error => { console.error(error); failures++; });
  await page.route("**/*", route => new URL(route.request().url()).origin === new URL(server.url).origin ? route.continue() : route.abort());
  async function open() {
    await page.goto(server.url);
    await page.waitForFunction(() => window.orgBench != null, null, { timeout: 15000 });
  }
  for (const [fixture, text, needle, files = {}] of fixtures) {
    if (text.indexOf(needle) < 0) throw Error("Missing fixture anchor: " + needle);
    await open();
    try {
      const result = await page.evaluate(args => window.orgBench.measure(...args), [text, files, edits, fixture]);
      report({ fixture, ...result }, result.equal !== result.total || result.workerEqual !== result.total);
    } catch (error) { report({ fixture, error: error.message }, true); }
    let baselineTyped = false;
    for (const mode of modes) {
      await open();
      try {
        const result = await page.evaluate(args => window.orgBench.typing(...args),
          [mode, text, files, text.indexOf(needle) + 2, edits]);
        if (mode === "v2") baselineTyped = result.caret === true;
        const regression = mode === "compiler" && result.blocked && baselineTyped;
        report({ fixture, mode, ...result, ...(regression ? { regression } : {}) },
          regression || (result.mismatchAt != null && !result.blocked) || result.caret === false);
      } catch (error) { report({ fixture, mode, error: error.message }, true); }
    }
  }

  // Select the rendered token, independently of the compiler's proposed offsets.
  const cases = [
    ["repeat", "Same word.\n\nSame word.", "word", "term", "Same word.\n\nSame term.", 1],
    ["astral", "🙂 Before pear.", "pear", "fruit", "🙂 Before fruit."],
    ["heading", "* Methods\n\nStudy.", "Methods", "Results", "* Results\n\nStudy."],
    ["link", "[[https://example.org][My label]]", "label", "link", "[[https://example.org][My link]]"],
    ["table", "| Name | Value |\n|------+-------|\n| Pear | Eight |", "Pear", "Lime", "| Name | Value |\n|------+-------|\n| Lime | Eight |"],
    ["emphasis", "Some *bold* text.", "bold", "new", "Some *new* text."],
    ["bold", "Some plain text.", "plain", { command: "bold" }, "Some *plain* text."],
    ["italic", "Some plain text.", "plain", { command: "italic" }, "Some /plain/ text."],
    ["heading-command", "A heading", "heading", { command: "h1" }, "* A heading"],
    ["list-command", "A list", "list", { command: "bullet" }, "- A list"],
    ["split", "AlphaBeta", "Alpha", { key: "Enter" }, "Alpha\n\nBeta"],
    ["list", "- AlphaBeta", "Alpha", { key: "Enter" }, "- Alpha\n- Beta"],
    ["join", "Alpha\n\nBeta", "Beta", { key: "Backspace", before: true }, "AlphaBeta"],
    ["checkbox", "- [ ] Alpha", "Alpha", { checkbox: true }, "- [X] Alpha"],
  ];
  const baselinePassed = new Set();
  for (const mode of modes) {
    await open();
    for (const [id, text, target, action, expected, nth = 0] of cases) {
      try {
        await page.evaluate(args => window.orgBench.mount(...args), [mode, text]);
        if (action.checkbox) await page.locator("#visual .pmv2-task-box").first().click();
        else {
          await page.evaluate(async ({ target, nth, action }) => {
            const root = document.querySelector("#visual .ProseMirror");
            root.focus();
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node; (node = walker.nextNode());) {
              const start = node.data.indexOf(target);
              if (start < 0 || nth-- > 0) continue;
              const end = start + target.length;
              if (action.key) getSelection().collapse(node, action.before ? start : end);
              else getSelection().setBaseAndExtent(node, start, node, end);
              await new Promise(requestAnimationFrame);
              return;
            }
            throw Error("Missing rendered target");
          }, { target, nth, action });
          if (action.command) await page.evaluate(name => window.orgBench.command(name), action.command);
          else if (action.key) await page.keyboard.press(action.key);
          else await page.keyboard.insertText(action);
        }
        await page.waitForFunction(() => window.orgBench.ready());
        const actual = await page.evaluate(() => window.orgBench.source());
        const status = actual === expected ? "pass" : actual === text ? "blocked" : "mismatch";
        if (mode === "v2" && status === "pass") baselinePassed.add(id);
        const regression = mode === "compiler" && status === "blocked" && baselinePassed.has(id);
        report({ mode, id, status, ...(regression ? { regression } : {}),
          ...(status === "mismatch" ? { actual, expected } : {}) }, regression || status === "mismatch");
      } catch (error) { report({ mode, id, error: error.message }, true); }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
if (failures) process.exitCode = 1;
