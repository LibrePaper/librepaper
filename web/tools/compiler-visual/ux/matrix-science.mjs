import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = [];
export default cases;

const extensions = { markdown: "md", quarto: "qmd", latex: "tex", typst: "typ", html: "html" };
const tutorial = (format, file = "librepaper." + extensions[format]) =>
  readFileSync(new URL(`../../../../docs/examples/tutorial-${format}/${file}`, import.meta.url), "utf8");
const tex = String.raw;

function replace(source, before, after, occurrence = 0) {
  let index = -before.length;
  for (let i = 0; i <= occurrence; i++) {
    index = source.indexOf(before, index + before.length);
    assert.ok(index >= 0, `Missing fixture text ${before} (occurrence ${i + 1})`);
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

function visible(pane, text) {
  return pane.getByText(text, { exact: false }).first().waitFor({ state: "visible", timeout: 9000 });
}

async function both({ paper, preview }, text) {
  await Promise.all([paper, preview].map(pane => visible(pane, text)));
}

async function edit({ select, type }, before, after, occurrence = 0) {
  await select(before, 0, before.length, occurrence);
  await type(after);
}

async function waitForEdits({ format, paper, q2 }) {
  if (format !== "quarto" || q2) {
    await paper.and(paper.page().locator('[aria-readonly="false"]')).waitFor({ timeout: 9000 });
  }
}

async function apply({ page }, button, before, after) {
  await button.click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  const field = dialog.locator("textarea");
  assert.equal(await field.inputValue(), before);
  await field.fill(after);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
}

const captionEdits = {
  markdown: ["loaded", "linked", "linked as a relative project asset"],
  quarto: ["The LibrePaper icon", "The project icon", "The project icon"],
  latex: ["loaded", "linked", "linked from the project"],
  typst: ["loaded", "linked", "linked as a relative project asset"],
  html: ["A relative image asset in the project.", "A local image asset in the project.", "A local image asset in the project."],
};

const imagePencil = paper => paper.locator(
  ".pmv2-figure > .pmv2-figure-source, " +
  ".compiler-source-block:has(+ :is(img, :has(img))) > button, " +
  ".compiler-source-inline:has(+ :is(img, :has(img))) > button"
).first();

async function verifyImage(pane, width) {
  const image = pane.locator("img[src]:not(.ProseMirror-separator)").first();
  await image.waitFor({ state: "visible", timeout: 9000 });
  const measure = () => image.evaluate(async img => {
    await img.decode();
    return img.getBoundingClientRect().width;
  });
  if (!width) return measure();
  const deadline = Date.now() + 9000;
  let actual;
  do {
    actual = await measure();
    if (width(actual)) return actual;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.ok(width(actual), `Image width did not reach the edited size: ${actual}px`);
}

for (const format of ["markdown", "quarto", "latex", "html"]) {
  const original = tutorial(format);
  const body = format === "quarto"
    ? replace(original, 'fig-alt="The LibrePaper icon"}', 'fig-alt="The LibrePaper icon" width="24%"}')
    : original;
  const [before, after, caption] = captionEdits[format];
  const realResize = format !== "markdown";
  const image = format === "latex" ? body.match(/\\begin\{figure\}[\s\S]*?\\end\{figure\}/)[0] :
    format === "html" ? body.match(/<img src="librepaper-icon\.png"[^>]*>/)[0] :
    format === "quarto" ? body.match(/!\[The LibrePaper icon\]\(librepaper-icon\.png\)\{[^}]*\}/)[0] : null;
  const wide = format === "latex" ? image.replace("0.22", "0.48") : format === "quarto" ? image.replace("24%", "48%") : image?.replace(">", ' width="144">');
  const narrow = format === "latex" ? image.replace("0.22", "0.12") : format === "quarto" ? image.replace("24%", "12%") : image?.replace(">", ' width="72">');
  const context = "is a relative project asset";
  cases.push({
    id: "workflow-05-figure",
    format,
    body,
    ...(!realResize && { adaptation: "Revise the caption and its nearby reference. The Markdown image fixture has no width, so this case does not exercise resizing." }),
    expected: realResize ? replace(replace(body, image, narrow), before, after)
      : replace(replace(body, before, after), context, "is a shared project asset"),
    async run(ctx) {
      if (realResize) {
        const panes = [ctx.paper, ctx.preview];
        const before = await Promise.all(panes.map(pane => verifyImage(pane)));
        await apply(ctx, imagePencil(ctx.paper), image, wide);
        await waitForEdits(ctx);
        const larger = await Promise.all(panes.map((pane, index) =>
          verifyImage(pane, value => format === "html" ? Math.abs(value - 144) < 2 : value > before[index])));
        await apply(ctx, imagePencil(ctx.paper), wide, narrow);
        await waitForEdits(ctx);
        await Promise.all(panes.map((pane, index) => verifyImage(pane, value => value > 0 && value < larger[index])));
      } else {
        await edit(ctx, context, "is a shared project asset");
        await both(ctx, "is a shared project asset");
      }
      await edit(ctx, before, after);
    },
    async check(ctx) {
      await both(ctx, caption);
      await Promise.all([ctx.paper, ctx.preview].map(pane => verifyImage(pane)));
    },
  });
}

const citations = {
  quarto: "[@lovelace1843]",
  latex: tex`\cite{lovelace1843}`,
  typst: "@lovelace1843",
  html: '<a href="#ref-lovelace1843">(Lovelace, 1843)</a>',
};
const hopper = `
@article{hopper1952,
  author = {Hopper, Grace},
  title = {The Education of a Computer},
  journal = {Proceedings of the ACM National Meeting},
  year = {1952}
}
`;

for (const [format, citation] of Object.entries(citations)) {
  const html = format === "html";
  const newCitation = citation.replace("lovelace1843", "hopper1952")
    .replace("Lovelace, 1843", "Hopper, 1952");
  const body = replace(tutorial(format), citation, `${citation} and ${citation}`);
  const fixture = html ? replace(body, "      </ol>", '        <li id="ref-hopper1952">Hopper, Grace. The Education of a Computer.</li>\n      </ol>') : body;
  const objectButton = paper => format === "typst"
    ? paper.locator("a").filter({ hasText: "Lovelace" }).nth(1).locator("[data-jump]").first()
    : paper.locator("p").filter({ hasText: "algebraic patterns" })
      .getByRole("button", { name: "Edit source", exact: true }).nth(1);
  cases.push({
    id: "workflow-06-bibliography",
    format,
    body: fixture,
    ...(html && { adaptation: "Retarget the second authored reference link and revise its surrounding prose." }),
    ...(!html && { supportOverrides: { "references.bib": tutorial(format, "references.bib") + hopper } }),
    expected: replace(replace(fixture, citation, newCitation, 1), "algebraic patterns", "symbolic calculations"),
    async run(ctx) {
      await apply(ctx, objectButton(ctx.paper), citation, newCitation);
      await ctx.select("algebraic patterns");
      await waitForEdits(ctx);
      await ctx.type("symbolic calculations");
    },
    async check(ctx) {
      await both(ctx, "symbolic calculations");
      await visible(ctx.preview, /notes by the translator/i);
      await visible(ctx.preview, /the education of a computer/i);
      if (html) {
        for (const key of ["lovelace1843", "hopper1952"]) {
          await ctx.preview.locator(`a[href$="#ref-${key}"]`).waitFor({ state: "visible", timeout: 9000 });
        }
      }
    },
  });
}

const abstract = "This tutorial introduces the standard error of a mean.";
const revisedAbstract = "This tutorial explains the standard error of a mean.";
const titles = {
  markdown: "# Learn LibrePaper with Markdown",
  quarto: 'title: "Learn LibrePaper with Quarto"',
  typst: "= Learn LibrePaper with Typst",
  html: "<h1>Learn LibrePaper with HTML</h1>",
};

for (const [format, title] of Object.entries(titles)) {
  const original = tutorial(format);
  const front = format === "html" ? `${title}\n      <p>${abstract}</p>` : `${title}\n\n${abstract}`;
  const body = format === "quarto" ? replace(original, "\n\n![", `\n\n${abstract}\n\n![`)
    : replace(original, title, front);
  cases.push({
    id: "workflow-09-front-matter",
    format,
    body,
    ...(format !== "quarto" && { adaptation: "Edit the visible document heading and the abstract at the top of the body." }),
    expected: replace(replace(body, title, title.replace("Learn LibrePaper", "Explore LibrePaper")), abstract, revisedAbstract),
    async run(ctx) {
      await edit(ctx, "Learn LibrePaper", "Explore LibrePaper");
      await both(ctx, "Explore LibrePaper");
      await edit(ctx, "introduces", "explains");
    },
    async check(ctx) {
      for (const text of ["Explore LibrePaper", revisedAbstract, "Welcome to LibrePaper."]) await both(ctx, text);
    },
  });
}

async function editPreamble(ctx, before, after) {
  const button = ctx.page.locator('[data-source-object="preamble"] button');
  await button.waitFor({ state: "visible" });
  const pencil = await button.locator("svg").first().boundingBox();
  const paper = await ctx.paper.boundingBox();
  assert.ok(pencil && paper && pencil.width > 0 && pencil.x >= 0 && pencil.x + pencil.width <= paper.x,
    "the preamble pencil is visible in the left margin");
  assert.notEqual(before, after);
  await apply(ctx, button, before, after);
}

for (const format of process.env.UX_Q2 === "1" ? ["quarto"] : ["markdown"]) {
  const body = tutorial(format);
  const before = "bibliography-style: apa";
  const after = "bibliography-style: chicago-author-date";
  cases.push({
    id: "workflow-10-preamble-bibliography-style",
    format,
    body,
    expected: replace(body, before, after),
    async run(ctx) {
      const header = body.slice(0, body.indexOf("---", 4) + 3);
      await editPreamble(ctx, header, header.replace(before, after));
    },
  });
}

function preambleFor(format, body) {
  if (format === "latex") return body.slice(0, body.indexOf("\\begin{document}")).trimEnd();
  if (format === "typst") return body.split("\n", 1)[0];
  if (format === "html") return body.slice(body.indexOf("<head>"), body.indexOf("</head>") + "</head>".length);
  if (format === "org") return body.match(/^(?:#\+(?:TITLE|AUTHOR|bibliography):.*\n)+/i)[0].trimEnd();
  throw Error(`No preamble fixture for ${format}`);
}

for (const format of ["latex", "typst", "html", "org"]) {
  const original = tutorial(format, format === "org" ? "librepaper.org" : undefined);
  const body = format === "typst" ? "#set text(size: 11pt)\n" + original : original;
  const before = preambleFor(format, body);
  const after = format === "latex" ? before.replace("[11pt]", "[12pt]")
    : format === "typst" ? before.replace("11pt", "12pt")
      : format === "html" ? before.replace("Learn LibrePaper with HTML", "Explore LibrePaper with HTML")
        : before.replace("LibrePaper", "LibrePaper Research");
  cases.push({
    id: "workflow-10-preamble-source-object",
    format,
    body,
    expected: replace(body, before, after),
    async run(ctx) {
      await editPreamble(ctx, before, after);
    },
  });
}

function insertBeforeScience(format, body, prose) {
  const target = format === "latex" ? tex`\section{A small scientific example}` :
    format === "typst" ? "== A small scientific example" :
    format === "html" ? "      <h2>A small scientific example</h2>" : "## A small scientific example";
  const paragraphs = format === "html" ? prose.map(line => "      <p>" + line + "</p>") : prose;
  return replace(body, target, paragraphs.join("\n\n") + "\n\n" + target);
}

for (const format of Object.keys(extensions)) {
  const original = tutorial(format);
  const baseline = "Baseline assay yielded 124 colonies after incubation.";
  const followup = "Follow-up assay yielded 124 colonies after incubation.";
  const revised = "Confirmatory assay yielded 302 colonies after incubation.";
  const originalCount = "124 colonies after incubation.";
  const repeated = insertBeforeScience(format, original, [baseline, followup]);
  cases.push({
    id: "journey-replicate-correction",
    format,
    body: repeated,
    expected: replace(repeated, followup, revised),
    async run(ctx) {
      await edit(ctx, originalCount, "302 colonies after incubation.", 1);
      await both(ctx, "Follow-up assay yielded 302 colonies");
      await edit(ctx, "Follow-up assay", "Confirmatory assay");
    },
    async check(ctx) {
      await both(ctx, baseline);
      await both(ctx, revised);
    },
  });

  const claim = "The pilot establishes that the instrument detects weak signals.";
  const evidence = "Repeat measurements were drawn from one batch.";
  const qualified = "The pilot suggests that the instrument detects weak signals.";
  const clarified = "Repeat measurements were drawn from independently prepared batches.";
  const qualification = insertBeforeScience(format, original, [claim, evidence]);
  cases.push({
    id: "journey-qualify-evidence",
    format,
    body: qualification,
    expected: replace(replace(qualification, claim, qualified), evidence, clarified),
    async run(ctx) {
      await edit(ctx, "establishes", "suggests");
      await both(ctx, qualified);
      await edit(ctx, "one batch", "independently prepared batches");
    },
    async check(ctx) {
      await both(ctx, qualified);
      await both(ctx, clarified);
    },
  });

  const protocol = "Use the arithmetic mean as the primary summary.";
  const amendment = "Use the sample median as the primary summary.";
  const heading = "A small scientific example";
  const newHeading = "Analysis and sensitivity checks";
  const analysis = insertBeforeScience(format, original, [protocol]);
  cases.push({
    id: "journey-analysis-amendment",
    format,
    body: analysis,
    expected: replace(replace(replace(analysis, protocol, amendment), heading, newHeading),
      "the standard error of a mean is", "the standard error of the sample mean is"),
    async run(ctx) {
      await edit(ctx, "arithmetic mean", "sample median");
      await both(ctx, amendment);
      await edit(ctx, heading, newHeading);
      await both(ctx, newHeading);
      await edit(ctx, "the standard error of a mean is", "the standard error of the sample mean is");
    },
    async check(ctx) {
      for (const text of [amendment, newHeading, "the standard error of the sample mean is"]) await both(ctx, text);
    },
  });
}
