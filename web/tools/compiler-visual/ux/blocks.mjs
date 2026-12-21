import assert from "node:assert/strict";

const cases = [];
for (const format of ["markdown", "quarto", "typst", "latex", "html"]) {
  const html = format === "html", tex = format === "latex", typ = format === "typst";
  const wrap = (tag, s) => "<" + tag + ">" + s + "</" + tag + ">";
  const p = text => html ? wrap("p", text) : text;
  const join = (...parts) => parts.join(html ? "" : "\n\n");
  const title = (n, text) => html ? wrap("h" + n, text)
    : tex ? "\\" + "sub".repeat(n - 1) + "section{" + text + "}"
    : (typ ? "=" : "#").repeat(n) + " " + text;
  const quote = text => html ? wrap("blockquote", p(text)) : tex ? "\\begin{quote}\n" + text + "\n\\end{quote}"
    : typ ? "#quote(block: true)[" + text + "]" : "> " + text;
  function list(ordered, ...rows) {
    if (html) return wrap(ordered ? "ol" : "ul", rows.map(s => wrap("li", s)).join(""));
    const env = ordered ? "enumerate" : "itemize";
    if (tex) return "\\begin{" + env + "}\n" + rows.map(s => "\\item " + s).join("\n") + "\n\\end{" + env + "}";
    return rows.map((s, i) => (!ordered ? "- " : typ ? "+ " : (i + 1) + ". ") + s).join("\n");
  }
  const bullets = (...rows) => list(false, ...rows);
  const nested = html ? bullets("Alpha" + bullets("Beta"))
    : tex ? bullets("Alpha\n" + bullets("Beta")) : "- Alpha\n  - Beta";
  const two = bullets("Alpha", "Beta");
  const para = p("Alpha"), pair = join(para, p("Beta"));
  const checkRows = (...rows) => async ({ paper, q2 }) => {
    const nodes = paper.locator(format === "quarto" && !q2 ? 'p[data-kind="item"]' : "li");
    await nodes.nth(rows.length - 1).waitFor({ timeout: 3000 });
    // LaTeXML emits an explicit number inside each ordered list item.
    const ordered = tex && await paper.locator("ol li").count() === rows.length;
    assert.deepEqual((await nodes.allTextContents()).map((s, i) => {
      const text = s.trim();
      return ordered && text.startsWith((i + 1) + ". ") ? text.slice(text.indexOf(".") + 1).trim() : text;
    }), rows);
  };
  const shows = (selector, text) => async ({ paper }) => {
    await paper.locator(selector).filter({ hasText: text }).first().waitFor({ timeout: 3000 });
  };
  function add(id, body, expected, text, pos, steps, check) {
    cases.push({ id: "block-" + id, format, body, expected, check,
      async run({ select, button, key, heading, type, wait }) {
        if (pos === "all") await select(text);
        else await select(text, pos, pos);
        for (const step of steps) {
          if (typeof step === "number") await wait(step);
          else if (step.startsWith("+")) await type(step.slice(1));
          else if (step.endsWith(" list")) await button(step);
          else if (/^h[1-6]$|^paragraph$/.test(step)) await heading(step);
          else await key(step);
        }
      },
    });
  }
  add("split", p("AlphaBeta"), pair, "AlphaBeta", 5, ["Enter"], shows("p", /^Beta$/));
  add("backspace-join", pair, p("AlphaBeta"), "Beta", 0, ["Backspace"], shows("p", "AlphaBeta"));
  add("delete-join", pair, p("AlphaBeta"), "Alpha", 5, ["Delete"], shows("p", "AlphaBeta"));
  add("remove-empty", para, p("AlphaX"), "Alpha", 5, ["Enter", 500, "Backspace", "+X"], shows("p", "AlphaX"));
  add("heading", para, title(2, "Alpha"), "Alpha", "all", ["h2"], shows("h2,h3", "Alpha"));
  add("change-level", title(2, "Alpha"), title(1, "Alpha"), "Alpha", 2, ["h1"], shows("h1,h2", "Alpha"));
  if (typ) {
    const numbered = '#set heading(numbering: "1.")\n\n= Alpha <target>\n\nSee @target.';
    add("numbered-heading-text", numbered, numbered.replace("Alpha", "Beta"), "Alpha", "all",
      ["+Beta"], async ({ paper }) => {
        await paper.locator("h2 [data-editable]").filter({ hasText: /^Beta$/ }).waitFor();
        await paper.locator("h2 [data-locked]").filter({ hasText: /^1\.$/ }).waitFor();
      });
  }
  add("heading-prose", title(1, "Alpha"), para, "Alpha", 2, ["paragraph"], shows("p", "Alpha"));
  add("after-heading", title(1, "Alpha"), join(title(1, "Alpha"), p("Beta")),
    "Alpha", 5, ["Enter", "+Beta"], shows("p", "Beta"));
  add("new-heading", para, join(para, title(2, "Beta")), "Alpha", 5, ["Enter", "h2", "+Beta"], shows("h2,h3", "Beta"));
  add("bullet", para, bullets("Alpha"), "Alpha", 2, ["Bulleted list"], checkRows("Alpha"));
  add("new-bullet", para, join(para, bullets("Beta")), "Alpha", 5, ["Enter", "Bulleted list", "+Beta"], checkRows("Beta"));
  add("bullet-middle", two, bullets("Alpha", "Mid", "Beta"), "Alpha", 5,
    ["Enter", "+Mid"], checkRows("Alpha", "Mid", "Beta"));
  add("split-bullet", bullets("AlphaBeta"), two, "AlphaBeta", 5, ["Enter"], checkRows("Alpha", "Beta"));
  add("leave-list", two, join(two, p("Gamma")), "Beta", 4, ["Enter", "Enter", "+Gamma"], async ctx => {
    await checkRows("Alpha", "Beta")(ctx);
    await shows("p", "Gamma")(ctx);
  });
  add("rejoin-list", two, bullets("AlphaX", "Beta"), "Alpha", 5,
    ["Enter", "Backspace", 400, "Backspace", "+X"], checkRows("AlphaX", "Beta"));
  add("indent", two, nested, "Beta", 0, ["Tab"], shows('li li, p[data-kind="item"]', "Beta"));
  add("outdent", nested, two, "Beta", 0, ["Shift+Tab"], checkRows("Alpha", "Beta"));
  add("numbered", para, list(true, "Alpha"), "Alpha", 2, ["Numbered list"], checkRows("Alpha"));
  add("continue-numbered", list(true, "Alpha", "Beta"), list(true, "Alpha", "Beta", "Gamma"), "Beta", 4,
    ["Enter", "+Gamma"], checkRows("Alpha", "Beta", "Gamma"));
  add("convert-bullet", bullets("Alpha"), list(true, "Alpha"), "Alpha", 2,
    ["Numbered list"], ctx => shows(format === "quarto" && !ctx.q2 ? 'p[data-kind="item"]' : "ol li", "Alpha")(ctx));
  add("unwrap-bullet", bullets("Alpha"), para, "Alpha", 2, ["Bulleted list"], async ({ paper }) => {
    assert.equal(await paper.locator('li,p[data-kind="item"]').count(), 0);
  });
  add("edit-quote", quote("Alpha"), quote("AlXpha"), "Alpha", 2, ["+X"], shows("p,blockquote", "AlXpha"));
}

export default cases;
