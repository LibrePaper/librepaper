import { readFileSync } from "node:fs";
import { styleDelimiter } from "../../../src/lib/prosemirror-shared/styles.js";
import { replay } from "./replay.mjs";

const cases = [];
export default cases;

const formats = ["markdown", "quarto", "latex", "typst", "html"];
const originals = ["01-writer", "02-formatting", "08-architect", "10-multilingual", "13-breakage"]
  .map(name => JSON.parse(readFileSync(new URL("./recordings/workflow-" + name + ".json", import.meta.url), "utf8")));

const select = (text, from = 0, to = text.length, occurrence = 0) => ["select", text, from, to, occurrence];
const type = text => ["type", text];
const key = value => ["key", value];
const paragraph = (text, present = true) => ["paragraph", text, present];

function shows(selector, content) {
  return async ({ paper }) => {
    await paper.locator(selector).filter({ hasText: content }).first().waitFor();
  };
}

function after(steps, ...assertions) {
  return async env => {
    await replay(env, steps);
    for (const assertion of assertions) await assertion(env);
  };
}

function recorded(id, format, body, expected, ...sequence) {
  cases.push({
    id, format, body, expected,
    async run(env) {
      for (const part of sequence) await part(env);
    },
  });
}

for (const format of formats) {
  const tag = (name, text) => "<" + name + ">" + text + "</" + name + ">";
  const p = text => format === "html" ? tag("p", text) : text;
  const join = (...blocks) => blocks.join(format === "html" ? "" : "\n\n");
  const prose = (...lines) => join(...lines.map(p));
  const heading = (level, text) => {
    if (format === "html") return tag("h" + level, text);
    if (format === "latex") return (level === 1 ? "\\section{" : "\\subsection{") + text + "}";
    return (format === "typst" ? "=" : "#").repeat(level) + " " + text;
  };
  const mark = (kind, text) => {
    if (format === "html") return tag(kind === "strong" ? "strong" : "em", text);
    const [open, close] = styleDelimiter(format, kind);
    return open + text + close;
  };
  const bold = text => mark("strong", text);
  const italic = text => mark("em", text);

  for (const fixture of originals) {
    if (fixture.format === format) continue;
    const { id, steps } = fixture;
    const add = (body, expected, ...parts) => recorded(id, format, body, expected, ...parts);
    if (id === "workflow-01-writer" || id === "workflow-13-breakage") {
      const finalParagraph = id === "workflow-01-writer"
        ? "The sun rose. The mist lifted."
        : "Log the afternoon readings.";
      add(prose(...fixture.body.split("\n\n")), prose(...fixture.expected.split("\n\n")),
        after([...steps, paragraph(finalParagraph)]));
    } else if (id === "workflow-02-formatting") {
      add(prose("Today " + bold("Alpha Beta Gamma") + " again.", "Review the summary."),
        prose("Today " + bold("Alpha " + italic("Beta") + " Gamma") + " again.",
          "Review the " + bold("report") + "."),
        after(steps.slice(0, 2), shows("strong em, em strong", "Beta")),
        after(steps.slice(2), shows("strong", "report")));
    } else if (id === "workflow-08-architect") {
      const sections = (level, title, noun) => join(
        heading(1, "Results"), heading(level, title), p("All three samples remained stable overnight."),
        heading(1, "Appendix"), p("Raw " + noun + " follow."));
      add(sections(2, "Notes", "measurements"), sections(1, "Observations", "trials"),
        after(steps.slice(0, 2), shows(format === "quarto" && process.env.UX_Q2 === "1" ? "h1" : "h1,h2", "Notes")),
        after(steps.slice(2), shows("h1,h2", "Observations"), shows("p", "All three samples remained stable overnight.")));
    } else {
      const document = (title, french) => join(heading(1, title), p(french));
      add(document("实验环境", "Relire le résumé avant de publier."),
        document("实验方法", "Relire la synthèse avant de publier."),
        after(steps.slice(0, 2), shows("h1,h2", "实验方法")),
        after([...steps.slice(2), paragraph("Relire la synthèse avant de publier.")]));
    }
  }

  const journey = (name, body, expected, ...steps) =>
    recorded("journey-" + name, format, body, expected, ...steps);
  journey("field-log-correction",
    prose("North recorded calm seas.", "South recorded calm seas."),
    prose("North reported calm seas.", "South recorded rough seas."),
    after([select("calm", 4, 0, 1), type("rough"), paragraph("South recorded rough seas."),
      paragraph("North recorded calm seas."), select("recorded"), type("reported"),
      paragraph("North reported calm seas.")]));

  journey("publication-proof",
    prose("Proofs arrive Tuesday.", "The final copy goes to print."),
    prose("Proofs arrive Thursday.", "The final copy goes to press."),
    after([select("Tuesday"), type("Thursday"), paragraph("Proofs arrive Thursday."),
      ["wait", 1200], select("print"), type("web"), paragraph("The final copy goes to web."),
      key("Control+z"), paragraph("The final copy goes to print."),
      paragraph("Proofs arrive Thursday."), select("print"), type("press"),
      paragraph("The final copy goes to press.")]));

  journey("exhibition-label",
    join(heading(2, "Winter gallery"), p("The model shows a small harbour.")),
    join(heading(2, "Spring gallery"), p("The model shows a tidal harbour.")),
    after([select("Winter"), type("Spring")], shows("h2,h3", "Spring gallery")),
    after([select("small"), type("tidal"), paragraph("The model shows a tidal harbour.")]));

  journey("programme-emphasis",
    prose("Opening remarks begin at noon.", "The closing discussion follows."),
    prose(bold("Opening") + " remarks begin at dawn.", "The closing discussion follows."),
    after([select("Opening", 7, 0), key("Control+b")], shows("strong", "Opening")),
    after([select("noon"), type("dawn"), paragraph("Opening remarks begin at dawn."),
      paragraph("The closing discussion follows.")], shows("strong", "Opening")));
}
