// Deployed Visual toolbar coverage for compiler-backed inline formatting.
// The parent UX runner registers this matrix explicitly; keeping it separate
// makes the three newly restored actions easy to audit without changing the
// default workflow inventory.
const formats = ["markdown", "quarto", "typst", "latex", "html", "org"];
const body = "Alpha beta omega.";

const wrappers = {
  underline: {
    markdown: ["<u>", "</u>"], quarto: ["<u>", "</u>"], typst: ["#underline[", "]"],
    latex: ["\\underline{", "}"], html: ["<u>", "</u>"], org: ["_", "_"],
  },
  inlineCode: {
    markdown: ["`", "`"], quarto: ["`", "`"], typst: ["`", "`"],
    latex: ["\\texttt{", "}"], html: ["<code>", "</code>"], org: ["~", "~"],
  },
  inlineMath: {
    markdown: ["$", "$"], quarto: ["$", "$"], typst: ["$", "$"],
    latex: ["\\(", "\\)"], org: ["$", "$"],
  },
};

const labels = { underline: "Underline", inlineCode: "Inline code", inlineMath: "Inline equation" };
const rows = [];
for (const [action, byFormat] of Object.entries(wrappers)) {
  for (const format of formats) {
    const pair = byFormat[format];
    if (!pair) continue;
    rows.push({
      id: `toolbar-${action}-${format}`,
      format,
      body,
      expected: body.replace("beta", pair[0] + "beta" + pair[1]),
      async run(env) {
        await env.select("beta");
        await env.button(labels[action]);
      },
    });
  }
}

export default rows;
