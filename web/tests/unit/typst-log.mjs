// The Typst command line's log, read into the diagnostics the browser engines
// produce. A port of the rules the desktop app used to apply itself.
import assert from "node:assert/strict";
import test from "node:test";
import { failureReason, parse, stripAnsi } from "../../src/lib/typst-log.js";

test("a location is kept only when it names a project file", () => {
  const [diagnostic] = parse("error: unknown function\n┌─ main.typ:4:7", { paths: ["main.typ"] });
  assert.equal(diagnostic.severity, "error");
  assert.equal(diagnostic.message, "unknown function");
  assert.equal(diagnostic.file, "main.typ");
  assert.equal(diagnostic.line, 4);
  assert.equal(diagnostic.column, 7);
  assert.equal(diagnostic.end_line, 4);
  assert.equal(diagnostic.end_column, 7);
  assert.deepEqual(diagnostic.hints, []);
});

test("a path outside the project is not exposed", () => {
  const [diagnostic] = parse("error: failed\n┌─ /tmp/private.typ:1:1", { paths: ["main.typ"] });
  assert.equal(diagnostic.file, "");
  assert.equal(diagnostic.line, 0);
  assert.equal(diagnostic.column, 0);
});

test("the first location that names a project file wins", () => {
  const log = "error: bad\n┌─ /tmp/other.typ:9:9\n┌─ chapters/one.typ:2:3\n┌─ main.typ:5:1";
  const [diagnostic] = parse(log, { paths: ["main.typ", "chapters/one.typ"] });
  assert.equal(diagnostic.file, "chapters/one.typ");
  assert.equal(diagnostic.line, 2);
});

test("a location wrapped in colour codes is still found", () => {
  const [diagnostic] = parse("\x1b[31merror:\x1b[39m unknown function\n\x1b[36m┌─ main.typ:4:7\x1b[0m", { paths: ["main.typ"] });
  assert.equal(diagnostic.file, "main.typ");
  assert.equal(diagnostic.line, 4);
  assert.equal(diagnostic.column, 7);
});

test("the message is the error line alone, without colours or its label", () => {
  assert.equal(parse("error: unknown function\n┌─ main.typ:4:7")[0].message, "unknown function");
  const quarto = "processing file: x.qmd\n\x1b[91mERROR: Failed to spawn 'Rscript'\x1b[39m\n\n\x1b[33mWARN: Error encountered\x1b[39m";
  assert.equal(failureReason(quarto), "Failed to spawn 'Rscript'");
  assert.equal(failureReason("\x1b[31mError in loadNamespace(x) : no package\nExecution halted"), "Error in loadNamespace(x) : no package");
});

test("a log without an error line has a general message", () => {
  assert.equal(failureReason(""), null);
  assert.equal(failureReason("Rendering...\nWARN: Error encountered when rendering files"), null);
  assert.equal(parse("WARN: something")[0].message, "The Typst command failed.");
});

test("colour codes are stripped and the text kept", () => {
  assert.equal(stripAnsi("\x1b[33mWARN: done\x1b[39m\nInstall with \x1b[1mx\x1b[22m"), "WARN: done\nInstall with x");
});

test("every error and warning is returned, in log order", () => {
  const log = [
    "error: unknown variable: foo",
    "  ┌─ main.typ:4:7",
    "  │",
    "4 │ Hello #foo",
    "  │        ^^^",
    "  = hint: if you meant to display multiple letters as is, try adding spaces between each letter",
    "",
    "error: unknown function: bar",
    "  ┌─ chapters/one.typ:9:2",
    "",
    "warning: unknown font family: fakefont",
    "   ┌─ chapters/one.typ:12:16",
  ].join("\n");
  const diagnostics = parse(log, { paths: ["main.typ", "chapters/one.typ"] });
  assert.deepEqual(
    diagnostics.map((d) => [d.severity, d.message, d.file, d.line, d.column]),
    [
      ["error", "unknown variable: foo", "main.typ", 4, 7],
      ["error", "unknown function: bar", "chapters/one.typ", 9, 2],
      ["warning", "unknown font family: fakefont", "chapters/one.typ", 12, 16],
    ],
  );
  assert.deepEqual(diagnostics[0].hints, ["if you meant to display multiple letters as is, try adding spaces between each letter"]);
  assert.equal(diagnostics[0].end_line, 4);
  assert.equal(diagnostics[0].end_column, 7);
  assert.equal(diagnostics.length, 3);
});

test("hints and notes are collected, each without its label", () => {
  const log = "error: bad\n  ┌─ main.typ:1:1\n  = hint: try this\n  = note: and this";
  const [diagnostic] = parse(log, { paths: ["main.typ"] });
  assert.deepEqual(diagnostic.hints, ["try this", "and this"]);
});

test("a trace location inside a block is not a second diagnostic", () => {
  const log = "error: unknown variable: foo\n  ┌─ main.typ:4:7\n  │\n  ┌─ chapters/one.typ:2:1\n  = note: error occurred in this call";
  const diagnostics = parse(log, { paths: ["main.typ", "chapters/one.typ"] });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].file, "main.typ");
  assert.equal(diagnostics[0].line, 4);
});

test("a warning of a successful run is returned", () => {
  const log = "warning: unknown font family: fakefont\n   ┌─ chapters/one.typ:12:16";
  const diagnostics = parse(log, { paths: ["chapters/one.typ"], failed: false });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].severity, "warning");
  assert.equal(diagnostics[0].message, "unknown font family: fakefont");
  assert.equal(diagnostics[0].file, "chapters/one.typ");
  assert.equal(diagnostics[0].line, 12);
  assert.equal(diagnostics[0].column, 16);
});

test("a successful run with no blocks has no diagnostics", () => {
  assert.deepEqual(parse("Compiling main.typ\nDone", { failed: false }), []);
  assert.deepEqual(parse("", { failed: false }), []);
});

test("a failed run with only warnings gets the warnings and the general error", () => {
  const log = "warning: unknown font family: fakefont\n  ┌─ main.typ:3:4";
  const diagnostics = parse(log, { paths: ["main.typ"] });
  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[0].severity, "warning");
  assert.equal(diagnostics[0].file, "main.typ");
  assert.equal(diagnostics[1].severity, "error");
  assert.equal(diagnostics[1].message, "The Typst command failed.");
  assert.equal(diagnostics[1].file, "");
});

test("a successful run keeps its warnings and drops error lines", () => {
  const log = "error: wrapper hiccup\nwarning: unknown font family: x\n┌─ main.typ:2:3";
  const diagnostics = parse(log, { paths: ["main.typ"], failed: false });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].severity, "warning");
  assert.equal(diagnostics[0].line, 2);
});
