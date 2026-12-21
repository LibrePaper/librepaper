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

export async function visualEdits({ main, texts, record, active, expected }) {
  const { compilerPage } = await import("../../src/lib/compiler-visual/engine.js");
  const { validate } = await import("../../src/lib/compiler-visual/contract.js");
  const project = { main, active, texts, quartoResults: record };
  const page = await compilerPage(project);
  if (!page?.map) throw Error("Compiler Visual returned no saved-results map");
  const doc = new DOMParser().parseFromString(page.html, "text/html");
  const { runs } = validate(doc, page.map, project);
  if (!doc.querySelector(".lp-inline-output") || !doc.querySelector(".lp-cell-output")) {
    throw Error("Compiler Visual omitted saved results");
  }
  for (const node of runs.keys()) {
    if (node.parentElement.closest(".lp-inline-output, .lp-cell-output, .lp-results-note")) {
      throw Error("Saved output acquired a source association");
    }
  }
  const changed = { ...project, texts: { ...texts, [active]: texts[active] + "\nChanged after compilation.\n" } };
  if (validate(doc, page.map, changed).runs.size) throw Error("A stale map authorized source associations");

  return expected.map(needle => {
    const candidates = [];
    for (const [node, associations] of runs) {
      const start = node.data.indexOf(needle);
      if (start < 0) continue;
      const end = start + needle.length;
      let cursor = start;
      let from;
      let to;
      for (const run of associations) {
        if (run.end <= cursor || run.start >= end) continue;
        if (!run.editable || run.file !== active || run.origin !== "literal" || run.start > cursor) break;
        const sourceStart = run.from + cursor - run.start;
        if (to != null && sourceStart !== to) break;
        from ??= sourceStart;
        cursor = Math.min(end, run.end);
        to = run.from + cursor - run.start;
        if (cursor === end) {
          const source = texts[run.file];
          candidates.push({ file: run.file, from, to, text: source.slice(0, from) + "Edited" + source.slice(to) });
          break;
        }
      }
    }
    if (candidates.length !== 1) throw Error(`Expected one editable source range for "${needle}", got ${candidates.length}`);
    return candidates[0];
  });
}
