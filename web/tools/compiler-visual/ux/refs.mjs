import { readFileSync } from "node:fs";

const cases = [];
export default cases;

const extensions = { markdown: "md", quarto: "qmd", typst: "typ", latex: "tex", html: "html" };
const tutorials = Object.fromEntries(Object.entries(extensions).map(([format, extension]) => [
  format,
  readFileSync(new URL(`../../../../docs/examples/tutorial-${format}/librepaper.${extension}`, import.meta.url), "utf8"),
]));

const citations = {
  markdown: "[@lovelace1843]",
  quarto: "[@lovelace1843]",
  typst: "@lovelace1843",
  latex: String.raw`\cite{lovelace1843}`,
  html: '<a href="#ref-lovelace1843">(Lovelace, 1843)</a>',
};

function replace(source, before, after, occurrence = 0) {
  let at = -before.length;
  for (let i = 0; i <= occurrence; i++) {
    at = source.indexOf(before, at + before.length);
    if (at < 0) throw Error(`Tutorial text missing: ${before} (occurrence ${occurrence + 1})`);
  }
  return source.slice(0, at) + after + source.slice(at + before.length);
}

function add(format, id, before, after, { body = tutorials[format], occurrence = 0, anchor } = {}) {
  cases.push({
    id: `ref-${id}`,
    format,
    body,
    expected: replace(body, before, after, occurrence),
    async run({ select, type }) {
      await select(before, 0, before.length, occurrence);
      await type(after);
    },
    async check({ paper, preview }) {
      for (const pane of [paper, preview]) {
        await pane.getByText(after, { exact: false }).first().waitFor({ state: "visible", timeout: 9000 });
        // Visual strips navigation attributes from editable link marks.
        if (anchor && pane === preview) await pane.locator(anchor).first().waitFor({ state: "visible", timeout: 9000 });
      }
    },
  });
}

for (const [format, citation] of Object.entries(citations)) {
  add(format, "before-citation", "algebraic patterns", "algebraic forms");

  // Duplicate the phrase and citation in the same paragraph, preserving the tutorial's bibliography.
  const pair = `algebraic patterns ${citation}`;
  const body = replace(tutorials[format], pair, `${pair}. She returned to algebraic patterns ${citation}`);
  add(format, "second-citation-context", "algebraic patterns", "symbolic calculations", { body, occurrence: 1 });

  if (format === "html") {
    add(format, "after-citation", "HTML has no citation processor", "HTML has no built-in citation processor");
  } else {
    add(format, "after-citation", ". Type", ". Enter");
  }
}

add("markdown", "portable-link-text", "Read the rendering guide in this project", "Read the project rendering guide", {
  anchor: 'a[href*="sections/rendering.md"]',
});
add("markdown", "caption-near-link", "Change the caption", "Revise the caption");
add("quarto", "cross-reference-context", "is a relative project asset", "is a shared project asset");
add("quarto", "cross-reference-target", "The LibrePaper icon", "The project icon");

const typstHeading = "A small scientific example";
const typstCrossref = replace(
  replace('#set heading(numbering: "1.")\n' + tutorials.typst, `== ${typstHeading}`, `== ${typstHeading} <scientific-example>`),
  "For a sample of size", "See @scientific-example for the calculation. For a sample of size",
);
add("typst", "cross-reference-target", typstHeading, "Estimating standard error", { body: typstCrossref });
add("typst", "cross-reference-context", "for the calculation", "for the derivation", { body: typstCrossref });

const latexCrossref = replace(tutorials.latex,
  String.raw`\section{A small scientific example}`,
  String.raw`\section{A small scientific example}\label{sec:sample}`
).replace(String.raw`Equation~\ref{eq:standard-error}`,
  String.raw`In Section~\ref{sec:sample}, Equation~\ref{eq:standard-error}`);
add("latex", "cross-reference-target", "A small scientific example", "Estimating standard error", { body: latexCrossref });
add("latex", "cross-reference-context", "shows how a labelled equation", "shows why a labelled equation");

add("html", "cross-reference-target", "Notes by the Translator", "Translator's Notes", {
  anchor: 'a[href="#ref-lovelace1843"]',
});
add("html", "cross-reference-link-text", "Lovelace, 1843", "Ada Lovelace, 1843", {
  anchor: 'a[href="#ref-lovelace1843"]',
});
