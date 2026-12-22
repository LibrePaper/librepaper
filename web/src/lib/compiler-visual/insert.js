import { parseDocument } from "./source/parse.js";
import { planCitation } from "./source/citations.js";
import { planDisplayMath } from "./source/display.js";
import { compileSourceEdits } from "../source-edits.js";

// Both planners require a literal field in the current source. The host
// separately verifies the compiler's mapping and the picker revision.
export function insertPlan(source, format, range, key = null) {
  if (format === "html") return null;
  const snapshot = parseDocument(source, format);
  const plan = key === null ? planDisplayMath(snapshot, range) : planCitation(snapshot, range, key);
  if (!plan || compileSourceEdits(source, plan.changes)?.source !== plan.source) return null;
  return plan;
}
