import assert from "node:assert/strict";

const original = ["Region", "Count", "North", "124", "South", "124"];
function table(format, cells) {
  const rows = [cells.slice(0, 2), cells.slice(2, 4), cells.slice(4)];
  if (format === "html") {
    const row = (pair, tag) => "<tr>" + pair.map(text => `<${tag}>${text}</${tag}>`).join("") + "</tr>";
    return "<table><thead>" + row(rows[0], "th") + "</thead><tbody>" +
      rows.slice(1).map(pair => row(pair, "td")).join("") + "</tbody></table>";
  }
  if (format === "typst") return "#table(columns: 2, " + cells.map(t => "[" + t + "]").join(", ") + ")";
  if (format === "latex") return "\\begin{tabular}{lr}\n" +
    rows.map(pair => pair.join(" & ")).join(" \\\\\n") + "\n\\end{tabular}";
  const lines = rows.map(pair => "| " + pair.join(" | ") + " |");
  lines.splice(1, 0, "| --- | ---: |");
  return lines.join("\n");
}

const cases = [];
for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const withCell = (index, value) => original.map((text, i) => i === index ? value : text);
  function add(id, index, value, run, { native = value, start = original, mark } = {}) {
    const visible = withCell(index, value);
    // Legacy Quarto puts the caret after both spaces of an empty pipe cell.
    // Filling it preserves those spaces before the text and none after it.
    const empty = process.env.UX_Q2 !== "1" && format === "quarto" && ["clear-retype", "fill-empty"].includes(id);
    const expected = table(format, withCell(index, native));
    cases.push({
      id: "table-" + id, format, body: table(format, start), expected: empty ? expected.replace("| " + native + " |", "|  " + native + "|") : expected, run,
      async check({ paper, preview, wait }) {
        // Check the whole grid. Identical numbers in two different rows make
        // writing to the first matching cell a particularly easy mistake.
        for (const pane of [paper, preview]) {
          const cells = pane.locator("table").first().locator("th,td");
          let actual;
          for (let n = 0; n < 25; n++) {
            actual = (await cells.allTextContents()).map(t => t.trim());
            if (JSON.stringify(actual) === JSON.stringify(visible)) break;
            await wait(100);
          }
          assert.deepEqual(actual, visible, pane === paper ? "Visual grid" : "Preview grid");
          // Formatting alone leaves the grid text unchanged while Preview refreshes.
          if (mark) await cells.nth(index).locator(mark).first().waitFor({ state: "visible", timeout: 3500 });
        }
      },
    });
  }
  add("header", 0, "Area", async ({ select, type }) => { await select("Region"); await type("Area"); });
  add("insert-middle", 2, "North", async ({ select, type }) => {
    await select("Nrth", 1, 1); await type("o");
  }, { start: withCell(2, "Nrth") });
  add("second-duplicate", 5, "302", async ({ select, type }) => {
    await select("124", 0, 3, 1); await type("302");
  });
  add("reverse-selection", 4, "SOUTH", async ({ select, type }) => {
    await select("South", 5, 1); await type("OUTH");
  });
  add("decimal", 3, "124.5", async ({ select, type }) => {
    await select("124", 3, 3); await type(".5");
  });
  add("clear", 2, "", async ({ select, key }) => { await select("North"); await key("Backspace"); });
  add("clear-retype", 2, "East", async ({ select, key, wait, type }) => {
    await select("North"); await key("Delete"); await wait(650); await type("East");
  });
  add("fill-empty", 2, "West", async ({ paper, type }) => {
    await paper.locator("table").first().locator("td,th").nth(2).click(); await type("West");
  }, { start: withCell(2, "") });
  add("tab-edit", 3, "6124", async ({ select, key, type }) => {
    await select("North", 2, 2); await key("Tab"); await type("6");
  });
  add("tab-next-row", 4, "Far South", async ({ select, key, type }) => {
    await select("124", 2, 2); await key("Tab"); await type("Far ");
  });
  add("backtab-edit", 4, "Far South", async ({ select, key, type }) => {
    await select("124", 1, 1, 1); await key("Shift+Tab"); await type("Far ");
  });
  add("backspace-at-start", 4, "South", async ({ select, key }) => {
    await select("South", 0, 0); await key("Backspace");
  });
  add("delete-at-end", 2, "North", async ({ select, key }) => {
    await select("North", 5, 5); await key("Delete");
  });
  add("undo-replace", 2, "North", async ({ select, page, key, wait }) => {
    await select("North"); await page.keyboard.insertText("West"); await wait(500); await key("Control+z");
  });
  const [punctuation, encoded] = ({
    html: ["&", "&amp;"], latex: ["&", "\\&"], typst: ["]", "\\]"],
    markdown: ["|", "\\|"], quarto: ["|", "\\|"],
  })[format];
  add("literal-delimiter", 2, "No" + punctuation + "rth", async ({ select, type }) => {
    await select("North", 2, 2); await type(punctuation);
  }, { native: "No" + encoded + "rth" });
  const bold = { latex: "\\textbf{North}", typst: "*North*", html: "<strong>North</strong>" }[format] ?? "**North**";
  add("bold", 2, "North", async ({ select, button }) => {
    await select("North"); await button("Bold");
  }, { native: bold, mark: "strong,b,.ltx_font_bold" });
  add("edit-bold", 2, "Northern", async ({ select, type }) => {
    await select("North", 4, 5); await type("hern");
  }, { native: bold.replace("North", "Northern"), start: withCell(2, bold), mark: "strong,b,.ltx_font_bold" });
}
export default cases;
