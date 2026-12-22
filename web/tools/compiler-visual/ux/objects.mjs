import assert from "node:assert/strict";

const cases = [];
export default cases;
const math = paper => paper.locator("[data-rich]");
const dialog = page => page.locator("dialog.pmv2-source-overlay[open]");
const field = page => dialog(page).locator("textarea");
async function open(page, atom, expected) {
  await atom.click();
  assert.equal(await field(page).inputValue({ timeout: 1800 }), expected, "wrong overlay range");
}
async function submit(page, action, value) {
  if (value != null) await field(page).fill(value);
  await dialog(page).locator("[data-pmv2-object=" + action + "]").click();
  await dialog(page).waitFor({ state: "hidden", timeout: 2000 });
}
function rendered(digit, index = 0) {
  return async ({ paper }) => {
    const drawing = math(paper).nth(index);
    await drawing.waitFor({ state: "visible" });
    assert.ok(await drawing.evaluate(el => el.clientHeight >= el.scrollHeight || el.clientHeight === 0),
      "formula overflows vertically");
    // Look inside the compiler or KaTeX shadow root for a typeset number.
    await drawing.locator("math mn").filter({ hasText: digit }).first().waitFor({ state: "attached", timeout: 3000 });
  };
}

for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const html = format === "html";
  const para = text => html ? "<p>" + text + "</p>" : text;
  const gap = html ? "" : "\n\n";
  const equation = (n, inline) => html
    ? '<math display="' + (inline ? "inline" : "block") + '"><mi>x</mi><mo>+</mo><mn>' + n + '</mn></math>'
    : inline ? "$x+" + n + "$"
      : format === "typst" ? "$ x+" + n + " $"
        : format === "latex" ? "\\[\nx+" + n + "\n\\]" : "$$\nx+" + n + "\n$$";
  const add = (id, body, expected, run, check) => cases.push({ id, format, body, expected, run, check });
  const display = equation(7, false);
  const revised = equation(9, false);
  const edit = (from, to, index = 0) => async ({ page, paper }) => {
    await open(page, math(paper).nth(index), from);
    await submit(page, "apply", to);
  };
  const line = raw => para("Compare " + raw + " now.");
  const inline = equation(7, true);
  const other = equation(9, true);
  add("equation-display-edit", display, revised, edit(display, revised), rendered("9"));
  add("equation-inline-edit", line(inline), line(other), edit(inline, other), rendered("9"));
  add("equation-prose-before", line(inline), para("Test " + inline + " now."),
    async ({ select, type }) => { await select("Compare"); await type("Test"); }, rendered("7"));
  add("equation-prose-after", line(inline), para("Compare " + inline + " later."),
    async ({ select, type }) => { await select("now"); await type("later"); }, rendered("7"));

  const lead = para("Earlier.") + gap;
  const tail = gap + para("Later.");
  add("equation-cut-paste", lead + display + tail, source => {
    // Allow different legal paragraph separators when moving the drawing.
    const start = source.indexOf(display);
    return source.indexOf("Earlier.") < source.indexOf("Later.") && source.indexOf("Later.") < start &&
      start < source.indexOf("End sentinel.") && start === source.lastIndexOf(display);
  }, async ({ paper, key, select }) => {
    await math(paper).first().evaluate(el => {
      el.closest("[contenteditable=true]").focus();
      const range = document.createRange();
      range.selectNode(el);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await key("Control+x");
    await select("Later.", 6, 6);
    await key("Enter");
    await key("Control+v");
  }, rendered("7"));
  if (html) continue;

  add("equation-delete", lead + display + tail, lead + tail,
    async ({ page, paper }) => {
      await open(page, math(paper).first(), display);
      await submit(page, "delete");
    }, async ({ paper }) => math(paper).first().waitFor({ state: "detached" }));
  add("equation-inline-delete", line(inline), line(""), async ({ page, paper }) => {
    await open(page, math(paper).first(), inline);
    await submit(page, "delete");
  });
  add("equation-cancel", display, display, async ({ page, paper }) => {
    await open(page, math(paper).first(), display);
    await submit(page, "cancel", revised);
  }, rendered("7"));
  add("equation-undo", display, display, async ctx => {
    await edit(display, revised)(ctx);
    await rendered("9")(ctx);
    await ctx.key("Control+z");
  }, rendered("7"));
  add("equation-repeat-second", line(inline + " and " + inline), line(inline + " and " + other),
    edit(inline, other, 1), async ctx => { await rendered("7")(ctx); await rendered("9", 1)(ctx); });
  add("equation-after-unicode", "Été 東京 " + inline + " here.", "Été 東京 " + other + " here.",
    edit(inline, other), rendered("9"));
  add("equation-inline-to-display", inline, revised, edit(inline, revised), rendered("9"));
  const inserted = format === "latex" ? "\\begin{equation}\nx\n\\end{equation}"
    : format === "typst" ? "$\nx\n$" : "$$\nx\n$$";
  const edited = inserted.replace("\nx\n", "\ny+9\n");
  for (const [action, before, target, after] of [
    ["start", "", "", "First paragraph."],
    ["middle", "First", "", " paragraph."],
    ["replace", "First ", "word", " here."],
    ["end", "First paragraph.", "", ""],
  ]) {
    const body = before + target + after;
    add("equation-insert-" + action, body, [before, edited, after].filter(Boolean).join(gap),
      async ({ page, select, button, type }) => {
        await select(body, before.length, before.length + target.length);
        await button("Display equation");
        assert.equal(await field(page).inputValue({ timeout: 2000 }), inserted);
        await type("y+9");
        await submit(page, "apply");
      }, rendered("9"));
  }
}

const lorem = "#lorem(10)";
const call = paper => paper.locator("[data-locked][data-jump]").filter({ hasText: "Lorem" });
function typst(id, body, expected, run, check) {
  cases.push({ id: "function-" + id, format: "typst", body, expected, run, check });
}
const generated = async ({ paper }) => call(paper).first().waitFor({ state: "visible", timeout: 3500 });
for (const [name, expression] of [["short", "#lorem(3)"], ["long", "#lorem(123)"], ["empty", "#lorem(0)"],
  ["calculation", "#calc.sqrt(81)"], ["nested", "#str(calc.sqrt(81))"]]) {
  typst("type-" + name, "Result: end", "Result: " + expression + "end",
    async ({ select, type }) => { await select("end", 0, 0); await type(expression); },
    async ({ paper }) => {
      const text = await paper.innerText();
      assert.ok(!text.includes(expression));
      if (name === "empty") assert.ok(text.includes("Result: end"));
      else if (name === "nested" || name === "calculation") {
        // innerText can include a line break for the source control. Check
        // the rendered spans directly, including the following prose.
        const line = await paper.locator("p").filter({ hasText: "Result:" }).evaluate(p =>
          [...p.querySelectorAll("[data-editable],[data-locked]")]
            .map(el => ({ text: el.textContent, top: el.getBoundingClientRect().top })));
        assert.equal(line.map(span => span.text).join(""), "Result: 9end");
        assert.ok(line.every(span => Math.abs(span.top - line[0].top) < 2), JSON.stringify(line));
      } else assert.ok(text.includes("Lorem"));
    });
}
for (const [name, action, input, result] of [
  ["shorten", "apply", "#lorem(3)", "#lorem(3)"],
  ["cancel", "cancel", "#lorem(3)", lorem],
  ["delete", "delete", null, ""],
  ["replace-with-prose", "apply", "literal", "literal"],
]) {
  typst(name, "Before " + lorem + " after.", "Before " + result + " after.", async ({ paper, page }) => {
    await open(page, call(paper).first(), lorem);
    await submit(page, action, input);
  }, async ({ paper }) => {
    if (!result || result === "literal") await call(paper).first().waitFor({ state: "detached" });
    else {
      const count = result === lorem ? 10 : 3;
      assert.equal((await call(paper).first().innerText()).trim().split(/\s+/).length, count);
    }
  });
}
typst("second-duplicate", lorem + "\n\nBetween.\n\n" + lorem, lorem + "\n\nBetween.\n\n#lorem(2)",
  async ({ paper, page }) => {
    await open(page, call(paper).nth(1), lorem);
    await submit(page, "apply", "#lorem(2)");
  });
for (const before of [true, false]) {
  typst(before ? "prefix" : "suffix", lorem, before ? "Study " + lorem : lorem + " done.",
    async ({ paper, type }) => {
      await call(paper).first().evaluate((el, before) => {
        el.closest("[contenteditable=true]").focus();
        const sel = window.getSelection();
        if (before) sel.collapse(el.parentNode, 0);
        else sel.collapse(el.parentNode, el.parentNode.childNodes.length);
      }, before);
      await type(before ? "Study " : " done.");
    }, generated);
}
typst("edit-argument", "#strong[Harbour]", "#strong[Coast]",
  async ({ select, type }) => { await select("Harbour"); await type("Coast"); });
for (const [id, body, expected, needle] of [
  ["macro-argument", "\\newcommand{\\region}[1]{\\textbf{#1}}\n\nThe \\region{Harbour} area.",
    "\\newcommand{\\region}[1]{\\textbf{#1}}\n\nThe \\region{Coast} area.", "Harbour"],
  ["macro-neighbor", "\\newcommand{\\region}{Canada}\n\nThe \\region{} area.",
    "\\newcommand{\\region}{Canada}\n\nThe \\region{} Coast.", "area"],
  ["macro-repeated-argument", "\\newcommand{\\echoed}[1]{#1 #1}\n\nThe \\echoed{Harbour} area.",
    "\\newcommand{\\echoed}[1]{#1 #1}\n\nThe \\echoed{Harbour} area.", "Harbour"],
]) {
  cases.push({ id, format: "latex", body, expected, run: async ({ select, type }) => {
    await select(needle);
    await type("Coast");
  } });
}

// Equal source strings in different scopes must render their own values.
for (const [format, body] of [
  ["typst", "#let greet() = [First origin]\n\n#greet()\n\nMiddle paragraph.\n\n#let greet() = [Second origin]\n\n#greet()"],
  ["latex", "\\newcommand{\\greet}{First origin}\n\n\\greet{}\n\nMiddle paragraph.\n\n\\renewcommand{\\greet}{Second origin}\n\n\\greet{}"],
]) {
  cases.push({ id: "duplicate-call-scopes", format, body, expected: body.replace("Middle", "Edited"),
    async run({ select, type }) {
      await select("Middle");
      await type("Edited");
    },
    async check({ paper, preview }) {
      for (const pane of [paper, preview]) {
        await pane.getByText("Edited paragraph.").first().waitFor({ state: "visible" });
        for (const value of ["First origin", "Second origin"]) {
          await pane.getByText(value).first().waitFor({ state: "visible" });
        }
      }
    },
  });
}
