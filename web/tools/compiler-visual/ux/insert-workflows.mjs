// Real deployed Insert-menu workflows. Each insertion and its undo are
// separate rows so the runner can assert the exact persisted source in both
// states.
const formats = ["markdown", "quarto", "org", "typst", "latex"];
const url = "https://example.org/insert-menu";

async function choose(page, id) {
  await page.locator('[data-menubar="insert"]').click();
  const item = page.locator(`[data-scope="menu"][data-part="item"][data-value="${id}"]:visible`);
  await item.waitFor({ timeout: 3000 });
  if (await item.getAttribute("data-disabled") !== null) throw Error(`${id} insertion disabled`);
  await item.click();
}
async function submit(page) {
  await page.locator("#insert-dialog").waitFor({ timeout: 3000 });
  await page.getByRole("button", { name: "Insert", exact: true }).last().click();
}
async function insertHeading(env) {
  await env.select("AFTER", 0, 5); await choose(env.page, "heading");
  await env.page.locator("#insert-dialog input:not([type=number]):not([type=checkbox])").first().fill("Inserted heading");
  await submit(env.page); await env.paper.getByText("Inserted heading", { exact: true }).waitFor({ timeout: 4000 });
}
async function insertLink(env) {
  await env.select("AFTER", 0, 5); await choose(env.page, "link");
  const fields = env.page.locator("#insert-dialog input");
  await fields.nth(1).fill(url); // selected AFTER supplies the link text
  await submit(env.page); await env.paper.getByText("AFTER", { exact: true }).waitFor({ timeout: 4000 });
}
async function insertTable(env) {
  await env.select("AFTER", 0, 5); await choose(env.page, "table");
  await submit(env.page); await env.paper.locator("table").waitFor({ timeout: 4000 });
}
const action = { heading: insertHeading, link: insertLink, table: insertTable };
const inserted = {
  heading: format => format === "org" ? "Before * Inserted heading" : format === "typst" ? "Before #heading(level: 1, numbering: \"1.1\")[Inserted heading]" : format === "latex" ? "Before \\section{Inserted heading}" : "Before # Inserted heading",
  link: format => format === "org" ? `Before [[${url}][AFTER]]` : format === "typst" ? `Before #link("${url}")[AFTER]` : format === "latex" ? `Before \\href{${url}}{AFTER}` : `Before [AFTER](${url})`,
  table: format => format === "org"
    ? "Before | Header 1 | Header 2 | Header 3 |\n|---+---+---|\n| Cell 2,1 | Cell 2,2 | Cell 2,3 |\n| Cell 3,1 | Cell 3,2 | Cell 3,3 |"
    : format === "typst" ? "Before #table(columns: 3,\n  table.header([Header 1], [Header 2], [Header 3]),\n  [Cell 2,1],\n  [Cell 2,2],\n  [Cell 2,3],\n  [Cell 3,1],\n  [Cell 3,2],\n  [Cell 3,3]\n)"
    : format === "latex" ? "Before \\begin{table}[htbp]\n\\centering\n\\begin{tabular}{ccc}\n\\toprule\nHeader 1 & Header 2 & Header 3 \\\\\nCell 2,1 & Cell 2,2 & Cell 2,3 \\\\\nCell 3,1 & Cell 3,2 & Cell 3,3 \\\\\n\\bottomrule\n\\end{tabular}\n\\end{table}"
    : "Before | Header 1 | Header 2 | Header 3 |\n| --- | --- | --- |\n| Cell 2,1 | Cell 2,2 | Cell 2,3 |\n| Cell 3,1 | Cell 3,2 | Cell 3,3 |",
};
const rows = [];
for (const format of formats) for (const kind of ["heading", "link", "table"]) {
  const body = inserted[kind](format);
  const expected = kind === "link" ? body : body.replace("Before ", "Before \n\n");
  const preamble = format === "latex" && kind === "table"
    ? text => text.replace("\\begin{document}", "\\usepackage{booktabs}\n\\begin{document}")
    : format === "quarto" && kind === "heading"
      ? text => text.replace("---\n", "---\nnumber-sections: true\n") : undefined;
  rows.push({ id: `insert-menu-${kind}-${format}`, format, body: "Before AFTER", expected, preamble, run: action[kind] });
  rows.push({ id: `insert-menu-${kind}-undo-${format}`, format, body: "Before AFTER", expected: "Before AFTER", async run(env) { await action[kind](env); await env.key("Control+z"); await env.wait(300); } });
}
rows.push({ id: "insert-menu-html", format: "html", body: "Before AFTER", expected: "Before AFTER", async run({ page }) {
  await page.locator('[data-menubar="insert"]').click();
  const heading = page.locator('[data-scope="menu"][data-part="item"][data-value="heading"]:visible');
  await heading.waitFor({ timeout: 3000 });
  if (await heading.getAttribute("data-disabled") === null) throw Error("HTML Insert heading unexpectedly enabled");
  await page.keyboard.press("Escape");
} });
export default rows;
