// The TeX log, read.
//
// The log is parsed here, in JavaScript, and not in the engine crate, because
// the compiler is not our crate: there is no Rust on the other side of a LaTeX
// compile to hand us a diagnostic list the way typst's does. So this file is
// the one place in LibrePaper where a diagnostic is manufactured rather than
// received, and it emits `engine/src/diagnostic.rs`'s shape unchanged so that
// everything downstream -- the gutter mark, the underline, the badge -- cannot
// tell a LaTeX error from a typst one.
//
// TeX's log format is not a format. It is what a program printed in 1982 and
// has printed since, and every rule below is a rule about that printing:
//
//   - A line beginning `!` is an error. The line after the last hint is
//     `l.<n> <the text of the line>`, and `<n>` is where the error is, in the
//     file the parenthesis tracking says is open. TeX breaks that line at the
//     exact point where it stopped reading, so the text after `l.<n> ` also
//     says where on the line the error is: the column comes from it (see
//     `span`). When TeX did not print enough for that, the span is the whole
//     line.
//   - The advice TeX prints between a `!` and its `l.<n>` is not a hint when
//     it is boilerplate (`See the LaTeX manual...`, `Type H <return>...`, the
//     `...` line). The error's first hint is ours, from `LATE`, when TeX
//     noticed a mistake later than it was made.
//   - `(` followed by a path opens a file and `)` closes it. Parentheses also
//     appear inside messages and inside `[1]` page markers, so the tracking
//     is a scan for path-shaped openings rather than a bracket count.
//   - `LaTeX Warning:`, `Package <p> Warning:`, `Overfull \hbox`,
//     `Underfull \hbox` are warnings, with a line when the log gives one and
//     `line` 0 when it does not.
//   - Everything else is prose. A line this parser does not recognise is not
//     an error -- it is not anything -- and the raw log is one click from the
//     badge for whatever was missed.
//
// It is a pure function of the log string and of the tree's paths, which is
// what lets `latex-log-check.mjs` run it over every log in the corpus with no
// browser and no engine.

import { dirname, resolvePath } from "../completion/paths.js";
import { m } from "../paraglide/messages.js";

/// How many lines after a `!` a `l.<n>` may appear and still belong to it.
/// TeX prints the message, then its advice, then the line, and LaTeX's own
/// boilerplate pushes the line down: `! LaTeX Error:` is followed by a blank
/// line, the "See the LaTeX manual" line, the "Type H <return>" line, the
/// `...` line and another blank, so the `l.<n>` is six lines after the `!`.
/// Twelve leaves room for the longer advice. A later `!` still ends the
/// search, whatever the distance, so a window this wide cannot claim the
/// line of an error that comes after it -- an emergency stop, usually.
const LINE_WITHIN = 12;

/// TeX's advice lines, which are boilerplate and not hints: they say nothing
/// the message does not, and they are what pushes the `l.<n>` down the page.
/// Each is matched against the line with its surrounding spaces removed.
const BOILERPLATE = [
  /^See the LaTeX manual or LaTeX Companion for explanation\.$/,
  /^See the .+ documentation for explanation\.$/,
  /^Type\s+H\s+<return>\s+for immediate help\.$/,
  /^\.\.\.$/,
  /^Enter file name:$/,
];

/// The warnings, as a table. Each entry says how to recognise the line, what
/// the message is, and where to look for a line number. Adding a warning is
/// adding a row.
const WARNINGS = [
  {
    // `Overfull \hbox (12.3pt too wide) in paragraph at lines 3--6`
    // `Overfull \vbox (5.0pt too high) detected at line 12`
    match: /^(Overfull|Underfull) \\(hbox|vbox) \(/,
    line: /at lines? (\d+)/,
  },
  {
    // `Package hyperref Warning: Token not allowed ... on input line 42.`
    match: /^Package [^ ]+ Warning:/,
    line: /on input line (\d+)/,
  },
  {
    // `LaTeX Warning: Reference `fig:one' on page 1 undefined on input line 8.`
    match: /^(LaTeX|Class [^ ]+) Warning:/,
    line: /on input line (\d+)/,
  },
];

/// The errors TeX notices after the mistake that caused them, as a table. TeX
/// reports the symptom where it found it, which is often not where the cause
/// is, so each of these gets our own explanation as the error's first hint,
/// ahead of TeX's own lines. Adding one is adding a row.
const LATE = [
  {
    // `! Missing $ inserted.` -- an unclosed `$`, or `^` or `_` outside math.
    match: /^Missing \$ inserted/,
    hint: () => m.latex_log_hint_missing_dollar(),
  },
  {
    // `! File ended while scanning use of \foo.` and `! Runaway argument?`
    match: /^(File ended while scanning use of|Runaway argument)/,
    hint: () => m.latex_log_hint_runaway(),
  },
  {
    // `! Paragraph ended before \foo was complete.`
    match: /^Paragraph ended before/,
    hint: () => m.latex_log_hint_paragraph_ended(),
  },
  {
    // `! LaTeX Error: \begin{a} on input line 3 ended by \end{b}.`
    // `! \begin{a} ended by \end{b}.`
    match: /^(LaTeX Error: )?\\begin\{[^}]*\}( on input line \d+)? ended by \\end\{/,
    hint: () => m.latex_log_hint_environment_mismatch(),
  },
];

/// Everything the log has to say about a compile, as diagnostics.
///
/// `main` is the tree's main path, used to resolve relative paths and report it as
/// the empty file the way `diagnostic.rs` asks. `paths` is the tree's paths,
/// so that a file the log names by a form the tree does not use -- `./x.tex`
/// for `x.tex`, `chapters/01` for `chapters/01.tex` -- is reported as the
/// path the editor can actually open.
export function parse(log, { main = "main.tex", paths = [] } = {}) {
  const lines = unwrap(log);
  const known = new Set(paths);
  const diagnostics = [];
  const open = []; // the parenthesis stack: files TeX has entered

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    track(line, open, known, main);

    if (line.startsWith("!")) {
      diagnostics.push(error(lines, i, open, main, known));
      continue;
    }
    const rule = WARNINGS.find((one) => one.match.test(line));
    if (rule) {
      // A warning's own line may be wrapped onto the next one, and the line
      // number often sits there rather than on the first line.
      const text = [line, lines[i + 1] || ""].join(" ");
      const at = text.match(rule.line);
      diagnostics.push(
        place({
          severity: "warning",
          message: clean(line),
          hints: [],
          ...where(current(open, main), at ? Number(at[1]) : 0),
        }),
      );
    }
  }
  return diagnostics;
}

/// One `!` line and whatever belongs to it.
function error(lines, at, open, main, known) {
  const message = clean(lines[at].replace(/^!\s*/, ""));
  const hints = [];
  let line = 0;
  let marker = -1;
  for (let i = at + 1; i < lines.length && i <= at + LINE_WITHIN; i++) {
    const next = lines[i];
    // A second `!` ends the first error, whatever else was coming.
    if (next.startsWith("!")) break;
    const found = next.match(/^l\.(\d+)/);
    if (found) {
      line = Number(found[1]);
      marker = i;
      break;
    }
    // The spec's rule: the hints are the lines between the `!` and the
    // `l.<n>`. Blank lines, TeX's own trailing spaces and its boilerplate
    // are not hints.
    const hint = clean(next);
    if (hint && !BOILERPLATE.some((one) => one.test(hint))) hints.push(hint);
  }
  // A `!` with no `l.<n>` within reach has no place in any source; it is
  // reported spanless rather than guessed at.
  if (!line) hints.length = Math.min(hints.length, 3);
  // Our own explanation goes first, so that it is what a reader sees before
  // TeX's account of the symptom.
  const late = LATE.find((one) => one.match.test(message));
  if (late) hints.unshift(late.hint());
  const file = current(open, main);
  const columns = line && file !== OUTSIDE ? span(lines, at, marker, message) : null;
  return place({
    severity: "error",
    message,
    hints,
    ...where(file, line),
    column: columns?.column,
    end_column: columns?.end_column,
  });
}

/// Where on its `l.<n>` line TeX stopped reading, as a 1-based column and an
/// exclusive end column, or `null` when the log does not say.
///
/// TeX prints the source line up to the point it had reached, so the text
/// after `l.<n> ` (`read`) is the source line's own prefix, and its length is
/// the column. The line below it holds the rest, which is not used. Three
/// shapes say nothing usable: an empty `read` (the error was at the end of
/// the line, or TeX inserted text there), a `...` (TeX cut a long line), and a
/// `^^` (TeX escaped a byte, so the printed text is longer than the source).
/// Those keep the whole-line span.
///
/// An undefined control sequence is underlined by its name. TeX's context
/// lines say which name it was (`<recently read> \foo`), and that name is
/// found in `read`; if it is not there, the last token TeX read is used.
function span(lines, at, marker, message) {
  const read = lines[marker].replace(/^l\.\d+ ?/, "");
  if (!read || read.startsWith("...") || read.includes("^^")) return null;

  if (message.startsWith("Undefined control sequence.")) {
    const context = lines
      .slice(at + 1, marker)
      .filter((one) => clean(one))
      .pop();
    const name = (context && lastControlSequence(context)) || endingControlSequence(read);
    const found = name ? named(read, name) : -1;
    if (found >= 0) return { column: found + 1, end_column: found + name.length + 1 };
  }

  // Any other error: TeX stopped just after the last token it read, so that
  // token is what the error is about. A control sequence is a whole token,
  // and a braced group is taken whole with the command it belongs to --
  // `\begin{foo}`, not its closing brace. Anything else is its last
  // character.
  const last = endingControlSequence(read);
  if (last) return { column: read.length - last.length + 1, end_column: read.length + 1 };
  const group = groupStart(read);
  if (group >= 0) return { column: group + 1, end_column: read.length + 1 };
  return { column: read.length, end_column: read.length + 1 };
}

/// Where the braced group `read` ends with begins, including a control
/// sequence written right before its `{`, or -1 when `read` does not end
/// with a balanced group.
function groupStart(read) {
  if (!read.endsWith("}")) return -1;
  let depth = 0;
  for (let i = read.length - 1; i >= 0; i--) {
    // `\{` and `\}` are characters, not group delimiters.
    if (escaped(read, i)) continue;
    if (read[i] === "}") depth++;
    else if (read[i] === "{" && --depth === 0) {
      const command = read.slice(0, i).match(ENDING_CONTROL);
      return command && /^\\[A-Za-z@]+$/.test(command[0]) ? i - command[0].length : i;
    }
  }
  return -1;
}

/// The file and line of a diagnostic. Inside a file from outside the project
/// the line is the package's, so the diagnostic has no place in the source and
/// is left to the panel.
function where(file, line) {
  return file === OUTSIDE ? { file: "", line: 0 } : { file, line };
}

/// A control sequence: a backslash and letters, or a backslash and one other
/// character. `\'` and `\\` are control sequences too.
const CONTROL = /\\(?:[A-Za-z@]+|[^A-Za-z@])/g;
const ENDING_CONTROL = /\\(?:[A-Za-z@]+|[^A-Za-z@])$/;

/// The last control sequence in a line of text, or `null`.
function lastControlSequence(text) {
  const all = text.match(CONTROL);
  return all ? all[all.length - 1] : null;
}

/// The control sequence a line of text ends with, or `null`.
function endingControlSequence(text) {
  const found = text.match(ENDING_CONTROL);
  return found ? found[0] : null;
}

/// The index of the last place `name` occurs in `read` as a whole control
/// sequence, or -1. An alphabetic name must not run on into a letter:
/// `\foo` is not the start of `\foobar`.
function named(read, name) {
  const alphabetic = /^\\[A-Za-z@]+$/.test(name);
  let at = read.lastIndexOf(name);
  while (at >= 0) {
    if (!alphabetic || !/[A-Za-z@]/.test(read.charAt(at + name.length))) return at;
    at = at > 0 ? read.lastIndexOf(name, at - 1) : -1;
  }
  return -1;
}

/// Whether the character at `i` is escaped: preceded by an odd number of
/// backslashes, so `\{` is a brace character and `\\{` a line break and a group.
function escaped(text, i) {
  let count = 0;
  for (let j = i - 1; j >= 0 && text[j] === "\\"; j--) count++;
  return count % 2 === 1;
}

/// A diagnostic in `diagnostic.rs`'s shape. A column and an end column come
/// from the `l.<n>` line when `span` can read them. Otherwise the span is the
/// whole line: column 1, and an end that is the same line with column 0,
/// which every surface already reads as "to the end". Warnings have no column
/// and always take that whole-line span.
/** @param {{severity: string, message: string, hints: string[], file: string, line: number, column?: number, end_column?: number}} diagnostic */
function place({ severity, message, hints, file, line, column, end_column }) {
  return {
    severity,
    message,
    hints,
    file,
    line,
    column: column ?? (line ? 1 : 0),
    end_line: line,
    end_column: end_column ?? 0,
  };
}

/// The file the log is inside, as a path of the tree, or `""` for the main
/// file -- which is what `diagnostic.rs` means by an empty `file`.
function current(open, main) {
  for (let i = open.length - 1; i >= 0; i--) {
    if (open[i] === OUTSIDE) return OUTSIDE;
    if (open[i] && open[i] !== main) return open[i];
    if (open[i] === main) return "";
  }
  return "";
}

// TeX opens a file with `(` and a path and closes it with `)`, and does both
// several times on one line, mixed in with page markers and font names. This
// walks the line character by character, which is the only way that does not
// mistake a `)` in a message for a file closing -- and even then it is
// approximate, which is why an unmatched `)` pops nothing rather than
// throwing.
function track(line, open, known, main) {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "(") {
      let j = i + 1;
      while (j < line.length && !" ()[]{}".includes(line[j])) j++;
      const raw = line.slice(i + 1, j);
      open.push(raw ? normalise(raw, known, main) : null);
      i = j - 1;
    } else if (c === ")") {
      open.pop();
    }
  }
}

/// The path the tree knows, from the path TeX printed. TeX writes `./x.tex`
/// for a file beside the document and drops the extension in some places, and
/// an absolute path for anything out of the distribution. That one is
/// `OUTSIDE`: an `l.<n>` read while it is open is a line of a package, not of
/// the document, and claiming it would mark an unrelated line of the file
/// underneath. Anything else the tree does not know -- prose in parentheses,
/// usually -- is `null`, so it neither names a diagnostic nor hides the file
/// underneath it.
function normalise(raw, known, main) {
  const path = raw.replace(/^\.\//, "");
  if (!/^(\/|[A-Za-z]:[\\/])/.test(path)) {
    const relative = resolvePath(dirname(main), path);
    if (known.has(relative) || relative === main) return relative;
    if (known.has(relative + ".tex")) return relative + ".tex";
    return path === main ? main : null;
  }
  // A command given the document by its absolute path prints it that way.
  const slashed = path.replace(/\\/g, "/");
  for (const one of [main, ...known]) {
    if (one && (slashed.endsWith(`/${one}`) || slashed.endsWith(`/${one}.tex`))) return one;
  }
  return OUTSIDE;
}

/// The file TeX is in is not one of the project's: a package, a class, a font
/// definition. See `normalise`.
const OUTSIDE = Symbol("outside");

/// TeX wraps its log at 79 columns with no continuation marker, which turns
/// one message into two lines and hides a line number in the middle of a
/// word. Joining a line to the next when the first is exactly at the wrap
/// width is the standard reading of that, and it is what makes
/// `on input line 9.` findable when the wrap fell inside it.
function unwrap(log) {
  const raw = log.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  // Whether the previous *raw* line was full, not whether the line built so
  // far is long. Testing the accumulated line instead would join the whole
  // rest of the log onto the first wide path TeX printed, and every file
  // opened after it would be invisible to the parenthesis tracking.
  let continued = false;
  for (const line of raw) {
    if (continued && out.length && line && !line.startsWith("!")) {
      out[out.length - 1] += line;
    } else {
      out.push(line);
    }
    continued = line.length === WRAP;
  }
  return out;
}

/// TeX's `max_print_line`, and so the width at which it breaks a log line
/// with no continuation marker of any kind.
const WRAP = 79;

const clean = (text) => text.replace(/\s+$/, "").trim();

/// Whether the log asks to be run again -- an undefined reference, a moved
/// label, a table of contents that changed. This is not a diagnostic; it is
/// what makes `compile` run a second and third pass instead of always running
/// three, which on a document of any size is seconds saved on every keystroke
/// that did not move a label.
export function rerun(log) {
  return (
    /Rerun to get|Rerun LaTeX|Please rerun|Label\(s\) may have changed/.test(log) ||
    /LaTeX Warning: (Reference|Citation) .* undefined/.test(log)
  );
}

/// Whether the log says BibTeX has work to do: a citation the document made
/// and no bibliography to resolve it from yet.
export function needsBibtex(log) {
  return /LaTeX Warning: Citation .* undefined/.test(log) || /No file .*\.bbl\./.test(log);
}
