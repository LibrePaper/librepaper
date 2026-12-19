import assert from "node:assert/strict";
import test from "node:test";
import { createEditorController } from "../../src/lib/editor-controller.js";

test("Insert uses the visible directed selection when switching to Visual", () => {
  const controller = createEditorController();
  controller.bindFile("file", "text");
  const source = "Alpha **bold** target omega.";
  const parked = controller.sourceSelection("file", "text", [{ anchor: 0, head: 5 }], 0);
  controller.switchSurface();
  const surface = {
    file: "file", mountedFile: "file", textBinding: "text", surfaceToken: Symbol(),
    selection: { file: "file", anchor: 21, head: 15, revision: controller.revision },
    source, displayedSource: source,
  };
  const active = controller.visualSelection(surface);
  const target = { file: "file", surface: "visual", selectionIdentity: active, visualSource: source };
  assert.equal(active.direction, "backward");
  assert.equal(controller.canApplyInsert(parked, target, source), false);
  assert.equal(controller.canApplyInsert(active, target, source), true);
  assert.equal(source.slice(0, active.from) + "INSERT" + source.slice(active.to), "Alpha **bold** INSERT omega.");
  assert.equal(controller.visualSelection({ ...surface, mountedFile: "elsewhere" }), null);
  assert.equal(controller.visualSelection({ ...surface, displayedSource: "" }), null);
  assert.equal(controller.canApplyInsert(controller.visualSelection({ ...surface, surfaceToken: Symbol() }), target, source), false);
  assert.equal(controller.isCurrentVisualSelection("file", "replacement", surface.selection), false);
  assert.equal(controller.isCurrentVisualSelection("file", "text", surface.selection), true);
  controller.sourceChanged();
  assert.equal(controller.isCurrentVisualSelection("file", "text", surface.selection), false);
  assert.equal(controller.visualSelection(surface), null);
});

test("Source keeps all directed ranges and validates cursor targets by binding and mount", () => {
  const controller = createEditorController();
  controller.bindFile("file", "text");
  const read = (binding) => controller.sourceSelection("file", binding, [{ anchor: 1, head: 3 }, { anchor: 9, head: 5 }], 1);
  const selection = read("text");
  const target = { file: "file", surface: "source", selectionIdentity: selection };
  assert.equal(selection.direction, "backward");
  assert.deepEqual(selection.ranges, [
    { anchor: 1, head: 3, from: 1, to: 3 },
    { anchor: 9, head: 5, from: 5, to: 9 },
  ]);
  controller.sourceChanged();
  assert.equal(controller.canApplyInsert(read("text"), target), true);
  assert.equal(controller.canApplyInsert(read("replaced"), target), false);
  controller.bindFile("file", "text");
  assert.equal(controller.canApplyInsert(read("text"), target), false);
  assert.equal(controller.sourceSelection("other", "text", selection.ranges, 0), null);
  controller.unbindFile();
  assert.equal(read("text"), null);
});
