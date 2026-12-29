// CodeMirror keeps one list of lint marks per editor, and every write replaces
// it. Two writers share that list: the compile's errors, which the editor
// draws, and the editor's own checks, whose lint sources are named
// "librepaper-...". This module tells the two apart and reads where each mark
// is now.

import { forEachDiagnostic, linter } from "@codemirror/lint";

/** Whether a mark comes from the editor's own checks, not from a compile. */
export const isCheck = (diagnostic) => String(diagnostic?.source || "").startsWith("librepaper-");

/** Document order: by start, then by end. One order everywhere, so that two equal lists compare equal. */
export const byPlace = (a, b) => a.from - b.from || a.to - b.to;

/**
 * The marks the view holds, split by writer. Each mark carries its current
 * position: the positions on the diagnostic itself are those of the render
 * that made it, and stale after any edit. The range is kept inside the
 * document, with `from <= to`, even when an edit deleted the text under it.
 */
export function heldMarks(state) {
  const checks = [];
  const compile = [];
  const length = state.doc.length;
  forEachDiagnostic(state, (diagnostic, from, to) => {
    const start = Math.min(Math.max(from, 0), length);
    const end = Math.min(Math.max(to, start), length);
    (isCheck(diagnostic) ? checks : compile).push({ ...diagnostic, from: start, to: end });
  });
  // CodeMirror hands them over in the order they end.
  return { checks: checks.sort(byPlace), compile: compile.sort(byPlace) };
}

// Lint runs all of its sources together and replaces the marks with their
// combined result in one dispatch. So when the checks run, they would drop the
// compile's marks. This source hands those marks back unchanged, so a run of
// the checks keeps them.
export const keepCompileMarks = linter((view) => heldMarks(view.state).compile);
