import assert from "node:assert/strict";
import { arrange, groupKey, tierOf, TIER } from "../../src/lib/diagnostic-groups.js";

// groupKey: numbers, quoted names and paths do not split a group; other words do.
assert.equal(
  groupKey({ message: "Overfull \\hbox (12.3pt too wide) in paragraph at lines 3--6" }),
  groupKey({ message: "Overfull \\hbox (0.5pt too wide) in paragraph at lines 40--41" }),
);
assert.equal(
  groupKey({ message: "Duplicate entry key 'smith2020' in refs.bib" }),
  groupKey({ message: "Duplicate entry key 'doe' in refs.bib" }),
);
assert.equal(
  groupKey({ message: "Could not read figs/a.png" }),
  groupKey({ message: "Could not read figs/b.png" }),
);
assert.notEqual(
  groupKey({ message: "Duplicate entry key 'doe' in refs.bib" }),
  groupKey({ message: "Missing key in refs.bib" }),
);

// tierOf: one example per tier, the default, and a code-based match.
assert.equal(tierOf({ message: "Citation `smith' on page 3 undefined" }), TIER.broken);
assert.equal(tierOf({ message: "Overfull \\hbox (12pt too wide) in paragraph" }), TIER.noise);
assert.equal(tierOf({ message: "Duplicate entry key 'doe' in refs.bib" }), TIER.hygiene);
assert.equal(tierOf({ message: "Something nobody has classified" }), TIER.unknown);
assert.equal(tierOf({ message: "Could not do the thing", code: "unknown-label" }), TIER.broken);

const warning = (message, extra = {}) => ({ severity: "warning", message, file: "main.qmd", ...extra });

// Exact duplicates are dropped; the first one is kept.
{
  const dup = { severity: "error", message: "boom", file: "main.qmd", line: 2 };
  const section = arrange([dup, { ...dup }]).errors;
  assert.equal(section.count, 1);
  assert.equal(section.rows.length, 1);
}

// Two similar items stay single rows; three become one group.
{
  const two = [
    warning("Duplicate entry key 'a' in refs.bib", { line: 1 }),
    warning("Duplicate entry key 'b' in refs.bib", { line: 2 }),
  ];
  const pair = arrange(two).warnings;
  assert.deepEqual(pair.rows.map((row) => row.kind), ["single", "single"]);
  assert.equal(pair.count, 2);

  const triple = arrange([...two, warning("Duplicate entry key 'c' in refs.bib", { line: 3 })]).warnings;
  assert.equal(triple.rows.length, 1);
  assert.equal(triple.rows[0].kind, "group");
  assert.equal(triple.rows[0].count, 3);
  assert.equal(triple.rows[0].entries.length, 3);
}

// The same citation key on two pages is one entry; another key is a separate entry.
{
  const cite = (key, page, line) => warning(`Citation \`${key}' on page ${page} undefined on input line 12`, { line });
  const section = arrange([cite("x", 3, 3), cite("y", 4, 4), cite("x", 5, 9)]).warnings;
  assert.equal(section.rows.length, 1);
  const group = section.rows[0];
  assert.equal(group.kind, "group");
  assert.equal(group.count, 3);
  assert.deepEqual(group.entries.map((entry) => entry.count), [2, 1]);
  assert.deepEqual(group.entries[0].items.map((item) => item.line), [3, 9]);
}

// Severity split: error, missing severity, warning and info.
{
  const s = arrange([
    { severity: "error", message: "e one", file: "main.qmd", line: 1 },
    { message: "no severity", file: "main.qmd", line: 2 },
    warning("w one", { line: 3 }),
    { severity: "info", message: "n one", file: "main.qmd", line: 4 },
  ]);
  assert.equal(s.errors.count, 2);
  assert.equal(s.warnings.count, 1);
  assert.equal(s.notes.count, 1);
  assert.equal(s.warnings.rows[0].item.message, "w one");
  assert.equal(s.notes.rows[0].item.message, "n one");
}

// Noise rows go to `noise`, not `rows`; the section count includes them.
{
  const section = arrange([
    warning("Overfull \\hbox (1pt too wide) in paragraph at lines 3--6", { line: 3 }),
    warning("Overfull \\hbox (2pt too wide) in paragraph at lines 40--41", { line: 40 }),
    warning("Something unclassified", { line: 1 }),
  ]).warnings;
  assert.equal(section.noise.length, 2);
  assert.ok(section.noise.every((row) => row.tier === TIER.noise));
  assert.deepEqual(section.rows.map((row) => row.item.message), ["Something unclassified"]);
  assert.equal(section.count, 3);
}

// Tier first: broken at line 50 before unknown at line 1 before a hygiene group.
{
  const section = arrange([
    warning("Duplicate entry key 'a' in refs.bib", { line: 10 }),
    warning("Duplicate entry key 'b' in refs.bib", { line: 11 }),
    warning("Duplicate entry key 'c' in refs.bib", { line: 12 }),
    warning("Something unclassified", { line: 1 }),
    warning("Citation `k' undefined", { line: 50 }),
  ]).warnings;
  assert.deepEqual(section.rows.map((row) => row.tier), [TIER.broken, TIER.unknown, TIER.hygiene]);
  assert.equal(section.rows[0].item.line, 50);
  assert.equal(section.rows[2].kind, "group");
}

// Within a tier: main file first, unlocated last.
{
  const section = arrange([
    { severity: "error", message: "Problem one", file: "other.qmd", line: 1 },
    { severity: "error", message: "Problem three" },
    { severity: "error", message: "Problem two", file: "main.qmd", line: 9 },
  ], { entry: "main.qmd" }).errors;
  assert.deepEqual(section.rows.map((row) => row.item.message), ["Problem two", "Problem one", "Problem three"]);
}
