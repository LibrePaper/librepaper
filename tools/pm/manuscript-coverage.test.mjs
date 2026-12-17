import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./manuscript-coverage.mjs", import.meta.url));
test("optional final JSON argument preserves positional manifest and reports content-free measurements", () => {
  const root = mkdtempSync(join(tmpdir(), "pm-coverage-report-"));
  try {
    const source = "# Private heading\n\nSecret prose $x$.\n";
    const sha256 = createHash("sha256").update(source).digest("hex");
    writeFileSync(join(root, "sample.md"), source);
    const manifest = join(root, "chosen.json");
    writeFileSync(manifest, JSON.stringify([{ file: "sample.md", format: "markdown", sha256,
      url: "https://private.invalid/manuscript", exclusions: "PRIVATE EXCLUSION", spans: [[3, 3]] }]));
    const output = execFileSync(process.execPath, [script, root, manifest, "--json"], { encoding: "utf8" });
    const report = JSON.parse(output);
    assert.equal(report.files.length, 1);
    const row = report.files[0];
    assert.equal(row.sha256, sha256);
    assert.equal(row.sourceCodepoints, [...source].length);
    assert.equal(row.topLevelBlocks, 2);
    assert.equal(row.nonTextAtoms, 1);
    assert.equal(row.n, "Secret prose $x$.".length);
    assert.equal(row.failures.length > 0, true);
    assert.equal(row.failures.every(item => Number.isInteger(item.sourceOffset) && Number.isInteger(item.column) && typeof item.type === "string"), true);
    assert.equal(report.formats.markdown.ok, row.ok);
    assert.equal(report.formats.markdown.n, row.n);
    assert.equal(report.formats.markdown.worst.ratio, row.ratio);
    for (const text of ["Private heading", "Secret prose", "private.invalid", "PRIVATE EXCLUSION"]) assert.equal(output.includes(text), false);
    const defaultOutput = execFileSync(process.execPath, [script, root, manifest], { encoding: "utf8" });
    assert.equal(defaultOutput.includes("sample.md exclusions: PRIVATE EXCLUSION"), true);
    assert.equal(defaultOutput.includes("pooled markdown:"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
