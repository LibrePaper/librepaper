// Plain-text editing probes. The runner compares the entire saved document,
// while these checks independently look for the visible result in both panes.
const cases = [];
for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const paragraph = text => format === "html" ? "<p>" + text + "</p>" : text;
  const body = text => text.split("\n\n").map(paragraph).join(format === "html" ? "" : "\n\n");
  function add(id, initial, result, run, visible = result) {
    cases.push({
      id: "prose-" + id, format, body: body(initial), expected: body(result), run,
      async check({ paper, preview }) {
        for (const pane of [paper, preview]) {
          for (const text of visible.split("\n\n")) {
            await pane.getByText(text, { exact: false }).first().waitFor({ timeout: 4500 });
          }
        }
      },
    });
  }
  const line = "Early spring winds.";
  const write = (text, start, end, value) => async ({ select, type }) => {
    await select(text, start, end);
    await type(value);
  };
  add("prepend", line, "Very " + line, write(line, 0, 0, "Very "));
  add("append", line, line + " More.", write(line, line.length, line.length, " More."));
  add("replace-backwards", line, "Early autumn winds.", write("spring", 6, 0, "autumn"));
  add("replacement-shares-suffix", "Weaving algebraic patterns continues.",
    "Weaving symbolic calculations continues.", write("algebraic patterns", 0, 18, "symbolic calculations"));
  add("replacement-shares-adjacent-space", "Results. Type here.",
    "Results. Enter here.", write(". Type", 0, 6, ". Enter"));
  add("overwrite-paragraph", line, "New report.", write(line, 0, line.length, "New report."));
  add("second-occurrence", "Red rose. Red rose.", "Red rose. Blue rose.", async ({ select, type }) => {
    await select("Red", 0, 3, 1);
    await type("Blue");
  });
  add("backspace-space", line, "Earlyspring winds.", async ({ select, key }) => {
    await select("spring", 0, 0);
    await key("Backspace");
  });
  add("forward-delete", line, "Early spring wind.", async ({ select, key }) => {
    await select("winds", 4, 4);
    await key("Delete");
  });
  add("delete-selection", line, "Early winds.", async ({ select, key }) => {
    await select("spring ");
    await key("Backspace");
  });
  add("shift-left", line, "Early spring winds!", async ({ select, key, type }) => {
    await select("winds", 1, 1);
    await key("End");
    await key("Shift+ArrowLeft");
    await type("!");
  });
  add("home-arrow", line, "early spring winds.", async ({ select, key, type }) => {
    await select("spring", 2, 2);
    await key("Home");
    await key("Shift+ArrowRight");
    await type("e");
  });
  add("accented", line, "Early café winds.", write("spring", 0, 6, "café"));
  add("cjk", line, "Early 春風 winds.", write("spring", 0, 6, "春風"));
  add("emoji", line, "Early 🌊 winds.", write("spring", 0, 6, "🌊"));
  add("combining-backspace", line, "Early winds.", async ({ select, page, key }) => {
    await select("spring ", 0, 7);
    await page.keyboard.insertText("e\u0301");
    await key("Backspace");
  });
  add("currency", "Costs 20.", format === "html" ? "Costs $20." : "Costs \\$20.",
    write("20", 0, 0, "$"), "Costs $20.");
  const amp = { markdown: "\\&", typst: "&", quarto: "&", latex: "\\&", html: "&amp;" };
  add("ampersand", "Rain and wind.", "Rain " + amp[format] + " wind.",
    write("and", 0, 3, "&"), "Rain & wind.");
  add("pause-resume", line, "Early spring sea winds.", async ({ select, type, wait }) => {
    await select("winds", 0, 0);
    await type("se");
    await wait(1000);
    await type("a ");
  });
  add("undo-redo", line, "Early spring windX s.", async ({ select, type, key, wait, paper }) => {
    await select("winds", 4, 4);
    await type("X");
    await wait(400);
    await key("Control+z");
    await paper.getByText(line, { exact: false }).first().waitFor({ timeout: 3000 });
    await key("Control+Shift+z");
    await wait(600);
    await type(" ");
  });
  // Use the browser's paste event with a local payload so concurrent cases
  // never overwrite the user's clipboard or each other's data.
  for (const value of ["autumn", "autumn\n\nSoft"]) {
    add(value.includes("\n") ? "paste-paragraphs" : "paste-word", line,
      "Early " + value + " winds.", async ({ select, paper }) => {
        await select("spring");
        await paper.evaluate((element, value) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", value);
          element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        }, value);
      });
  }
  add("across-paragraphs", "Quiet sea.\n\nStrong wind.", "Quiet wind.", async ({ paper, key }) => {
    await paper.evaluate(element => {
      element.focus();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let first;
      for (let node; (node = walker.nextNode());) {
        if (node.data.includes("sea.")) first = node;
        if (first && node.data.includes("wind.")) {
          window.getSelection().setBaseAndExtent(first, first.data.indexOf("sea."), node, node.data.indexOf("wind."));
          return;
        }
      }
      throw Error("Cannot find cross-paragraph selection endpoints");
    });
    await key("Backspace");
  });
  add("mode-roundtrip", line, "Early spring breezes.", async ({ page, paper, select, type }) => {
    const mode = id => page.locator('.editor-mode-picker button[data-mode="' + id + '"]:visible');
    await mode("source").click();
    await page.locator(".cm-content:visible").first().waitFor();
    await mode("visual").click();
    await paper.getByText(line, { exact: false }).first().waitFor();
    await select("winds");
    await type("breezes");
  });
}
export default cases;
