// Syntax checks for the source editor. Each format has a pure check that reads
// the parse tree; this file picks the check for the file's language, turns its
// problems into lint diagnostics, and reruns them as the tree changes.
//
// Typst is not checked here: its compiler reports syntax errors as you type.

import { linter } from "@codemirror/lint";
import { ensureSyntaxTree, language, syntaxTree } from "@codemirror/language";
import { m } from "../paraglide/messages.js";
import { bibtexProblems } from "./bibtex.js";
import { markdownProblems } from "./markdown.js";
import { orgProblems } from "./org.js";
import { htmlProblems } from "./html.js";
import { latexProblems } from "./latex.js";

/** @typedef {import("@codemirror/state").EditorState} EditorState */
/** @typedef {import("@codemirror/lint").Diagnostic} LintDiagnostic */
/** @typedef {{ code: string, from: number, to: number, name?: string }} SourceProblem */

// The check for each language, by its CodeMirror language name. Markdown and
// Quarto both use the frontmatter language, so both get the Markdown check.
const checks = new Map([
  ["bibtex", bibtexProblems],
  ["latex", latexProblems],
  ["org", orgProblems],
  ["html", htmlProblems],
  ["yaml-frontmatter", markdownProblems],
]);

// Problems that are certain to break the file. The rest are warnings.
const errorCodes = new Set([
  "unclosed-entry",
  "missing-comma",
  "unclosed-environment",
  "unclosed-brace",
  "unclosed-math",
  "invalid-yaml",
]);

/**
 * The problems in the editor's file, or null when its language has no check.
 * The check runs only on a complete tree, so an unfinished parse gives none.
 * @param {EditorState} state
 * @returns {SourceProblem[] | null}
 */
export function sourceProblems(state) {
  const check = checks.get(state.facet(language)?.name ?? "");
  if (!check) return null;
  const tree = ensureSyntaxTree(state, state.doc.length, 100);
  if (!tree || tree.length < state.doc.length) return [];
  return check(tree, state.doc.toString());
}

/**
 * The message for a problem, through Paraglide.
 * @param {SourceProblem} problem
 * @returns {string}
 */
export function messageOf({ code, name }) {
  switch (code) {
    case "unclosed-entry":
      return m.source_checks_unclosed_entry();
    case "missing-comma":
      return m.source_checks_missing_comma();
    case "missing-key":
      return m.source_checks_missing_key();
    case "duplicate-key":
      return m.source_checks_duplicate_key({ name: name ?? "" });
    case "unclosed-fence":
      return m.source_checks_unclosed_fence();
    case "unclosed-div":
      return m.source_checks_unclosed_div();
    case "invalid-yaml":
      return m.source_checks_invalid_yaml();
    case "unclosed-block":
      return m.source_checks_unclosed_block({ name: name ?? "" });
    case "unclosed-tag":
      return m.source_checks_unclosed_tag({ name: name ?? "" });
    case "unexpected-close":
      return m.source_checks_unexpected_close({ name: name ?? "" });
    case "unclosed-environment":
      return m.source_checks_unclosed_environment({ name: name ?? "" });
    case "unclosed-brace":
      return m.source_checks_unclosed_brace();
    case "unclosed-math":
      return m.source_checks_unclosed_math();
    default:
      return "";
  }
}

/**
 * The lint source for the editor's file. It reruns when the syntax tree
 * changes, for example when the parser finishes, as well as when the text
 * changes.
 * @returns {import("@codemirror/state").Extension}
 */
export function sourceChecks() {
  return linter(
    (view) => {
      const problems = sourceProblems(view.state) ?? [];
      return problems.map((problem) => /** @type {LintDiagnostic} */ ({
        from: problem.from,
        to: problem.to,
        severity: errorCodes.has(problem.code) ? "error" : "warning",
        source: "librepaper-syntax",
        message: messageOf(problem),
      }));
    },
    {
      delay: 750,
      needsRefresh: (update) => syntaxTree(update.state) !== syntaxTree(update.startState),
    },
  );
}
