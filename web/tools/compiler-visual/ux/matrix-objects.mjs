import assert from "node:assert/strict";
import parity from "./parity.mjs";

const cases = [];
export default cases;

const display = '[data-rich="block"][data-equation], .pmv2-rendered-display';
const firstTarget = "https://example.org/archive";
const secondTarget = "https://example.org/current";
const rejectedTarget = "https://example.org/draft";

async function writable({ page, paper }) {
  await paper.and(page.locator(':not([aria-readonly="true"])'))
    .waitFor({ state: "visible", timeout: 9000 });
}

async function overlay(ctx, control, before, after, action = "apply") {
  const { page } = ctx;
  await control.click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  const field = dialog.locator("textarea");
  assert.equal(await field.inputValue({ timeout: 2000 }), before);
  await field.fill(after);
  await dialog.locator(`[data-pmv2-object="${action}"]`).click();
  await dialog.waitFor({ state: "hidden", timeout: 2000 });
  await writable(ctx);
}

async function replace({ select, type }, before, after, occurrence = 0) {
  await select(before, 0, before.length, occurrence);
  await type(after);
}

function grid(format, north, south, region = "South") {
  if (format === "html") {
    return "<table><thead><tr><th>Region</th><th>Count</th></tr></thead><tbody>" +
      `<tr><td>North</td><td>${north}</td></tr><tr><td>${region}</td><td>${south}</td></tr></tbody></table>`;
  }
  if (format === "latex") {
    const rows = ["Region & Count", `North & ${north}`, `${region} & ${south}`];
    return ["\\begin{tabular}{lr}", rows.join(" \\\\" + "\n"), "\\end{tabular}"].join("\n");
  }
  if (format === "typst") {
    return `#table(columns: 2, [Region], [Count], [North], [${north}], [${region}], [${south}])`;
  }
  return `| Region | Count |\n| --- | ---: |\n| North | ${north} |\n| ${region} | ${south} |`;
}

for (const format of ["markdown", "quarto", "latex", "typst", "html"]) {
  const html = format === "html";
  const paragraph = text => html ? `<p>${text}</p>` : text;
  const document = (...parts) => parts.join(html ? "" : "\n\n");
  const equation = variable => {
    if (html) return `<math display="block"><mi>${variable}</mi></math>`;
    if (format === "typst") return `$ ${variable} $`;
    if (format === "latex") return `\\begin{equation}\n${variable}\n\\end{equation}`;
    return `$$\n${variable}\n$$`;
  };
  const link = (target, label = "Field notes") => {
    if (html) return `<a href="${target}">${label}</a>`;
    if (format === "typst") return `#link("${target}")[${label}]`;
    if (format === "latex") return `\\href{${target}}{${label}}`;
    return `[${label}](${target})`;
  };
  const add = (id, body, expected, run, check) =>
    cases.push({ id, format, body, expected, run, check });
  const math = (ctx, index, from, to, action) =>
    overlay(ctx, ctx.paper.locator(display).nth(index), equation(from), equation(to), action);
  const table = (...args) => grid(format, ...args);
  const code = parity.find(test => test.format === format && test.id === "parity-code-source");
  async function editCode(ctx) {
    await code.run(ctx);
    await ctx.paper.locator("pre").filter({ hasText: "second := 9" })
      .waitFor({ state: "visible", timeout: 9000 });
    await writable(ctx);
    await code.check(ctx);
  }

  if (format !== "latex") {
    const source = (variable, report) => document(paragraph("Compare both sample sizes."), equation("n"),
      paragraph("The second sample has size"), equation(variable), paragraph(`Report the ${report}.`));
    add("workflow-03-math", source("n", "estimate"), source("k", "interval"), async ctx => {
      await math(ctx, 1, "n", "k");
      await replace(ctx, "estimate", "interval");
    });
  }

  if (!html) {
    add("workflow-04-table", table("124", "124"), table("124", "302", "Far South"), async ctx => {
      await replace(ctx, "124", "302", 1);
      await ctx.select("302", 1, 1);
      await ctx.key("Shift+Tab");
      await ctx.type("Far ");
    });
  }

  if (format !== "markdown") {
    const source = (block, noun) => document(paragraph("Run the example."), block, paragraph(`Check the ${noun}.`));
    add("workflow-07-programmer", source(code.body, "result"), source(code.expected, "output"), async ctx => {
      await editCode(ctx);
      await replace(ctx, "result", "output");
    }, code.check);
  }

  const report = (heading, number) => document(paragraph(`${heading} metrics.`), table("124", number));
  add("journey-revise-sampling-count", report("Preliminary", "124"), report("Confirmed", "138"), async ctx => {
    await replace(ctx, "124", "138", 1);
    await replace(ctx, "Preliminary", "Confirmed");
  });

  const variables = (first, second, noun) => document(equation(first), paragraph(`Compare the ${noun}.`), equation(second));
  add("journey-distinguish-matching-equations", variables("n", "n", "formulas"), variables("m", "k", "variables"), async ctx => {
    await math(ctx, 1, "n", "k");
    await math(ctx, 0, "n", "m");
    await replace(ctx, "formulas", "variables");
  });

  const handbook = (verb, target, label) => paragraph(`${verb} ${link(firstTarget)} and ${link(target, label)}.`);
  const linkControl = ctx => ctx.paper.locator(".pmv2-link-source").nth(1);
  add("journey-update-reference-destination", handbook("Compare", firstTarget, "Field notes"),
    handbook("Consult", secondTarget, "Field guide"), async ctx => {
      await overlay(ctx, linkControl(ctx), link(firstTarget), link(secondTarget, "Field guide"));
      await ctx.paper.getByText("Field guide", { exact: true })
        .waitFor({ state: "visible", timeout: 9000 });
      await writable(ctx);
      await replace(ctx, "Compare", "Consult");
    }, async ({ preview }) => {
      await preview.getByRole("link", { name: "Field guide", exact: true })
        .and(preview.locator(`a[href="${secondTarget}"]`)).waitFor({ state: "visible", timeout: 9000 });
    });

  const covers = verb => handbook(verb, firstTarget, "Field notes");
  add("journey-cancel-link-draft", covers("Compare"), covers("Consult"), async ctx => {
    await overlay(ctx, linkControl(ctx), link(firstTarget), link(rejectedTarget), "cancel");
    await replace(ctx, "Compare", "Consult");
  });

  const methods = (block, variable, phrase) => document(block, paragraph(`Use the ${phrase}.`), equation(variable));
  add("journey-align-code-and-notation", methods(code.body, "n", "sample count"),
    methods(code.expected, "k", "group count"), async ctx => {
      await editCode(ctx);
      await math(ctx, 0, "n", "k");
      await replace(ctx, "sample count", "group count");
    }, code.check);
}
