import { readFileSync } from "node:fs";
import figures from "./figures.mjs";
import markdownObjects from "./md-objects.mjs";

const cases = [];
export default cases;

function visibleText(pane, text) {
  return pane.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: 9000 });
}

async function replaceText({ paper, select, type }, before, after) {
  await visibleText(paper, before);
  await select(before);
  await type(after);
}

const resize = figures.find(test => test.id === "fig-typst-pencil-resize" && test.format === "typst");
cases.push({
  id: "workflow-05-figure",
  format: resize.format,
  body: resize.body,
  expected: resize.expected.replace("loaded as a relative project asset", "linked as a relative project asset"),
  async run(ctx) {
    await resize.run(ctx);
    await replaceText(ctx, "loaded", "linked");
  },
  async check({ paper, preview }) {
    await Promise.all([paper, preview].map(pane => visibleText(pane, "linked as a relative project asset")));
  },
});

const citation = markdownObjects.find(test => test.id === "md-object-citation-second");
cases.push({
  ...citation,
  id: "workflow-06-bibliography",
  expected: citation.expected.replace("algebraic patterns", "symbolic calculations"),
  async run(ctx) {
    await citation.run(ctx);
    await citation.check(ctx);
    await replaceText(ctx, "algebraic patterns", "symbolic calculations");
  },
  async check(ctx) {
    await visibleText(ctx.preview, "symbolic calculations");
    await citation.check(ctx);
  },
});

const original = readFileSync(new URL("../../../../docs/examples/tutorial-latex/librepaper.tex", import.meta.url), "utf8");
const abstract = "This tutorial introduces the standard error of a mean.";
const revisedAbstract = "This tutorial explains the standard error of a mean.";
const latex = original
  .replace(String.raw`\title{Learn LibrePaper with \LaTeX}`, String.raw`\title{Learn LibrePaper with \LaTeX{} and $n$}`)
  .replace(String.raw`\maketitle`, ["\\maketitle", "", "\\begin{abstract}", abstract, "\\end{abstract}"].join("\n"));

cases.push({
  id: "workflow-09-front-matter",
  format: "latex",
  body: latex,
  expected: latex.replace("Learn LibrePaper", "Explore LibrePaper").replace(abstract, revisedAbstract),
  async run(ctx) {
    await replaceText(ctx, "Learn LibrePaper", "Explore LibrePaper");
    await visibleText(ctx.preview, "Explore LibrePaper");
    await visibleText(ctx.paper, abstract);
    await replaceText(ctx, "introduces", "explains");
  },
  async check({ paper, preview }) {
    await Promise.all([paper, preview].flatMap(pane =>
      ["Explore LibrePaper", revisedAbstract, "Welcome to LibrePaper."].map(text => visibleText(pane, text))));
  },
});
