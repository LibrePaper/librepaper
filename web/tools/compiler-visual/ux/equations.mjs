import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const cases = [];
export default cases;

const markdownDisplay = String.raw`$$
SE = \frac{s}{\sqrt{n}}.
$$`;
const fixtures = [
  ["markdown", "md", markdownDisplay],
  ["quarto", "qmd", markdownDisplay],
  ["typst", "typ", '$ "SE" = s / sqrt(n) $'],
  ["latex", "tex", String.raw`\begin{equation}
  SE = \frac{s}{\sqrt{n}}.
  \label{eq:standard-error}
\end{equation}`],
  ["html", "html", `<math display="block" aria-label="SE equals s divided by square root of n">
          <mrow><mi>SE</mi><mo>=</mo><mfrac><mi>s</mi><msqrt><mi>n</mi></msqrt></mfrac></mrow>
        </math>`],
];

const dialog = page => page.locator("dialog.pmv2-source-overlay[open]");
const field = page => dialog(page).locator("textarea");

const displaySelector = ':is([data-rich="block"][data-equation], .pmv2-rendered-display)';
const displayAtom = paper => paper.locator(displaySelector);
const inlineAtom = paper => paper
  .locator('[data-rich="inline"],.pmv2-rendered-math:not(.pmv2-rendered-display)')
  .filter({ has: paper.page().locator("math") });

function edit(atom, before, after, action = "apply") {
  return async ({ page, paper }) => {
    await atom(paper).click();
    assert.equal(await field(page).inputValue({ timeout: 1800 }), before, "equation overlay source mismatch");
    await field(page).fill(after);
    await dialog(page).locator(`[data-pmv2-object="${action}"]`).click();
    await dialog(page).waitFor({ state: "hidden", timeout: 2000 });
  };
}

const displayPencil = paper => paper.locator(`.compiler-source-block:has(+ ${displaySelector}) > button`)
  .and(paper.getByRole("button", { name: "Edit source", exact: true })).first();

function rendered(atom, variable) {
  return async ({ paper }) => {
    await atom(paper).waitFor({ state: "visible", timeout: 4000 });
    await atom(paper).locator("math mi").filter({ hasText: variable }).first()
      .waitFor({ state: "attached", timeout: 4000 });
  };
}

for (const [format, ext, display] of fixtures) {
  const source = readFileSync(new URL(`../../../../docs/examples/tutorial-${format}/librepaper.${ext}`, import.meta.url), "utf8");
  const html = format === "html";
  const inline = html ? '<math aria-label="n"><mi>n</mi></math>' : "$n$";
  const revisedInline = html ? '<math aria-label="k"><mi>k</mi></math>' : "$k$";
  const revisedDisplay = html
    ? display.replace("root of n", "root of k").replace("<mi>n</mi>", "<mi>k</mi>")
    : display.replace(format === "typst" ? "sqrt(n)" : "{n}", format === "typst" ? "sqrt(k)" : "{k}");
  const paragraphLead = `For a sample of size ${inline}`;
  const repeatedLead = `${paragraphLead} or ${inline}`;
  const repeatedSource = source.replace(paragraphLead, repeatedLead);
  assert.ok(source.includes(paragraphLead) && source.includes(display), `missing ${format} tutorial equations`);

  const add = (id, body, expected, run, check) => cases.push({ id: `math-${id}`, format, body, expected, run, check });
  const firstInline = paper => inlineAtom(paper).first();
  const secondInline = paper => inlineAtom(paper).nth(1);
  const firstDisplay = paper => displayAtom(paper).first();

  add("display-edit", source, source.replace(display, () => revisedDisplay),
    edit(firstDisplay, display, revisedDisplay), rendered(firstDisplay, /^[k𝑘]$/u));
  add("inline-edit", source, source.replace(paragraphLead, `For a sample of size ${revisedInline}`),
    edit(firstInline, inline, revisedInline), rendered(firstInline, /^[k𝑘]$/u));
  add("cancel", source, source,
    edit(firstDisplay, display, revisedDisplay, "cancel"), rendered(firstDisplay, /^[n𝑛]$/u));
  if (format !== "quarto") {
    add("display-pencil-edit", source, source.replace(display, () => revisedDisplay),
      edit(displayPencil, display, revisedDisplay), rendered(firstDisplay, /^[k𝑘]$/u));
    add("display-pencil-cancel", source, source,
      edit(displayPencil, display, revisedDisplay, "cancel"), rendered(firstDisplay, /^[n𝑛]$/u));
  }
  add("repeated-edit-second", repeatedSource,
    repeatedSource.replace(repeatedLead, `${paragraphLead} or ${revisedInline}`),
    edit(secondInline, inline, revisedInline), async ctx => {
      await rendered(firstInline, /^[n𝑛]$/u)(ctx);
      await rendered(secondInline, /^[k𝑘]$/u)(ctx);
    });
}
