// The Typst command line's log, read.
//
// A command run on this computer returns only what it printed. Typst prints a
// block for each error and each warning: `error: <message>` or
// `warning: <message>`, then a line such as `┌─ chapters/main.typ:4:7`, and
// hints as `= hint: <text>` or `= note: <text>`. Each block is reduced to one
// diagnostic in the shape the browser engines produce, so the gutter mark and
// the badge treat it like any other.

import { m } from "./paraglide/messages.js";

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const LOCATION = /┌─\s*([^:]+):(\d+):(\d+)/;
const BLOCK = /^(error|warning):(.*)$/;
const HINT = /^=\s*(?:hint|note):\s*(.*)$/;

/// The log without terminal colour codes, which a page would show as junk.
export function stripAnsi(log) {
  return String(log || "").replace(ANSI, "");
}

/// A one-line summary of a failed run: the first line that starts with
/// "error" in any case, without an `error:` label. A log with no such line
/// has no summary.
export function failureReason(log) {
  for (const raw of stripAnsi(log).split("\n")) {
    const line = raw.trim();
    const lower = line.toLowerCase();
    if (!lower.startsWith("error")) continue;
    const text = lower.startsWith("error:") ? line.slice(6).trim() : line;
    if (text) return text;
  }
  return null;
}

/// The diagnostics of a run: one per error or warning block, in log order.
/// `paths` are the project's files: a location is kept only when it names one
/// of them, so a tool that quotes a path on this computer cannot put it in the
/// page. A run that failed with no error block gets the general error last, so
/// a failure is always reported; a run that did not fail and printed no block
/// has no diagnostics.
export function parse(log, { paths = [], failed = true } = {}) {
  const known = new Set(paths);
  const blocks = [];
  let current = null;
  for (const raw of stripAnsi(log).split("\n")) {
    const line = raw.trim();
    const start = line.match(BLOCK);
    if (start) {
      current = {
        severity: start[1] === "error" ? "error" : "warning",
        message: start[2].trim(),
        hints: [],
        file: "",
        line: 0,
        column: 0,
      };
      blocks.push(current);
      continue;
    }
    if (!current) continue;
    const hint = line.match(HINT);
    if (hint) {
      current.hints.push(hint[1].trim());
      continue;
    }
    // The first location of a block that names a project file; a trace such
    // as "error occurred in this call" may name more, and is ignored.
    const at = line.match(LOCATION);
    if (!at || current.file) continue;
    const candidate = at[1].trim();
    if (!known.has(candidate)) continue;
    current.file = candidate;
    current.line = Number(at[2]);
    current.column = Number(at[3]);
  }
  // A run that succeeded made its output, so an `error:` line in it came
  // from something that recovered -- a wrapper command, say -- and only its
  // warnings are kept.
  const diagnostics = blocks.filter((block) => failed || block.severity === "warning").map((block) => ({
    ...block,
    end_line: block.line,
    end_column: block.column,
  }));
  if (failed && !diagnostics.some((diagnostic) => diagnostic.severity === "error")) {
    diagnostics.push({
      severity: "error",
      message: failureReason(log) ?? m.typst_log_command_failed(),
      hints: [],
      file: "",
      line: 0,
      column: 0,
      end_line: 0,
      end_column: 0,
    });
  }
  return diagnostics;
}
