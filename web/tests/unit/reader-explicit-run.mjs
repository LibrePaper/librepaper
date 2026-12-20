import assert from "node:assert/strict";
import { test } from "node:test";
import { createExplicitRun } from "../../src/lib/reader/explicit-run.js";
import { createRunLifecycle } from "../../src/lib/reader/run-lifecycle.js";

test("an agent run checks consent again after preparing its captured tree", async () => {
  const tree = { main: "paper.qmd", texts: { "paper.qmd": "# Captured" } };
  const path = tree.main;
  let finishHeading;
  const heading = new Promise(resolve => { finishHeading = resolve; });
  let consent = true;
  let renderCalls = 0;
  const lifecycle = createRunLifecycle(() => {});
  const run = createExplicitRun({
    project: "paper",
    lifecycle,
    disposed: () => false,
    directoryUsable: () => true,
    previewFacts: () => ({
      directory: "/run", format: "quarto", paintsTheFrame: true, output: "html",
      path, buildPreferences: { output: "html" },
    }),
    previewTree: () => tree,
    headingOf: () => heading,
    executionFacts: () => ({
      desktop: true, permitted: true, available: true, fileExists: true,
      currentDirectory: "/run", currentPath: path, consent,
    }),
    renderers: { render() { renderCalls++; } },
  });

  const pending = run({ agentPath: path });
  consent = false;
  finishHeading("Captured");
  assert.equal((await pending).reason, "run_disabled");
  assert.equal(renderCalls, 0);
  assert.equal(lifecycle.running, false);
});
