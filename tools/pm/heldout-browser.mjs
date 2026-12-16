import assert from "node:assert/strict";

// Held-out manuscript snippets for the integrated ProseMirror editor. Every
// expected source is written out by hand. Do not derive one from the fixture
// with replace() or from the parser, serializer or planner: a shared mistake
// would then pass unnoticed.
//
// A step is one user action, undone by one Ctrl+Z:
//   { text, nth, type }       select an occurrence and type over it
//   { text, nth, at, type }   put the caret `at` characters into it and type
//   { text, nth, press }      select an occurrence and press a shortcut
//   { object, nth, source }   open a protected object and replace its source
// `nth` counts visible substring matches from zero in the document as it stands
// before that step. `marks` lists the marks expected at the caret.

const lines = (...parts) => parts.join("\n");

const cases = [
  // Repeated text: only the chosen occurrence may change.
  {
    name: "latex repeated text across a wrapped line", format: "latex",
    source: String.raw`\documentclass{article}
\begin{document}
\section{Sample}
The baseline cohort enrolled 412 patients. A replication cohort enrolled 388
patients, and the pooled cohort is used below.

The cohort is described in Table~\ref{tab:cohort}.
\end{document}`,
    steps: [
      { text: "cohort", nth: 1, type: "sample", expected: String.raw`\documentclass{article}
\begin{document}
\section{Sample}
The baseline cohort enrolled 412 patients. A replication sample enrolled 388
patients, and the pooled cohort is used below.

The cohort is described in Table~\ref{tab:cohort}.
\end{document}` },
      { text: "cohort", nth: 1, press: "Control+b", expected: String.raw`\documentclass{article}
\begin{document}
\section{Sample}
The baseline cohort enrolled 412 patients. A replication sample enrolled 388
patients, and the pooled \textbf{cohort} is used below.

The cohort is described in Table~\ref{tab:cohort}.
\end{document}` },
    ],
  },
  {
    name: "typst repeated text beside a reference", format: "typst",
    source: lines(
      "= Sample",
      "",
      "The baseline cohort enrolled 412 patients. A replication cohort enrolled 388",
      "patients, and the pooled cohort is used below.",
      "",
      "See @tab-cohort for how each cohort was recruited.",
    ),
    steps: [
      { text: "cohort", nth: 1, type: "sample", expected: lines(
        "= Sample",
        "",
        "The baseline cohort enrolled 412 patients. A replication sample enrolled 388",
        "patients, and the pooled cohort is used below.",
        "",
        "See @tab-cohort for how each cohort was recruited.",
      ) },
      { text: "cohort", nth: 1, press: "Control+b", expected: lines(
        "= Sample",
        "",
        "The baseline cohort enrolled 412 patients. A replication sample enrolled 388",
        "patients, and the pooled *cohort* is used below.",
        "",
        "See @tab-cohort for how each cohort was recruited.",
      ) },
    ],
  },
  {
    name: "markdown repeated text across list items", format: "markdown",
    source: lines(
      "# Data collection",
      "",
      "- Baseline wave: 412 patients",
      "- Interim wave: 388 patients",
      "- Final wave: 351 patients",
      "",
      "Each wave used the same instrument.",
      "",
    ),
    steps: [
      { text: "wave", nth: 1, type: "round", expected: lines(
        "# Data collection",
        "",
        "- Baseline wave: 412 patients",
        "- Interim round: 388 patients",
        "- Final wave: 351 patients",
        "",
        "Each wave used the same instrument.",
        "",
      ) },
      { text: "wave", nth: 1, press: "Control+b", expected: lines(
        "# Data collection",
        "",
        "- Baseline wave: 412 patients",
        "- Interim round: 388 patients",
        "- Final **wave**: 351 patients",
        "",
        "Each wave used the same instrument.",
        "",
      ) },
    ],
  },
  {
    name: "quarto repeated text inside a callout", format: "quarto",
    source: lines(
      "---",
      "title: Survey methods",
      "format: html",
      "---",
      "",
      "::: {.callout-note}",
      "## Adjustment",
      "",
      "Design weights correct for sampling. Calibration weights correct for",
      "nonresponse, and trimmed weights limit the tail.",
      ":::",
      "",
      "The weights are released with the data.",
      "",
    ),
    steps: [
      { text: "weights", nth: 1, type: "factors", expected: lines(
        "---",
        "title: Survey methods",
        "format: html",
        "---",
        "",
        "::: {.callout-note}",
        "## Adjustment",
        "",
        "Design weights correct for sampling. Calibration factors correct for",
        "nonresponse, and trimmed weights limit the tail.",
        ":::",
        "",
        "The weights are released with the data.",
        "",
      ) },
      { text: "weights", nth: 1, press: "Control+i", expected: lines(
        "---",
        "title: Survey methods",
        "format: html",
        "---",
        "",
        "::: {.callout-note}",
        "## Adjustment",
        "",
        "Design weights correct for sampling. Calibration factors correct for",
        "nonresponse, and trimmed *weights* limit the tail.",
        ":::",
        "",
        "The weights are released with the data.",
        "",
      ) },
    ],
  },

  // Nested styles and native style commands keep the author's spelling.
  {
    name: "latex nested styles and native commands", format: "latex",
    source: String.raw`\documentclass{article}
\usepackage{xcolor}
\begin{document}
Estimates are \textbf{large \emph{and precise} throughout} in the {\bfseries preferred} model.
The \textsc{nhanes} sample covers \textcolor{teal}{urban coastal counties} only.
\end{document}`,
    steps: [
      { text: "precise", nth: 0, at: 0, type: "fairly ", marks: ["em", "strong"], expected: String.raw`\documentclass{article}
\usepackage{xcolor}
\begin{document}
Estimates are \textbf{large \emph{and fairly precise} throughout} in the {\bfseries preferred} model.
The \textsc{nhanes} sample covers \textcolor{teal}{urban coastal counties} only.
\end{document}` },
      { text: "coastal", nth: 0, type: "inland", marks: ["text_color"], expected: String.raw`\documentclass{article}
\usepackage{xcolor}
\begin{document}
Estimates are \textbf{large \emph{and fairly precise} throughout} in the {\bfseries preferred} model.
The \textsc{nhanes} sample covers \textcolor{teal}{urban inland counties} only.
\end{document}` },
      { text: "preferred", nth: 0, press: "Control+b", expected: String.raw`\documentclass{article}
\usepackage{xcolor}
\begin{document}
Estimates are \textbf{large \emph{and fairly precise} throughout} in the preferred model.
The \textsc{nhanes} sample covers \textcolor{teal}{urban inland counties} only.
\end{document}` },
    ],
  },
  {
    name: "typst nested styles and native functions", format: "typst",
    source: lines(
      "Estimates are *large _and precise_ throughout* in the #strong[preferred] model.",
      "The #smallcaps[nhanes] sample covers #text(fill: rgb(\"#1f4e79\"))[urban coastal counties] only.",
    ),
    steps: [
      { text: "precise", nth: 0, at: 0, type: "fairly ", marks: ["em", "strong"], expected: lines(
        "Estimates are *large _and fairly precise_ throughout* in the #strong[preferred] model.",
        "The #smallcaps[nhanes] sample covers #text(fill: rgb(\"#1f4e79\"))[urban coastal counties] only.",
      ) },
      { text: "coastal", nth: 0, type: "inland", marks: ["text_style"], expected: lines(
        "Estimates are *large _and fairly precise_ throughout* in the #strong[preferred] model.",
        "The #smallcaps[nhanes] sample covers #text(fill: rgb(\"#1f4e79\"))[urban inland counties] only.",
      ) },
      { text: "preferred", nth: 0, press: "Control+b", expected: lines(
        "Estimates are *large _and fairly precise_ throughout* in the preferred model.",
        "The #smallcaps[nhanes] sample covers #text(fill: rgb(\"#1f4e79\"))[urban inland counties] only.",
      ) },
    ],
  },
  {
    name: "markdown nested styles and attribute spans", format: "markdown",
    source: lines(
      "Estimates were ~~large *and precise* throughout~~ in the __preferred__ model.",
      "",
      "The [nhanes **urban coastal counties** sample]{.smallcaps} is public.",
      "",
    ),
    steps: [
      { text: "precise", nth: 0, at: 0, type: "fairly ", marks: ["em", "strike"], expected: lines(
        "Estimates were ~~large *and fairly precise* throughout~~ in the __preferred__ model.",
        "",
        "The [nhanes **urban coastal counties** sample]{.smallcaps} is public.",
        "",
      ) },
      { text: "coastal", nth: 0, type: "inland", marks: ["smallcaps", "strong"], expected: lines(
        "Estimates were ~~large *and fairly precise* throughout~~ in the __preferred__ model.",
        "",
        "The [nhanes **urban inland counties** sample]{.smallcaps} is public.",
        "",
      ) },
      { text: "preferred", nth: 0, press: "Control+b", expected: lines(
        "Estimates were ~~large *and fairly precise* throughout~~ in the preferred model.",
        "",
        "The [nhanes **urban inland counties** sample]{.smallcaps} is public.",
        "",
      ) },
    ],
  },
  {
    name: "quarto nested styles and a link label", format: "quarto",
    source: lines(
      "---",
      "title: Replication notes",
      "---",
      "",
      "## Main results {#sec-main}",
      "",
      "The [adjusted *treatment gap estimate* remains]{.underline} stable.",
      "See [the full replication archive](https://example.org/archive \"Data\") for __complete__ code.",
      "",
    ),
    steps: [
      { text: "gap", nth: 0, type: "difference", marks: ["em", "underline"], expected: lines(
        "---",
        "title: Replication notes",
        "---",
        "",
        "## Main results {#sec-main}",
        "",
        "The [adjusted *treatment difference estimate* remains]{.underline} stable.",
        "See [the full replication archive](https://example.org/archive \"Data\") for __complete__ code.",
        "",
      ) },
      { text: "replication", nth: 0, type: "analysis", marks: ["link"], expected: lines(
        "---",
        "title: Replication notes",
        "---",
        "",
        "## Main results {#sec-main}",
        "",
        "The [adjusted *treatment difference estimate* remains]{.underline} stable.",
        "See [the full analysis archive](https://example.org/archive \"Data\") for __complete__ code.",
        "",
      ) },
      { text: "complete", nth: 0, press: "Control+b", expected: lines(
        "---",
        "title: Replication notes",
        "---",
        "",
        "## Main results {#sec-main}",
        "",
        "The [adjusted *treatment difference estimate* remains]{.underline} stable.",
        "See [the full analysis archive](https://example.org/archive \"Data\") for complete code.",
        "",
      ) },
    ],
  },

  // Two identical protected commands: editing the second must leave the first.
  {
    name: "latex repeated unsupported command", format: "latex",
    source: String.raw`\documentclass{article}
\usepackage{siunitx}
\begin{document}
The dose was \qty{5}{\milli\gram} at baseline and \qty{5}{\milli\gram} at discharge.
\end{document}`,
    steps: [
      { object: String.raw`\qty{5}{\milli\gram}`, nth: 1, source: String.raw`\qty{10}{\milli\gram}`, expected: String.raw`\documentclass{article}
\usepackage{siunitx}
\begin{document}
The dose was \qty{5}{\milli\gram} at baseline and \qty{10}{\milli\gram} at discharge.
\end{document}` },
      { text: "baseline", nth: 0, type: "admission", expected: String.raw`\documentclass{article}
\usepackage{siunitx}
\begin{document}
The dose was \qty{5}{\milli\gram} at admission and \qty{10}{\milli\gram} at discharge.
\end{document}` },
    ],
  },
  {
    name: "typst repeated unsupported function", format: "typst",
    source: "The dose was #qty(\"5\", \"mg\") at baseline and #qty(\"5\", \"mg\") at discharge.\n",
    steps: [
      { object: "#qty(\"5\", \"mg\")", nth: 1, source: "#qty(\"10\", \"mg\")",
        expected: "The dose was #qty(\"5\", \"mg\") at baseline and #qty(\"10\", \"mg\") at discharge.\n" },
      { text: "baseline", nth: 0, type: "admission",
        expected: "The dose was #qty(\"5\", \"mg\") at admission and #qty(\"10\", \"mg\") at discharge.\n" },
    ],
  },
  {
    name: "markdown repeated citation group", format: "markdown",
    source: "Uptake rose [see @lee2021, pp. 3-4] at baseline and fell [see @lee2021, pp. 3-4] at discharge.\n",
    steps: [
      { object: "[see @lee2021, pp. 3-4]", nth: 1, source: "[see @lee2021, pp. 7-9]",
        expected: "Uptake rose [see @lee2021, pp. 3-4] at baseline and fell [see @lee2021, pp. 7-9] at discharge.\n" },
      { text: "baseline", nth: 0, type: "admission",
        expected: "Uptake rose [see @lee2021, pp. 3-4] at admission and fell [see @lee2021, pp. 7-9] at discharge.\n" },
    ],
  },
  {
    name: "quarto repeated shortcode", format: "quarto",
    source: lines(
      "---",
      "title: Dosing",
      "---",
      "",
      "The dose was {{< var dose.start >}} at baseline and {{< var dose.start >}} at discharge.",
      "",
    ),
    steps: [
      { object: "{{< var dose.start >}}", nth: 1, source: "{{< var dose.end >}}", expected: lines(
        "---",
        "title: Dosing",
        "---",
        "",
        "The dose was {{< var dose.start >}} at baseline and {{< var dose.end >}} at discharge.",
        "",
      ) },
      { text: "baseline", nth: 0, type: "admission", expected: lines(
        "---",
        "title: Dosing",
        "---",
        "",
        "The dose was {{< var dose.start >}} at admission and {{< var dose.end >}} at discharge.",
        "",
      ) },
    ],
  },

  // Hidden comments repeat the edited word, so a text search in the native
  // source would hit the comment instead of the visible occurrence.
  {
    name: "latex hidden comments repeating the edited word", format: "latex",
    hidden: ["table is in the appendix", "REVIEWER 2"],
    source: String.raw`\documentclass{article}
\begin{document}
% REVIEWER 2: report dropout by site
Overall dropout was modest % dropout table is in the appendix
in both arms, and dropout did not differ by site.

% REVIEWER 2: is 5% dropout plausible?
Sites with 5\% dropout were retained.
\end{document}`,
    steps: [
      { text: "dropout", nth: 1, type: "attrition", expected: String.raw`\documentclass{article}
\begin{document}
% REVIEWER 2: report dropout by site
Overall dropout was modest % dropout table is in the appendix
in both arms, and attrition did not differ by site.

% REVIEWER 2: is 5% dropout plausible?
Sites with 5\% dropout were retained.
\end{document}` },
      { text: "dropout", nth: 1, type: "loss", expected: String.raw`\documentclass{article}
\begin{document}
% REVIEWER 2: report dropout by site
Overall dropout was modest % dropout table is in the appendix
in both arms, and attrition did not differ by site.

% REVIEWER 2: is 5% dropout plausible?
Sites with 5\% loss were retained.
\end{document}` },
    ],
  },
  {
    name: "typst hidden comments repeating the edited word", format: "typst",
    hidden: ["table is in the appendix", "REVIEWER 2", "ask the site leads"],
    source: lines(
      "= Retention",
      "",
      "Overall dropout was modest // dropout table is in the appendix",
      "in both arms, /* ask the site leads about dropout */ and dropout did not differ by site.",
      "",
      "// REVIEWER 2: is 5% dropout plausible?",
      "",
      "Protocols at https://example.org/trial define dropout as two missed visits.",
    ),
    steps: [
      { text: "dropout", nth: 1, type: "attrition", expected: lines(
        "= Retention",
        "",
        "Overall dropout was modest // dropout table is in the appendix",
        "in both arms, /* ask the site leads about dropout */ and attrition did not differ by site.",
        "",
        "// REVIEWER 2: is 5% dropout plausible?",
        "",
        "Protocols at https://example.org/trial define dropout as two missed visits.",
      ) },
      { text: "dropout", nth: 1, type: "loss", expected: lines(
        "= Retention",
        "",
        "Overall dropout was modest // dropout table is in the appendix",
        "in both arms, /* ask the site leads about dropout */ and attrition did not differ by site.",
        "",
        "// REVIEWER 2: is 5% dropout plausible?",
        "",
        "Protocols at https://example.org/trial define loss as two missed visits.",
      ) },
    ],
  },
  {
    name: "markdown hidden comments repeating the edited word", format: "markdown",
    hidden: ["table is in the appendix", "REVIEWER 2", "second look"],
    source: lines(
      "# Retention",
      "",
      "Overall dropout was modest <!-- dropout table is in the appendix --> in both arms, and dropout did not differ by site.",
      "",
      "<!-- REVIEWER 2: is 5% dropout plausible?",
      "Give dropout a second look. -->",
      "",
      "Sites with high dropout were retained.",
      "",
    ),
    steps: [
      { text: "dropout", nth: 1, type: "attrition", expected: lines(
        "# Retention",
        "",
        "Overall dropout was modest <!-- dropout table is in the appendix --> in both arms, and attrition did not differ by site.",
        "",
        "<!-- REVIEWER 2: is 5% dropout plausible?",
        "Give dropout a second look. -->",
        "",
        "Sites with high dropout were retained.",
        "",
      ) },
      { text: "dropout", nth: 1, type: "loss", expected: lines(
        "# Retention",
        "",
        "Overall dropout was modest <!-- dropout table is in the appendix --> in both arms, and attrition did not differ by site.",
        "",
        "<!-- REVIEWER 2: is 5% dropout plausible?",
        "Give dropout a second look. -->",
        "",
        "Sites with high loss were retained.",
        "",
      ) },
    ],
  },
  {
    name: "quarto hidden comments around an executable cell", format: "quarto",
    hidden: ["table is in the appendix", "REVIEWER 2"],
    source: lines(
      "---",
      "title: Retention",
      "# dropout draft, do not circulate",
      "format: html",
      "---",
      "",
      "Overall dropout was modest <!-- dropout table is in the appendix --> in both arms, and dropout did not differ by site.",
      "",
      "```{r}",
      "#| echo: false",
      "# dropout by arm",
      "table(d$arm, d$dropout)",
      "```",
      "",
      "<!-- REVIEWER 2: is 5% dropout plausible? -->",
      "",
      "Sites with high dropout were retained.",
      "",
    ),
    steps: [
      { text: "dropout", nth: 1, type: "attrition", expected: lines(
        "---",
        "title: Retention",
        "# dropout draft, do not circulate",
        "format: html",
        "---",
        "",
        "Overall dropout was modest <!-- dropout table is in the appendix --> in both arms, and attrition did not differ by site.",
        "",
        "```{r}",
        "#| echo: false",
        "# dropout by arm",
        "table(d$arm, d$dropout)",
        "```",
        "",
        "<!-- REVIEWER 2: is 5% dropout plausible? -->",
        "",
        "Sites with high dropout were retained.",
        "",
      ) },
      { text: "dropout", nth: 1, type: "loss", expected: lines(
        "---",
        "title: Retention",
        "# dropout draft, do not circulate",
        "format: html",
        "---",
        "",
        "Overall dropout was modest <!-- dropout table is in the appendix --> in both arms, and attrition did not differ by site.",
        "",
        "```{r}",
        "#| echo: false",
        "# dropout by arm",
        "table(d$arm, d$dropout)",
        "```",
        "",
        "<!-- REVIEWER 2: is 5% dropout plausible? -->",
        "",
        "Sites with high loss were retained.",
        "",
      ) },
    ],
  },
];

const currentText = page => page.evaluate(() => window.currentText());

// Select a visible occurrence, or place a caret inside it. Returns the mark
// names just inside that position, or null when there is no such occurrence.
async function place(page, { text, nth, at = null }) {
  return page.evaluate(({ text, nth, at }) => {
    const view = document.querySelector(".pm-paper").pmEditor;
    const { doc, selection, tr } = view.state;
    const found = [];
    doc.descendants((node, pos) => {
      if (!node.isText) return;
      for (let index = node.text.indexOf(text); index >= 0; index = node.text.indexOf(text, index + text.length)) {
        found.push({ from: pos + index, marks: node.marks.map(mark => mark.type.name).sort() });
      }
    });
    const match = found[nth];
    if (!match) return null;
    const from = match.from + (at ?? 0);
    const to = at == null ? match.from + text.length : from;
    // After an object edit the current selection is a NodeSelection, so take
    // the TextSelection class from a selection made inside the text.
    const TextSelection = selection.constructor.near(doc.resolve(from)).constructor;
    view.dispatch(tr.setSelection(TextSelection.create(doc, from, to)));
    view.focus();
    return match.marks;
  }, { text, nth, at });
}

async function perform(page, step, label) {
  if (step.object) {
    const atom = page.locator(".ProseMirror .pm-raw-inline").filter({ hasText: step.object }).nth(step.nth);
    await atom.click();
    const dialog = page.locator(".pm-object-editor");
    const input = dialog.locator("textarea");
    await input.waitFor();
    assert.equal(await input.inputValue(), step.object, `${label}: the dialog opens on the exact native source`);
    await input.fill(step.source);
    await dialog.locator("button").first().click();
    return;
  }
  const marks = await place(page, step);
  assert.notEqual(marks, null, `${label}: visible occurrence ${step.nth} of ${JSON.stringify(step.text)} is editable`);
  if (step.marks) assert.deepEqual(marks, step.marks, `${label}: nested styles at ${JSON.stringify(step.text)}`);
  if (step.press) await page.keyboard.press(step.press);
  else await page.keyboard.type(step.type);
}

async function runCase(page, spec) {
  await page.evaluate(({ format, source }) => window.mountCustomPaper(format, source), { format: spec.format, source: spec.source });
  const editor = page.locator(".pm-paper .ProseMirror");
  await editor.waitFor();
  assert.equal(await currentText(page), spec.source, `${spec.name}: mounting leaves the source unchanged`);
  const assertHidden = async when => {
    if (!spec.hidden) return;
    const visible = await editor.innerText();
    for (const phrase of spec.hidden) assert.ok(!visible.includes(phrase), `${spec.name}: ${JSON.stringify(phrase)} stays hidden ${when}`);
  };
  await assertHidden("on mount");

  for (const [index, step] of spec.steps.entries()) {
    const label = `${spec.name}, step ${index + 1}`;
    if (index) await page.waitForTimeout(1100); // Keep each step in its own undo group.
    await perform(page, step, label);
    assert.equal(await currentText(page), step.expected, `${label}: exact native source`);
  }
  await assertHidden("after editing");

  for (let index = spec.steps.length - 1; index >= 0; index--) {
    await page.keyboard.press("Control+z");
    const expected = index ? spec.steps[index - 1].expected : spec.source;
    assert.equal(await currentText(page), expected, `${spec.name}: undo of step ${index + 1}`);
  }
  await assertHidden("after undo");
}

/** Run every held-out case on a page served by prosemirror-browser.mjs, then report all failures together. */
export async function runHeldoutCases(page) {
  const failures = [];
  for (const spec of cases) {
    try { await runCase(page, spec); }
    catch (error) { failures.push(new Error(`${spec.name}: ${error.message}`, { cause: error })); }
  }
  if (failures.length) {
    throw new AggregateError(failures, `${failures.length} of ${cases.length} held-out cases failed\n\n${failures.map(error => error.message).join("\n\n")}`);
  }
}
