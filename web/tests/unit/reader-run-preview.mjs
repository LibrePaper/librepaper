import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRunes } from "../helpers/runes.mjs";

const { createRunPreview, savedRunResultsFor } = await loadRunes(new URL("../../src/lib/reader/run-preview.svelte.js", import.meta.url));

function setup() {
  const effects = [];
  const schedule = { generation: 1, cancel: () => effects.push("cancel") };
  const target = { navigation: 1, bump: () => effects.push("bump") };
  const controller = createRunPreview({
    preference: "run",
    schedule,
    target,
    coordinator: { claim: () => effects.push("claim") },
    publish: (page, generation) => effects.push([page, generation]),
  });
  return { effects, schedule, controller };
}

test("Quarto retains its run page on edits only for the matching path and output", () => {
  const { effects, schedule, controller } = setup();
  const context = { format: "quarto", allowed: true, path: "paper.qmd", output: "html" };
  assert.equal(controller.active(context), false);
  const run = controller.record(context.path, 1, { html: "<p>Run output</p>" }, { quarto: true });
  assert.equal(controller.showFresh(run, context.path, 1), true);
  assert.equal(controller.active({ ...context, allowed: false }), false);
  assert.equal(controller.active({ ...context, format: "typst" }), false);
  assert.equal(controller.active({ ...context, output: "pdf" }), false);
  assert.equal(controller.active({ ...context, path: "appendix.qmd" }), false);
  assert.equal(controller.hold(controller.active(context), context.path), true);
  assert.deepEqual(effects, ["cancel", "claim", "bump", [{ kind: "html", html: "<p>Run output</p>" }, 1]]);
  schedule.generation++;
  assert.equal(controller.hold(controller.active(context), context.path), true);
  assert.equal(controller.stale, true);
  assert.equal(effects.length, 4);
  controller.select("draft");
  assert.equal(controller.hold(controller.active(context), context.path), false);
  assert.equal(controller.stale, false);
});

test("automatic publication respects source and navigation and PDF replay owns its bytes", () => {
  const { effects, schedule, controller } = setup();
  const path = "paper.qmd";
  const run = controller.record(path, 1, { pdf: new Uint8Array([42]) }, { pdf: true, digest: "digest", quarto: true });
  controller.record(path, 2, { html: "<p>Newer output</p>" }, { quarto: true });
  controller.showFresh(run, path, 0);
  controller.showFresh(run, "appendix.qmd", 1);
  assert.deepEqual(effects, []);
  controller.showFresh(run, path, 1);
  const [page] = effects.at(-1);
  structuredClone(page.bytes, { transfer: [page.bytes.buffer] });
  controller.showFresh(run, path, 1);
  assert.deepEqual(effects.at(-1), [{ kind: "pdf", sha: "digest", bytes: new Uint8Array([42]) }, 1]);
  schedule.generation++;
  controller.showFresh(run, path, 1);
  assert.equal(effects.length, 8);
  controller.show(path);
  assert.deepEqual(effects.at(-1), [{ kind: "html", html: "<p>Newer output</p>" }, 2]);
});

test("clearing the frame republishes the held run once and updates staleness", () => {
  const { effects, schedule, controller } = setup();
  const path = "paper.qmd";
  controller.record(path, 1, { html: "<p>Run output</p>" }, { quarto: true });
  assert.equal(controller.show(path), true);
  assert.equal(controller.hold(true, path), true);
  assert.equal(controller.stale, false);

  controller.frameCleared();
  schedule.generation++;
  assert.equal(controller.hold(true, path), true);
  assert.equal(controller.stale, true);
  assert.deepEqual(effects.slice(4), ["cancel", "claim", "bump", [{ kind: "html", html: "<p>Run output</p>" }, 1]]);
  assert.equal(controller.hold(true, path), true);
  assert.equal(effects.length, 8);
});

test("switching back to stored Quarto output after editing the draft marks the output stale", () => {
  const { effects, schedule, controller } = setup();
  const path = "paper.qmd";
  const context = { format: "quarto", allowed: true, path, output: "html" };
  controller.record(path, 1, { html: "<p>Run output</p>" }, { quarto: true });

  controller.select("draft");
  schedule.generation++;
  assert.equal(controller.hold(controller.active(context), path), false);
  assert.equal(controller.stale, false);

  controller.select("run");
  assert.equal(controller.prefersOutput, true);
  assert.equal(controller.active(context), false, "a preference does not by itself display a page");
  controller.show(path);
  assert.equal(controller.active(context), true);
  assert.deepEqual(effects.at(-1), [{ kind: "html", html: "<p>Run output</p>" }, 1]);
  assert.equal(controller.stale, true);
});

test("a first delayed Quarto run is kept without replacing the draft during repaint", () => {
  const { effects, schedule, controller } = setup();
  const path = "paper.qmd";
  const context = { format: "quarto", allowed: true, path, output: "html" };
  const captured = schedule.generation;
  schedule.generation++;
  const run = controller.record(path, captured, { html: "<p>Delayed output</p>" }, { quarto: true });
  assert.equal(controller.showFresh(run, path, 1), false);
  assert.equal(controller.prefersOutput, true);
  assert.equal(controller.active(context), false);
  assert.equal(controller.hold(controller.active(context), path, context.output), false);
  assert.deepEqual(effects, [], "the repaint can draw the draft without claiming the frame for a stale run");

  assert.equal(controller.hasPage(path, context.output), true);
  assert.equal(controller.show(path, context.output), true);
  assert.equal(controller.active(context), true);
  assert.equal(controller.stale, true);
  assert.deepEqual(effects.at(-1), [run.page, captured]);
});

test("another run finished after an edit does not replace the displayed run on replay", () => {
  const { effects, schedule, controller } = setup();
  const path = "paper.qmd";
  const context = { format: "quarto", allowed: true, path, output: "html" };
  const first = controller.record(path, 1, { html: "<p>First run</p>" }, { quarto: true });
  assert.equal(controller.showFresh(first, path, 1), true);
  schedule.generation++;
  const secondSource = schedule.generation;
  assert.equal(controller.hold(controller.active(context), path, context.output), true);
  assert.equal(controller.stale, true);

  schedule.generation++;
  const second = controller.record(path, secondSource, { html: "<p>Second run</p>" }, { quarto: true });
  assert.equal(controller.showFresh(second, path, 1), false);
  assert.equal(controller.hold(controller.active(context), path, context.output), true);
  assert.equal(effects.length, 4, "recording a successful run does not publish it");
  controller.frameCleared();
  assert.equal(controller.hold(controller.active(context), path, context.output), true);
  assert.deepEqual(effects.at(-1), [{ kind: "html", html: "<p>First run</p>" }, 1]);
  assert.equal(controller.stale, true);

  const current = controller.record(path, schedule.generation, { html: "<p>Current run</p>" }, { quarto: true });
  assert.equal(controller.stale, true, "the latest success does not make the displayed run current");
  assert.equal(controller.show(path, context.output), true);
  assert.deepEqual(effects.at(-1), [current.page, current.sourceGeneration]);
  assert.equal(controller.stale, false);
});

test("returning to the matching path and output replays only the accepted run", () => {
  const { effects, schedule, controller } = setup();
  const context = { format: "quarto", allowed: true, path: "paper.qmd", output: "html" };
  const hold = (view) => controller.hold(controller.active(view), view.path, view.output);
  const accepted = controller.record(context.path, 1, { html: "<p>Accepted run</p>" }, { quarto: true });
  assert.equal(controller.showFresh(accepted, context.path, 1), true);
  schedule.generation++;
  const delayed = controller.record(context.path, 1, { html: "<p>Delayed run</p>" }, { quarto: true });
  assert.equal(controller.showFresh(delayed, context.path, 1), false);

  for (const other of [{ ...context, path: "appendix.qmd" }, { ...context, output: "pdf" }]) {
    const before = effects.length;
    assert.equal(hold(other), false);
    assert.equal(controller.stale, false);
    assert.equal(effects.length, before, "an unrelated preview gets no run output");
    assert.equal(hold(context), true);
    assert.equal(controller.stale, true);
    assert.deepEqual(effects.slice(before), ["cancel", "claim", "bump", [accepted.page, 1]]);
    assert.equal(hold(context), true);
    assert.equal(effects.length, before + 4, "the matching run is replayed only once");
  }
});

test("a locked preview and the Visual editor select saved results by their own entries", () => {
  const visualPath = "paper.qmd";
  const lockedPath = "appendix.qmd";
  const own = { path: visualPath, calepin: false, cells: [] };
  const shared = { path: lockedPath, calepin: false, cells: [] };
  assert.equal(savedRunResultsFor(lockedPath, false, own, shared), shared);
  assert.equal(savedRunResultsFor(visualPath, false, own, shared), own);
  assert.equal(savedRunResultsFor(visualPath, true, own, shared), null);
  assert.equal(savedRunResultsFor(lockedPath, false, own, { ...shared, calepin: true }), null);
  const ownAppendix = { ...own, path: lockedPath };
  assert.equal(savedRunResultsFor(lockedPath, false, ownAppendix, shared), ownAppendix);
});
