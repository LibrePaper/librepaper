import assert from "node:assert/strict";
import test from "node:test";
import { createEditorController } from "../../src/lib/editor-controller.js";

function fixture() {
  const state = {
    binding: { generation: Symbol(), editFile: { fileId: "file", containerId: "text", path: "paper.md" } },
    surface: "source",
    surfaceToken: Symbol(),
    revision: 7,
  };
  const controller = createEditorController({
    getBinding: () => state.binding,
    getSurfaceToken: surface => surface === state.surface ? state.surfaceToken : null,
    textRevision: containerId => containerId === "text" ? state.revision : 0,
  });
  function mount(surface) {
    state.surface = surface;
    state.surfaceToken = Symbol();
  }
  return { controller, state, mount };
}

test("Insert uses the visible directed selection when switching to Visual", () => {
  const { controller, state, mount } = fixture();
  const source = "Alpha **bold** target omega.";
  const parked = controller.sourceSelection([{ anchor: 0, head: 5 }], 0, source.length);
  mount("visual");
  const surface = {
    selection: { file: "file", anchor: 21, head: 15, revision: state.revision },
    source, displayedSource: source,
  };
  const active = controller.visualSelection(surface);
  const target = { file: "file", surface: "visual", selectionIdentity: active, visualSource: source };
  assert.equal(active.direction, "backward");
  assert.equal(controller.canApplyInsert(parked, target, source), false);
  assert.equal(controller.canApplyInsert(active, target, source), true);
  assert.equal(source.slice(0, active.from) + "INSERT" + source.slice(active.to), "Alpha **bold** INSERT omega.");
  assert.equal(controller.visualSelection({ ...surface, selection: { ...surface.selection, anchor: 99 } }), null);
  assert.equal(controller.visualSelection({ ...surface, selection: { ...surface.selection, head: -1 } }), null);
  assert.equal(controller.visualSelection({ ...surface, selection: { ...surface.selection, head: 2.5 } }), null);
  assert.equal(controller.visualSelection({ ...surface, selection: { ...surface.selection, file: "elsewhere" } }), null);
  assert.ok(controller.visualSelection({ ...surface, displayedSource: "" }) === null,
    "a Visual selection against outdated displayed source is rejected");
  assert.equal(controller.isCurrentVisualSelection(state.binding, surface.selection, source.length), true);
  state.revision += 1;
  assert.equal(controller.isCurrentVisualSelection(state.binding, surface.selection, source.length), false);
  assert.ok(controller.visualSelection(surface) === null);
  assert.equal(controller.canApplyInsert(active, target, source), false);
  assert.equal(controller.rememberInsertTarget(target), null);
  surface.selection.revision = state.revision;
  const beforeRemount = controller.visualSelection(surface);
  const beforeRemountTarget = { ...target, selectionIdentity: beforeRemount };
  mount("visual");
  assert.equal(controller.canApplyInsert(controller.visualSelection(surface), beforeRemountTarget, source), false);
});

test("Source keeps all directed ranges and validates cursor targets by binding and mount", () => {
  const { controller, state } = fixture();
  const read = () => controller.sourceSelection([{ anchor: 1, head: 3 }, { anchor: 9, head: 5 }], 1, 9);
  const selection = read("text");
  const target = { file: "file", surface: "source", selectionIdentity: selection };
  assert.equal(selection.direction, "backward");
  assert.deepEqual(selection.ranges, [
    { anchor: 1, head: 3, from: 1, to: 3 },
    { anchor: 9, head: 5, from: 5, to: 9 },
  ]);
  state.revision += 1;
  assert.equal(controller.canApplyInsert(read(), target), true);
  state.binding = { generation: Symbol(), editFile: { ...state.binding.editFile, path: "moved.md" } };
  assert.equal(read().revision, state.revision);
  assert.equal(controller.canApplyInsert(read(), target), false, "a path change retires the binding");
  assert.equal(controller.sourceSelection(selection.ranges, 0, 8), null);
  state.binding = null;
  assert.equal(read(), null);
});

test("Common Edit commands apply the same rules to a mapped Source or Visual range", () => {
  const { controller } = fixture();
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
  const { controller, state, mount } = fixture();
  const read = () => controller.sourceSelection([{ anchor: 0, head: 4 }], 0, 4);
  const capture = () => ({ file: "file", surface: "source", selectionIdentity: read() });
  const target = capture();
  const invalidTarget = { ...target, selectionIdentity: { ...target.selectionIdentity, mountToken: undefined } };
  assert.equal(controller.rememberInsertTarget(invalidTarget), null);
  assert.equal(controller.canApplyInsert(read(), invalidTarget), false);
  const id = controller.rememberInsertTarget(target);
  const releasedId = controller.rememberInsertTarget(capture());
  controller.releaseInsertTarget(releasedId);
  assert.ok(controller.insertTarget(releasedId) === undefined);
  assert.ok(controller.insertTarget(id) === target);
  assert.equal(controller.canApplyInsert(read(), target), true);

  const oldMount = state.surfaceToken;
  mount("visual");
  assert.ok(read() === null);
  assert.equal(controller.isActiveSurface("source", oldMount), false);
  assert.ok(controller.insertTarget(id) === undefined, "a detached surface cannot retrieve its Insert target");
  mount("source");
  assert.equal(controller.isActiveSurface("source", oldMount), false);
  assert.equal(controller.rememberInsertTarget(target), null);

  const nextId = controller.rememberInsertTarget(capture());
  state.binding = null;
  assert.ok(controller.insertTarget(nextId) === undefined);
  assert.equal(controller.isActiveSurface("source"), false);
});
