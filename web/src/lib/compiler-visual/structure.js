import { parseDocument } from "../prosemirror-v2/parse.js";
import { planEdit } from "../prosemirror-v2/model.js";
import { htmlStructure } from "./html-structure.js";

// Only structural keystrokes need a native edit plan. Use the compiler's
// current source offset, never a text search or the rendered block order.
export function structure(project, file, offset, action) {
  const source = project.texts[file];
  if (file !== (project.active ?? project.main) || typeof source !== "string" ||
      !Number.isInteger(offset) || offset < 0 || offset > source.length ||
      !["split", "join", "next"].includes(action)) return null;
  if (/\.html?$/i.test(file)) return htmlStructure(project, file, offset, action);
  const format = ({ md: "markdown", markdown: "markdown", qmd: "quarto", typ: "typst", tex: "latex", org: "org" })[file.split(".").pop().toLowerCase()];
  if (!format) return null;
  if (format === "latex" && action === "split") {
    const line = source.slice(source.lastIndexOf("\n", offset) + 1, offset);
    if (/^\s*\\(?:title|author)\b/i.test(line)) return null;
  }
  const snapshot = parseDocument(source, format, { caret: offset });
  const fields = snapshot.fields.filter(f => f.from <= offset && f.to >= offset &&
    (action !== "join" || f.from === offset) && (action !== "next" || f.to === offset));
  if (fields.length !== 1) return null;
  const [field] = fields;
  const split = action === "split";
  const op = { kind: split ? "split" : "join", id: field.id, from: offset - field.from,
    side: action === "next" ? "next" : undefined };
  let plan = planEdit(snapshot, op);
  // In the middle of a list Enter on an empty item breaks the list in two.
  if (split && !plan && field.kind === "item" && !field.text)
    plan = planEdit(snapshot, { ...op, kind: "join" });
  if (!plan) return null;
  if (field.kind === "item" && (action === "join" || !field.text)) return { ...plan, result: "paragraph" };
  if (action === "join" && !field.text) {
    const next = parseDocument(plan.source, format, { caret: plan.caret });
    if (next.fields.some(f => f.kind === "item" && f.to === plan.caret)) return { ...plan, result: "mergeList" };
  }
  return plan;
}
