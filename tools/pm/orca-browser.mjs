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
  for (const [format, words] of Object.entries(phrases)) {
    const source = sources(format, words);
    await page.evaluate(([format, source]) => window.mountCustomPaper(format, source), [format, source]);
    const editor = page.locator(".pm-paper .ProseMirror");
    await editor.waitFor({ state: "visible" });
    await page.bringToFront();
    const offset = (await fs.stat(logPath)).size;
    await editor.locator("p").filter({ hasText: words[0] }).click();
    // All reading commands go through X11, rather than a synthesized DOM event
    // or a browser accessibility snapshot. Read each paragraph in focus mode.
    await keys("ctrl+Home");
    for (let i = 1; i < words.length; i++) {
      await keys("ctrl+Down");
    }
    const deadline = Date.now() + 15000;
    let spoken = "";
    while (Date.now() < deadline) {
      spoken = await speechSince(offset);
      if (words.every(word => normalize(spoken).includes(normalize(word)))) break;
      await page.waitForTimeout(200);
    }
    await keys("Control_L");
    spoken = await speechSince(offset);
    const normalized = normalize(spoken);
    console.log(format, "Orca speech", spoken.slice(-600));
    let previous = -1;
    for (const word of words) {
      const at = normalized.indexOf(normalize(word));
      assert(at > previous, `${format}: Orca speaks '${word}' in manuscript order`);
      previous = at;
    }
    assert.equal(normalized.includes(normalize(hidden)), false, `${format}: Orca does not utter source commentary`);
    assert.equal(await page.evaluate(() => window.currentText()), source, `${format}: native screen-reader traversal preserves source`);
  }
}
