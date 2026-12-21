import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = [];
export default cases;

for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const ext = { markdown: "md", quarto: "qmd", typst: "typ", latex: "tex", html: "html" }[format];
  const body = readFileSync(new URL(`../../../../docs/examples/tutorial-${format}/librepaper.${ext}`, import.meta.url), "utf8");
  const add = (id, from, to) => {
    assert.ok(body.includes(from), `${format}: missing source text for ${id}`);
    cases.push({ id: `rich-${id}`, format, body, expected: body.replace(from, to),
      run: async ({ select, type }) => { await select(from); await type(to); } });
  };
  const heading = "A small scientific example";
  const applied = format === "html" ? "<strong>this sentence</strong>" : format === "latex" ? "\\textbf{this sentence}" : format === "typst" ? "*this sentence*" : "**this sentence**";
  add("heading", heading, "A practical example");
  add("checklist", "Open this file in the browser", "Open this project in the browser");
  cases.push({ id: "rich-apply-bold", format, body, expected: body.replace("this sentence", applied),
    run: async ({ select, button }) => { await select("this sentence"); await button("Bold"); } });
  add("other-clients", "Working with other clients", "Working across clients");
  add("citation-prose", "Analytical Engine", "Counting Engine");
}
