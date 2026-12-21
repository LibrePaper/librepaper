import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const tutorial = new URL("../../../../docs/examples/tutorial-latex/", import.meta.url);
const source = readFileSync(new URL("librepaper.tex", tutorial), "utf8");
const bibliography = readFileSync(new URL("references.bib", tutorial), "utf8");
const cases = [];
export default cases;

function replace(source, before, after) {
  const index = source.indexOf(before);
  assert.ok(index >= 0 && index === source.lastIndexOf(before), "Expected a unique tutorial fixture: " + before);
  return source.slice(0, index) + after + source.slice(index + before.length);
}

function insertBefore(source, marker, addition) {
  return replace(source, marker, addition + marker);
}

function add(id, body, { context, before, after, index = 0, check, supportOverrides }) {
  const paragraph = paper => paper.locator("p").filter({ hasText: context });
  const line = body.split("\n").find(line => line.includes(context));
  assert.ok(line, "Missing object paragraph: " + context);
  let changeAt = -before.length;
  for (let occurrence = 0; occurrence <= index; occurrence++) {
    changeAt = line.indexOf(before, changeAt + before.length);
    assert.ok(changeAt >= 0, "Missing command in object paragraph: " + before);
  }
  const expected = replace(body, line, line.slice(0, changeAt) + after + line.slice(changeAt + before.length));
  cases.push({
    id: "tex-object-" + id,
    format: "latex",
    body,
    expected,
    supportOverrides,
    async run({ page, paper }) {
      await paragraph(paper).locator(".pmv2-link-source").nth(index).click();
      const dialog = page.locator("dialog.pmv2-source-overlay[open]");
      const field = dialog.locator("textarea");
      assert.equal(await field.inputValue(), before, "Overlay must address the full authored command");
      await field.fill(after);
      await dialog.locator('[data-pmv2-object="apply"]').click();
      await dialog.waitFor({ state: "hidden" });
    },
    async check({ paper }) {
      await check(paragraph(paper));
    },
  });
}

const tex = String.raw;
const macros = insertBefore(source, tex`\begin{document}`, tex`\newcommand{\harbour}{Harbour}
\newcommand{\coast}{Coast}
\newcommand{\region}[1]{\textbf{#1}}
`);
const section = tex`\section{Source and preview}`;
const macroBody = line => insertBefore(macros, section, line + "\n\n");
const macroEdit = { before: tex`\harbour{}`, after: tex`\coast{}` };

add("macro", macroBody(tex`Macro example: \harbour{} today.`), {
  context: "Macro example",
  ...macroEdit,
  check: paragraph => paragraph.filter({ hasText: "Macro example: Coast today." }).waitFor(),
});

add("macro-second", macroBody(tex`Paired example: \harbour{} and \harbour{} today.`), {
  context: "Paired example",
  ...macroEdit,
  index: 1,
  check: paragraph => paragraph.filter({ hasText: "Paired example: Harbour and Coast today." }).waitFor(),
});

add("macro-argument", macroBody(tex`Region example: \region{Harbour} today.`), {
  context: "Region example",
  before: tex`\region{Harbour}`,
  after: tex`\region{Coast}`,
  check: paragraph => paragraph.locator("strong,b").filter({ hasText: "Coast" }).waitFor(),
});

const linked = insertBefore(source, tex`\begin{document}`, tex`\usepackage{hyperref}
`);
add("href", insertBefore(linked, section, tex`Link example: \href{https://example.org/guide}{Old guide}.

`), {
  context: "Link example",
  before: tex`\href{https://example.org/guide}{Old guide}`,
  after: tex`\href{https://example.org/manual}{New manual}`,
  check: paragraph => paragraph.getByText("New manual", { exact: true }).waitFor(),
});

const cited = insertBefore(source, section, tex`Earlier work appears in \cite{lovelace1843}.

`);
add("cite", cited, {
  context: "algebraic patterns",
  before: tex`\cite{lovelace1843}`,
  after: tex`\cite{turing1936}`,
  supportOverrides: {
    "references.bib": bibliography + `
@article{turing1936,
  author = {Turing, Alan},
  title = {On Computable Numbers},
  journal = {Proceedings of the London Mathematical Society},
  year = {1936}
}
`,
  },
  check: paragraph => paragraph.filter({ hasText: /algebraic patterns\s*(?:\[2\]|\([^)]*Turing[^)]*\))/ }).waitFor(),
});

const equations = insertBefore(source, tex`\input{sections/rendering.tex}`, tex`\begin{equation}
  x = 2.
  \label{eq:second}
\end{equation}

`);
add("ref", equations, {
  context: "shows how a labelled equation",
  before: tex`\ref{eq:standard-error}`,
  after: tex`\ref{eq:second}`,
  check: paragraph => paragraph.filter({ hasText: /Equation\s+2 shows how/ }).waitFor(),
});
