import assert from "node:assert/strict";
import test from "node:test";
import { supportsFormat } from "../../src/lib/prosemirror-v2/formats.js";
import { createVisualTrial } from "../../src/lib/reader/visual-trial.js";

test("an unset setting preserves the existing preference path", () => {
  const trial = createVisualTrial(undefined);
  assert.equal(trial.configured, false);
  assert.equal(trial.visualFor("latex"), undefined);
  assert.equal(trial.setVisual("latex", true), undefined);
});

test("a supplied blank setting denies Visual mode for every format", () => {
  const trial = createVisualTrial("  ");
  assert.equal(trial.configured, true);
  assert.equal(trial.includes("latex"), false);
  assert.equal(trial.visualFor("latex"), false);
  assert.equal(trial.setVisual("latex", true), false);
  assert.equal(trial.visualFor("latex"), false);
});

test("the allowlist trims formats and opts in independently per session format", () => {
  const trial = createVisualTrial(" latex, typst,unknown ");
  assert.equal(trial.includes("latex"), true);
  assert.equal(trial.includes("typst"), true);
  assert.equal(trial.includes("unknown"), false);
  assert.equal(trial.visualFor("latex"), false);
  assert.equal(trial.visualFor("typst"), false);

  assert.equal(trial.setVisual("latex", true), true);
  assert.equal(trial.visualFor("latex"), true);
  assert.equal(trial.visualFor("typst"), false);

  // Returning to a previously opted-in format in this Reader keeps its mode.
  assert.equal(trial.visualFor("latex"), true);
  assert.equal(trial.setVisual("latex", false), true);
  assert.equal(trial.visualFor("latex"), false);
});

test("excluded formats cannot be enabled by a switch or saved preference", () => {
  const trial = createVisualTrial("markdown,quarto");
  assert.equal(trial.setVisual("latex", true), false);
  assert.equal(trial.visualFor("latex"), false);
});

test("the trial and Visual editor recognize the same format IDs", () => {
  const supported = ["latex", "typst", "markdown", "quarto", "org"];
  const unsupported = ["unknown", "text", "html", "Markdown", ""];
  const trial = createVisualTrial([...supported, ...unsupported].join(","));

  for (const format of supported) {
    assert.equal(supportsFormat(format), true, format);
    assert.equal(trial.includes(format), true, format);
  }
  for (const format of [...unsupported, null, undefined]) {
    assert.equal(supportsFormat(format), false, String(format));
    assert.equal(trial.includes(format), false, String(format));
  }
});
