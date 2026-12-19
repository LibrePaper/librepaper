import assert from "node:assert/strict";
import test from "node:test";
import { createEditorController } from "../../src/lib/editor-controller.js";

test("Insert uses the visible directed selection when switching to Visual", () => {
  let revision = 7;
  const controller = createEditorController(containerId => containerId === "text" ? revision : 0);
  controller.bindFile("file", "text");
  const source = "Alpha **bold** target omega.";
  const parked = controller.sourceSelection("file", "text", [{ anchor: 0, head: 5 }], 0);
  controller.setSurface("visual");
  const surface = {
    file: "file", mountedFile: "file", textBinding: "text", surfaceToken: Symbol(),
    selection: { file: "file", anchor: 21, head: 15, revision },
    source, displayedSource: source,
  };
  const active = controller.visualSelection(surface);
  const target = { file: "file", surface: "visual", selectionIdentity: active, visualSource: source };
  assert.equal(active.direction, "backward");
  assert.equal(controller.canApplyInsert(parked, target, source), false);
  assert.equal(controller.canApplyInsert(active, target, source), true);
  assert.equal(source.slice(0, active.from) + "INSERT" + source.slice(active.to), "Alpha **bold** INSERT omega.");
  assert.ok(controller.visualSelection({ ...surface, mountedFile: "elsewhere" }) === null);
  assert.ok(controller.visualSelection({ ...surface, displayedSource: "" }) === null,
    "a Visual selection against outdated displayed source is rejected");
  assert.equal(controller.canApplyInsert(controller.visualSelection({ ...surface, surfaceToken: Symbol() }), target, source), false);
  assert.equal(controller.isCurrentVisualSelection("file", "replacement", surface.selection), false);
  assert.equal(controller.isCurrentVisualSelection("file", "text", surface.selection), true);
  revision += 1;
  assert.equal(controller.isCurrentVisualSelection("file", "text", surface.selection), false);
  assert.ok(controller.visualSelection(surface) === null);
  assert.equal(controller.canApplyInsert(active, target, source), false);
  assert.equal(controller.rememberInsertTarget(target), null);
});

test("Source keeps all directed ranges and validates cursor targets by binding and mount", () => {
  let revision = 7;
  const controller = createEditorController(containerId => containerId === "text" ? revision : 0);
  controller.bindFile("file", "text");
  const read = (binding) => controller.sourceSelection("file", binding, [{ anchor: 1, head: 3 }, { anchor: 9, head: 5 }], 1);
  const selection = read("text");
  const target = { file: "file", surface: "source", selectionIdentity: selection };
  assert.equal(selection.direction, "backward");
  assert.deepEqual(selection.ranges, [
    { anchor: 1, head: 3, from: 1, to: 3 },
    { anchor: 9, head: 5, from: 5, to: 9 },
  ]);
  revision += 1;
  assert.equal(controller.canApplyInsert(read("text"), target), true);
  assert.equal(controller.canApplyInsert(read("replaced"), target), false);
  controller.bindFile("file", "text");
  assert.equal(read("text").revision, revision);
  assert.equal(controller.canApplyInsert(read("text"), target), false);
  assert.ok(controller.sourceSelection("other", "text", selection.ranges, 0) === null);
  controller.unbindFile();
  assert.ok(read("text") === null);
});

test("Common Edit commands apply the same rules to a mapped Source or Visual range", () => {
  const controller = createEditorController(() => 0);
  const options = {
    history: { canUndo: () => true, canRedo: () => false },
    editable: true,
    selection: { from: 1, to: 6 },
    pasteReadable: true,
    annotating: true,
  };
  assert.deepEqual(controller.editAvailability(options), {
    undo: true, redo: false, cut: true, copy: true, paste: true, "paste-plain": true,
    "select-all": true, find: true, comment: true,
  });
  assert.equal(controller.editAvailability({ ...options, pasteReadable: false }).paste, false);
  assert.equal(controller.editAvailability({ ...options, annotating: false }).comment, false);

  const readOnly = controller.editAvailability({ ...options, editable: false });
  assert.deepEqual(readOnly, {
    undo: false, redo: false, cut: false, copy: true, paste: false, "paste-plain": false,
    "select-all": true, find: true, comment: false,
  });

  const unmapped = controller.editAvailability({ ...options, selection: null });
  assert.deepEqual(unmapped, {
    undo: true, redo: false, cut: false, copy: false, paste: false, "paste-plain": false,
    "select-all": true, find: true, comment: false,
  });

  const caret = controller.editAvailability({ ...options, selection: { from: 1, to: 1 } });
  assert.equal(caret.paste, true);
  assert.equal(caret.copy, false);
});

test("The active surface owns Insert targets until release or detach", () => {
  const controller = createEditorController(() => 0);
  controller.bindFile("file", "text");
  const read = () => controller.sourceSelection("file", "text", [{ anchor: 0, head: 4 }], 0);
  const capture = () => ({ file: "file", surface: "source", selectionIdentity: read() });
  const target = capture();
  const invalidTarget = { ...target, selectionIdentity: { ...target.selectionIdentity, mountToken: undefined } };
  assert.equal(controller.rememberInsertTarget(invalidTarget), null);
  assert.equal(controller.canApplyInsert(read(), invalidTarget), false);
  const id = controller.rememberInsertTarget(target);
  const releasedId = controller.rememberInsertTarget(capture());
  controller.releaseInsertTarget(releasedId);
  assert.ok(controller.insertTarget(releasedId) === undefined);
  controller.setSurface("source");
  assert.ok(controller.insertTarget(id) === target);
  assert.equal(controller.canApplyInsert(read(), target), true);

  const oldMount = controller.mountToken;
  controller.setSurface("visual");
  assert.ok(read() === null);
  assert.equal(controller.isActiveSurface("source", oldMount), false);
  assert.ok(controller.insertTarget(id) === undefined, "detaching the surface clears its Insert target");
  controller.setSurface("source");
  assert.equal(controller.isActiveSurface("source", oldMount), false);
  assert.equal(controller.rememberInsertTarget(target), null);

  const nextId = controller.rememberInsertTarget(capture());
  controller.unbindFile();
  assert.ok(controller.insertTarget(nextId) === undefined);
  assert.equal(controller.isActiveSurface("source"), false);
});
