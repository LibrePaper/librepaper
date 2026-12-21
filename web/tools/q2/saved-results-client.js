import { q2Draft } from "../../src/lib/compiler-visual/q2.js";

import { render as renderHtml } from "../../src/lib/renderers.js";

export async function render({ main, texts, record, direct }) {
  const tree = { main, texts, quartoResults: record };
  const before = JSON.stringify(tree);
  const project = "saved-results-trial";
  const html = direct ? await q2Draft(project, tree) : (await renderHtml(tree, "Saved results trial", {
    project, format: "html", buildPreferences: { output: "html" },
  }))?.html;
  if (JSON.stringify(tree) !== before) throw Error("Q2 draft mutated its render tree");
  if (direct && html === null) return null;
  if (typeof html !== "string") throw Error("Q2 draft did not return HTML");
  const doc = new DOMParser().parseFromString(html, "text/html");
  const outputs = [...doc.querySelectorAll(".lp-cell-output")];
  return {
    houseStyle: Boolean(doc.querySelector("style[data-lp-house]")),
    prose: doc.body.textContent.replace(/\s+/g, " ").trim(),
    outputs: outputs.map(element => element.textContent.replace(/\s+/g, " ").trim()),
    note: doc.querySelectorAll(".lp-results-note").length,
    stale: doc.querySelectorAll(".lp-cell-output-stale").length,
    inline: [...doc.querySelectorAll(".lp-inline-output")].map(element => element.textContent.trim()),
    png: outputs.flatMap(element => [...element.querySelectorAll('img[src^="data:image/png;base64,"]')]).length,
    table: outputs.some(element => [...element.querySelectorAll("table")].some(table => table.textContent.includes("trial-row"))),
    hostile: outputs.some(element => element.querySelector("script, iframe, svg, object, [onerror], [onclick], a[href^='javascript:'], img[src^='http']")),
  };
}
