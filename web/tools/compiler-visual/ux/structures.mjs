import assert from "node:assert/strict";

const cases = [];
export default cases;

const formats = ["typst", "latex", "markdown", "html", "quarto"];
const caption = "Inventory by area.";
const rows = [
  ["Area", "Count"],
  ["North", "124"],
  ["South", "124"],
];
const updatedRows = [rows[0], rows[1], ["South", "302"]];
const para = (format, text) => format === "html" ? `<p>${text}</p>` : text;
const join = (format, blocks) => blocks.join(format === "html" ? "\n" : "\n\n");

function inventory(format, entries, title = caption) {
  if (format === "typst") {
    const cells = entries.flat().map(text => `[${text}]`).join(", ");
    return `#figure(table(columns: 2, ${cells}), caption: "${title}")`;
  }
  if (format === "latex") {
    const body = entries.map(row => row.join(" & ")).join(" \\\\\n");
    return `\\begin{table}[h]
\\caption{${title}}
\\begin{tabular}{lr}
${body}
\\end{tabular}
\\end{table}`;
  }
  if (format === "html") {
    const row = (values, tag) => "<tr>" + values.map(value => `<${tag}>${value}</${tag}>`).join("") + "</tr>";
    return `<table><caption>${title}</caption><thead>${row(entries[0], "th")}</thead><tbody>${entries.slice(1).map(values => row(values, "td")).join("")}</tbody></table>`;
  }
  const lines = entries.map(row => "| " + row.join(" | ") + " |");
  lines.splice(1, 0, "| --- | ---: |");
  const grid = lines.join("\n");
  return format === "quarto" ? `${grid}\n\n: ${title}` : `${title}\n\n${grid}`;
}

function tableBody(format, entries, title) {
  return join(format, [
    para(format, "Before inventory."),
    inventory(format, entries, title),
    para(format, "After inventory."),
  ]);
}

async function checkTable({ paper, preview, wait }, expectedTitle, expectedRows) {
  for (const [name, pane] of [["Visual", paper], ["Preview", preview]]) {
    const cells = pane.locator("table").first().locator("td,th");
    let actual;
    const expected = expectedRows.flat();
    for (let attempt = 0; attempt < 25; attempt++) {
      actual = (await cells.allTextContents()).map(text => text.trim());
      if (JSON.stringify(actual) === JSON.stringify(expected)) break;
      await wait(100);
    }
    assert.deepEqual(actual, expected, name + " table cells");
    for (const text of ["Before inventory.", expectedTitle, "After inventory."]) {
      await pane.getByText(text).first().waitFor({ state: "visible" });
    }
  }
}

async function viewportRatio(locator) {
  await locator.waitFor({ state: "visible", timeout: 12000 });
  return locator.evaluate(element => new Promise(resolve => {
    const observer = new IntersectionObserver(([entry]) => {
      observer.disconnect();
      resolve(entry.intersectionRatio);
    });
    observer.observe(element);
  }));
}

for (const format of formats) {
  const paragraphs = Array.from({ length: 240 }, (_, index) =>
    para(format, `Section ${index + 1}. These paragraphs supply enough text for both panes to scroll.`));
  cases.push({
    id: "structure-long-open",
    format,
    body: join(format, paragraphs),
    async run({ paper, preview }) {
      for (const [name, pane] of [["Visual", paper], ["Preview", preview]]) {
        const first = pane.getByText("Start sentinel.", { exact: true });
        const last = pane.getByText("End sentinel.", { exact: true });
        assert.ok(await viewportRatio(first) >= 0.5, name + " opened below the first paragraph");
        assert.equal(await viewportRatio(last), 0, name + " ended within the starting viewport");
      }
    },
  });

  cases.push({
    id: "structure-table-caption-cell",
    format,
    body: tableBody(format, rows),
    expected: tableBody(format, updatedRows),
    async run({ select, type }) {
      await select("124", 0, 3, 1);
      await type("302");
    },
    check: ctx => checkTable(ctx, caption, updatedRows),
  });
}

const revisedTitle = "Inventory by region.";
for (const format of ["latex", "quarto", "markdown", "html"]) {
  cases.push({
    id: "structure-table-caption-text",
    format,
    body: tableBody(format, rows),
    expected: tableBody(format, rows, revisedTitle),
    async run({ select, type }) {
      await select(caption, "Inventory by ".length, caption.length - 1);
      await type("region");
    },
    async check(ctx) {
      await checkTable(ctx, revisedTitle, rows);
      for (const pane of [ctx.paper, ctx.preview]) {
        await pane.getByText(caption).waitFor({ state: "detached" });
      }
    },
  });
}

const rankingRows = [["Rank", "Name"], ["1", "Ada"]];
const ranking = title => `#figure(caption: "${title}", table(columns: 2, [Rank], [Name], [1], [Ada]))`;
const rankingsBody = title => join("typst", ["Before inventory.", ranking(title), "After inventory."]);
cases.push({
  id: "structure-typst-table-caption-source",
  format: "typst",
  body: rankingsBody("Rankings"),
  expected: rankingsBody("Final rankings"),
  async run({ paper, page }) {
    await paper.locator('figcaption [data-source-object="typst-figure"] button').click();
    const dialog = page.locator("dialog.pmv2-source-overlay[open]");
    const field = dialog.locator("textarea");
    assert.equal(await field.inputValue(), ranking("Rankings"), "Overlay should open the whole table figure");
    await field.fill(ranking("Final rankings"));
    await dialog.locator('[data-pmv2-object="apply"]').click();
    await dialog.waitFor({ state: "hidden" });
  },
  check: ctx => checkTable(ctx, "Final rankings", rankingRows),
});

// Reduced from Java-coures-report-11.typ.
const numberedHeading = heading => `#set heading(numbering: "一、")\n\n= ${heading}`;
cases.push({
  id: "structure-typst-chinese-heading",
  format: "typst",
  body: numberedHeading("实验环境"),
  expected: numberedHeading("实验方法"),
  async run({ paper, select, page }) {
    await paper.locator("h1,h2,h3").filter({ hasText: /一、\s*实验环境/u }).waitFor();
    await select("环境");
    await page.keyboard.insertText("方法");
  },
  async check({ paper, preview }) {
    for (const pane of [paper, preview]) {
      await pane.locator("h1,h2,h3").filter({ hasText: /一、\s*实验方法/u })
        .waitFor({ state: "visible", timeout: 9000 });
    }
  },
});
