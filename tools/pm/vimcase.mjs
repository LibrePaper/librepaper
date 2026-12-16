import assert from "node:assert/strict";

const GAP = "\n\n\n\n\n";
const captions = ["Caption words.", "Second words."];
const figure = {
  latex: c => `\\begin{figure}\n\\includegraphics[width=.5\\linewidth]{plot.pdf}\n\\caption{${c}}\n\\end{figure}`,
  typst: c => `#figure(image("plot.svg", width: 50%), caption: [${c}])`,
  markdown: c => `![${c}](plot.svg){width=50%}`,
};
figure.quarto = figure.markdown;
const blocks = format => [
  "Alpha start.", GAP, "Bravo line.", "\n\n", figure[format](captions[0]), "\n\n",
  figure[format](captions[1]), GAP, "Charlie line.", "\n\n", "Delta finish.",
].join("");
const wrap = {
  latex: body => `\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\n${body}\n\\end{document}`,
  quarto: body => `---\ntitle: Vim figures\n---\n\n${body}`,
};
// Label is the node type or parent text; covers is the text a stop spans.
const state = page => page.evaluate(() => {
  const { selection: s, doc } = document.querySelector(".pm-paper").pmEditor.state;
  const label = s.node ? s.node.type.name : s.$head.parent.textContent;
  return { from: s.from, to: s.to, label, covers: s.node ? doc.textBetween(s.from, s.to, " ") : label };
});
const press = async (page, keys) => {
  for (const key of keys) await page.keyboard.press(key);
};
const home = async page => {
  assert.equal(await page.evaluate(() => window.caretAt("Alpha start")), true);
  await page.keyboard.press("Escape");
};
async function walk(page, key, target) {
  const steps = [await state(page)];
  while (steps.length <= 12 && steps.at(-1).label !== target) {
    await page.keyboard.press(key);
    steps.push(await state(page));
  }
  return steps;
}
const monotonic = (steps, sign, key) => steps.slice(1).forEach((s, i) => assert.ok(sign * (s.from - steps[i].from) > 0, `${key} step ${i + 1} is not monotonic`));

async function checkFormat(page, format) {
  const source = (wrap[format] ?? (body => body))(blocks(format));
  await page.evaluate(([f, s]) => window.mountCustomPaper(f, s, "vim"), [format, source]);
  await page.locator(".ProseMirror").waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll(".ProseMirror figure img")].filter(i => i.complete && i.naturalWidth > 0).length === 2);
  await home(page);
  const down = await walk(page, "j", "Delta finish.");
  assert.equal(down.at(-1).label, "Delta finish.", "j reaches Delta finish.");
  assert.ok(down.every(s => s.label !== ""), "blank lines are not stops");
  monotonic(down, 1, "j");
  const at = label => down.findIndex(s => s.label === label);
  assert.ok(at("Bravo line.") >= 0 && at("Bravo line.") < at("Charlie line."), "Bravo line. precedes Charlie line.");
  for (const caption of captions) assert.ok(down.some(s => s.covers.includes(caption)), `a j stop covers ${caption}`);
  const up = await walk(page, "k", "Alpha start.");
  assert.equal(up.at(-1).label, "Alpha start.", "k reaches Alpha start.");
  monotonic(up, -1, "k");
  assert.deepEqual(up.map(s => s.covers), down.map(s => s.covers).reverse(), "k reverses j");
  for (let m = 2; m < down.length; m++) {
    await home(page);
    await press(page, String(m));
    await press(page, "j");
    assert.deepEqual(await state(page), down[m], `${m}j equals ${m} single j presses`);
    await press(page, String(m));
    await press(page, "k");
    assert.equal((await state(page)).label, "Alpha start.", `${m}k returns to Alpha start.`);
  }
  await home(page);
  await press(page, "10j");
  assert.equal((await state(page)).label, "Delta finish.", "10j stops at the last row");
  assert.equal(await page.evaluate(() => window.currentText()), source, "10j leaves source unchanged");
}

/** Vim j/k and counts across figures and blank source lines. */
export async function runCases(page) {
  await page.setViewportSize({ width: 1000, height: 900 });
  const failures = [];
  for (const format of ["latex", "typst", "markdown", "quarto"]) await checkFormat(page, format).catch(error => failures.push(`${format}: ${error.message}`));
  assert.deepEqual(failures, []);
}
