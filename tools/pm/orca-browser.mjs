import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const native = promisify(execFile);
const hidden = "Secret purple elephants";
const phrases = {
  latex: ["Amber otters gather.", "Copper finches rest.", "Silver badgers wander."],
  typst: ["Amber herons gather.", "Copper robins rest.", "Silver foxes wander."],
  markdown: ["Amber sparrows gather.", "Copper ravens rest.", "Silver rabbits wander."],
  quarto: ["Amber swallows gather.", "Copper wrens rest.", "Silver martens wander."],
};
const sources = (format, words) => {
  const comment = format === "latex" ? `% ${hidden}` : format === "typst" ? `// ${hidden}` : `<!-- ${hidden} -->`;
  const body = `${words[0]}\n\n${comment}\n\n${words[1]}\n\n${words[2]}\n`;
  return format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n` : body;
};
const normalize = text => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Requires headed Chromium, an external isolated Xvfb/Orca session, and its private debug log. */
export async function checkOrca(page) {
  const v2 = process.env.LIBREPAPER_PM_V2 === "1";
  const logPath = process.env.LIBREPAPER_PM_ORCA_LOG;
  assert(logPath, "LIBREPAPER_PM_ORCA_LOG must name the external Orca debug log");
  assert(process.env.DISPLAY, "native Orca traversal requires the isolated X11 display");
  await fs.access(logPath);
  const keys = async (...sequence) => {
    await native("xdotool", ["key", "--clearmodifiers", "--delay", "420", ...sequence]);
  };
  const speechSince = async offset => {
    const handle = await fs.open(logPath, "r");
    try {
      const size = (await handle.stat()).size;
      assert(size >= offset, "Orca log must not rotate during a case");
      const buffer = Buffer.alloc(size - offset);
      await handle.read(buffer, 0, buffer.length, offset);
      // Ignore event, accessibility and focus diagnostics: only actual speech
      // output is evidence that Orca presented the manuscript.
      return [...buffer.toString("utf8").matchAll(/SPEECH OUTPUT: '([^\n]*?)' \{/g)].map(match => match[1]).join("\n");
    } finally { await handle.close(); }
  };
  if (process.env.LIBREPAPER_PM_ORCA_MATH === "1") await checkOrcaMath(page, keys, speechSince, logPath, v2);
  for (const [format, words] of Object.entries(phrases)) {
    const source = sources(format, words);
    await page.evaluate(([format, source]) => window.mountCustomPaper(format, source), [format, source]);
    const editor = page.locator(v2 ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror");
    await editor.waitFor({ state: "visible" });
    await page.bringToFront();
    const offset = (await fs.stat(logPath)).size;
    // Start in the middle so Home must move the caret. Focus announcements
    // from mounting the document are separate from each navigation response.
    await editor.locator("p").filter({ hasText: words[1] }).click();
    await page.waitForTimeout(500);
    for (const [index, word] of words.entries()) {
      const start = (await fs.stat(logPath)).size;
      await keys(index === 0 ? "ctrl+Home" : "ctrl+Down");
      const deadline = Date.now() + 5000;
      let response = await speechSince(start);
      while (!normalize(response).includes(normalize(word)) && Date.now() < deadline) {
        await page.waitForTimeout(100);
        response = await speechSince(start);
      }
      assert(normalize(response).includes(normalize(word)), `${format}: expected "${word}" after navigation, heard "${response}"`);
    }
    await keys("Control_L");
    const spoken = await speechSince(offset);
    const normalized = normalize(spoken);
    console.log(format, "Orca speech", spoken.slice(-600));
    assert.equal(normalized.includes(normalize(hidden)), false, `${format}: Orca does not utter source commentary`);
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: native screen-reader traversal preserves source`);
  }
}

/** Additional opt-in: real Orca readout of keyboard-focused equation actions. */
async function checkOrcaMath(page, keys, readSpeech, logPath, v2 = false) {
  const focusByTab = async selector => {
    for (let attempt = 0; attempt < 20; attempt++) {
      // Let Orca process the preceding control before moving focus again.
      await page.waitForTimeout(500);
      await keys("Tab");
      if (await page.evaluate(value => document.activeElement?.matches(value), selector)) return;
    }
    assert.fail(`native Tab did not reach ${selector}`);
  };
  for (const format of ["latex", "typst", "markdown", "quarto"]) {
    const comment = format === "typst" ? "//" : "%";
    const expression = `z + ${comment} ${hidden}\n9`;
    const display = format === "latex" ? `\\[${expression}\\]` : format === "typst" ? `$\n${expression}\n$` : `$$\n${expression}\n$$`;
    const body = `Before formula $x + 7$ after formula.\n\n${display}\n\nFollowing prose.\n`;
    const source = format === "latex" ? `\\documentclass{article}\n\\begin{document}\n${body}\\end{document}\n` : body;
    await page.evaluate(([format, source]) => window.mountCustomPaper(format, source), [format, source]);
    const editor = page.locator(v2 ? ".pm-paper .pmv2-content" : ".pm-paper .ProseMirror");
    await editor.waitFor({ state: "visible" });
    await page.bringToFront();
    await editor.locator("p").filter({ hasText: /^Before formula/ }).click({ position: {x: 10, y: 10} });
    await keys(v2 ? "Home" : "ctrl+Home");
    const equations = v2 ? [[".pmv2-rendered-math:not(.pmv2-rendered-display)", "x", "7"], [".pmv2-rendered-display", "z", "9"]]
      : [[".pm-math", "x", "7"], [".pm-display-math", "z", "9"]];
    for (const [selector, operand, number] of equations) {
      if (v2) await editor.locator(selector).waitFor({ state: "visible" });
      const offset = (await fs.stat(logPath)).size;
      await focusByTab(selector);
      const expression = new RegExp(`\\b${operand}\\s*(?:\\+|plus)\\s*(?:${number}|${number === "7" ? "seven" : "nine"})\\b`, "i");
      let spoken = "";
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        spoken = await readSpeech(offset);
        if (expression.test(spoken)) break;
        await page.waitForTimeout(200);
      }
      console.log(format, selector, "Orca speech", spoken.slice(-300));
      assert.match(spoken, expression, `${format}: Orca speaks the focused ${selector} expression`);
      assert.equal(normalize(spoken).includes(normalize(hidden)), false, `${format}: math readout omits hidden source commentary`);
      assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: native equation focus does not write source`);
      await keys("Control_L");
    }
  }
}
