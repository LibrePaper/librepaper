import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = [];
export default cases;

const extensions = { markdown: "md", quarto: "qmd", typst: "typ", latex: "tex", html: "html" };
const tutorials = Object.fromEntries(Object.entries(extensions).map(([format, ext]) => [
  format,
  readFileSync(new URL(`../../../../docs/examples/tutorial-${format}/librepaper.${ext}`, import.meta.url), "utf8"),
]));

const firstLabel = "Open this file in the browser";
const secondLabel = "Change the caption of the icon";
const bulletLabel = "An ordinary bullet label.";
for (const [format, tutorial] of Object.entries(tutorials)) {
  const html = format === "html";
  const prefix = format === "latex" ? String.raw`\item{} ` : "- ";
  const first = html ? `<li><label><input type="checkbox" checked> ${firstLabel}</label></li>` : `${prefix}[x] ${firstLabel}`;
  const second = html ? `<li><label><input type="checkbox"> ${secondLabel}</label></li>` : `${prefix}[ ] ${secondLabel}`;
  const bullet = html ? `<li>${bulletLabel}</li>` : prefix + bulletLabel;
  assert.ok(tutorial.includes(first) && tutorial.includes(second), format + " is missing tutorial tasks");
  const body = tutorial.replace(second, second + "\n" + bullet);
  const expected = body
    .replace(first, html ? first.replace(" checked", "") : first.replace("[x]", "[ ]"))
    .replace(second, html ? second.replace('type="checkbox"', 'type="checkbox" checked') : second.replace("[ ]", "[x]"));
  const quarto = format === "quarto";
  const item = (paper, label) => paper.locator(quarto ? '[data-kind="item"]' : "li").filter({ hasText: label });
  const checkbox = (paper, label) => quarto
    ? item(paper, label).locator(".pmv2-task-box")
    : item(paper, label).getByRole("checkbox");
  const state = (box, value) => box.and(box.page().locator(quarto
    ? `[data-task-state="${value}"]`
    : `[aria-checked="${value === "done"}"]`));
  cases.push({
    id: "polish-tutorial-checkboxes", format, body, expected,
    async run({ paper }) {
      const firstBox = checkbox(paper, firstLabel);
      const secondBox = checkbox(paper, secondLabel);
      await state(firstBox, "done").click();
      if (quarto) {
        await state(firstBox, "doing").click();
        await state(firstBox, "cancelled").click();
      }
      await state(firstBox, "todo").waitFor();
      await state(secondBox, "todo").click();
    },
    async check({ paper }) {
      await state(checkbox(paper, firstLabel), "todo").waitFor();
      await state(checkbox(paper, secondLabel), "done").waitFor();
      assert.ok((await item(paper, bulletLabel).innerText()).trim().endsWith(bulletLabel));
      assert.equal(await checkbox(paper, bulletLabel).count(), 0);
    },
  });
}

const framePath = "sections/rendering.html";
const frameSource = readFileSync(new URL(`../../../../docs/examples/tutorial-html/${framePath}`, import.meta.url), "utf8");
const unsafeFrame = frameSource.replace("</body>", `
    <img src="missing-test-image.png" alt="" onerror="document.body.dataset.polishExecuted='yes'">
    <script>document.body.dataset.polishExecuted = 'yes';</script>
  </body>`);
cases.push({
  id: "polish-html-project-frame", format: "html", body: tutorials.html,
  expected: tutorials.html.replace("Welcome to LibrePaper", "Greetings to LibrePaper"),
  supportOverrides: { [framePath]: unsafeFrame },
  async run({ select, type }) {
    await select("Welcome");
    await type("Greetings");
  },
  async check({ paper }) {
    const iframe = paper.locator("iframe[data-project-frame]");
    await iframe.waitFor({ timeout: 9000 });
    assert.equal(await iframe.getAttribute("sandbox"), "");
    assert.equal(await iframe.getAttribute("src"), null);
    const frame = iframe.contentFrame();
    await frame.locator("table td").filter({ hasText: "Synchronize source and history" }).waitFor({ timeout: 9000 });
    await paper.getByText("Greetings to LibrePaper.", { exact: false }).waitFor({ timeout: 9000 });
    assert.equal(await frame.locator("script, [onerror]").count(), 0);
    assert.equal(await frame.locator("body").getAttribute("data-polish-executed"), null);
  },
});

cases.push({
  id: "polish-latex-references", format: "latex", body: tutorials.latex,
  async run({ paper }) {
    const citation = await paper.locator("p").filter({ hasText: "algebraic patterns" }).innerText();
    assert.match(citation, /algebraic patterns\s+\[1\]\. Type/);
    assert.equal(citation.match(/\[1\]/g)?.length, 1);
    const entry = await paper.locator("li").filter({ hasText: "Notes by the translator" }).innerText();
    assert.match(entry, /Lovelace.*1843.*Notes by the translator.*Scientific Memoirs/);
    assert.equal(entry.match(/\[1\]/g)?.length, 1);
    assert.doesNotMatch(entry.trim(), /\r?\n/);
  },
});
