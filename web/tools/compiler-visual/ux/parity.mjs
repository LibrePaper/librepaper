import assert from "node:assert/strict";

const cases = [];
export default cases;

const oldCode = "first := 1\n  second := 2\n\nlast := 3";
const newCode = oldCode.replace("second := 2", "second := 9");
const oldHeading = "Élan résumé";
const newHeading = "Élan révisé";
const label = "Shared guide";
const oldTarget = "https://example.org/guide";
const newTarget = "https://example.org/manual";

const fence = code => ["```", code, "```"].join("\n");
const markdownLink = target => `[${label}](${target})`;
const formats = {
  typst: {
    code: fence,
    heading: text => `#set heading(numbering: "1.")\n\n= ${text}`,
    link: target => `#link("${target}")[${label}]`,
  },
  latex: {
    code: text => `\\begin{verbatim}\n${text}\n\\end{verbatim}`,
    heading: text => `\\section{${text}}`,
    link: target => `\\href{${target}}{${label}}`,
  },
  markdown: {
    code: fence,
    heading: text => `## 1. ${text}`,
    link: markdownLink,
  },
  html: {
    code: text => `<pre><code>${text}</code></pre>`,
    heading: text => `<h2 id="section"><span>1.</span> ${text}</h2>`,
    link: target => `<a href='${target}'>${label}</a>`,
  },
  quarto: {
    code: fence,
    heading: text => `## 1. ${text} {#section}`,
    link: markdownLink,
  },
};

async function editOverlay(page, control, before, after) {
  await control.click();
  const dialog = page.locator("dialog.pmv2-source-overlay[open]");
  const field = dialog.locator("textarea");
  assert.equal(await field.inputValue(), before, "Source overlay selected the wrong range");
  await field.fill(after);
  await dialog.locator('[data-pmv2-object="apply"]').click();
  await dialog.waitFor({ state: "hidden" });
}

async function checkCode(paper, expected) {
  const block = paper.locator("pre").filter({ hasText: "first :=" });
  await block.waitFor({ state: "visible" });
  const actual = await block.innerText();
  const lines = actual.split("\n");
  const first = lines.indexOf("first := 1");
  assert.ok(first >= 0, "First code line did not render on its own line");
  assert.deepEqual(lines.slice(first, first + 4), expected.split("\n"));
}

for (const [format, syntax] of Object.entries(formats)) {
  const add = (id, body, expected, run, check) => {
    cases.push({ id: "parity-" + id, format, body, expected, run, check });
  };
  const beforeCode = syntax.code(oldCode);
  const afterCode = syntax.code(newCode);
  add("code-lines", beforeCode, beforeCode, ({ paper }) => checkCode(paper, oldCode));
  add("code-source", beforeCode, afterCode, async ({ page, paper, q2 }) => {
    const control = format === "quarto" && !q2 ? paper.locator("pre.pmv2-code-block")
      : paper.locator('[data-source-object="code-block"] button');
    await editOverlay(page, control, beforeCode, afterCode);
  }, ({ paper }) => checkCode(paper, newCode));

  add("heading", syntax.heading(oldHeading), syntax.heading(newHeading),
    async ({ select, type }) => {
      await select("résumé");
      await type("révisé");
    }, async ({ paper }) => {
      await paper.locator("h1,h2,h3").filter({ hasText: /^\s*1\.?\s*Élan révisé\s*$/u })
        .waitFor({ state: "visible" });
    });

  const beforeLink = syntax.link(oldTarget);
  const afterLink = syntax.link(newTarget);
  const links = second => {
    const content = `Links: ${beforeLink} and ${second}.`;
    return format === "html" ? `<p>${content}</p>` : content;
  };
  add("link-source", links(beforeLink), links(afterLink), async ({ page, paper }) => {
    const paragraph = paper.locator("p").filter({ hasText: "Links:" });
    await editOverlay(page, paragraph.locator(".pmv2-link-source").nth(1), beforeLink, afterLink);
  }, async ({ preview }) => {
    const guides = preview.getByRole("link", { name: label, exact: true });
    await guides.nth(1).and(preview.locator(`a[href="${newTarget}"]`))
      .waitFor({ state: "visible", timeout: 9000 });
    assert.equal(await guides.nth(0).getAttribute("href"), oldTarget);
  });
}
