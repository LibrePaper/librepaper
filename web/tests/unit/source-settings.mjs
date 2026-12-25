// The Source view's settings, driven on real CodeMirror states. A view is a
// fake that holds a state and applies transactions, which is all the sync
// functions use. Emacs is the only keys package loaded here: Vim needs a DOM.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { createSourceSettings, keysHost } from "../../src/lib/source-settings.js";

const TEXT = "# Title\n\nSome prose here.\n";
const PROSE = "/notes/a.md";
const CODE = "/data/table.json";
// A stand-in for the citation checker, so its presence shows as an attribute.
const CITATIONS = EditorView.contentAttributes.of({ "data-citations": "on" });

function fakeView(state) {
  return {
    state,
    dispatch(spec) {
      this.state = this.state.update(spec).state;
    },
  };
}

function attributes(state) {
  return Object.assign({}, ...state.facet(EditorView.contentAttributes).filter((value) => typeof value === "object"));
}

// A settings object the test can change, and a view built from its pieces.
function open(overrides = {}, { module = { createSourceSettings }, isShown = () => true } = {}) {
  const settings = {
    path: PROSE, format: "markdown", keys: "default", completion: true, brackets: true,
    latexAssist: true, proofing: "browser", dialect: "american", check: true, searchQuery: null,
    ...overrides,
  };
  const sync = module.createSourceSettings({
    read: () => settings,
    project: () => null,
    citations: CITATIONS,
    index: [],
    isShown,
  });
  const pieces = sync.extensions(() => TEXT);
  const view = fakeView(EditorState.create({
    doc: TEXT,
    selection: { anchor: 2, head: 7 },
    extensions: [
      pieces.label, pieces.proofing, pieces.keys, pieces.theme, pieces.brackets,
      pieces.latexAssist, pieces.language, pieces.completion, pieces.check, pieces.search,
    ],
  }));
  return { settings, sync, view };
}

test("a sync brings a live state into line with changed settings, keeping its text and selection", () => {
  const { settings, sync, view } = open({ check: true, proofing: "off" });
  assert.equal(attributes(view.state)["data-citations"], "on");
  assert.equal(attributes(view.state).spellcheck, "false");

  settings.path = "/notes/b.md";
  settings.proofing = "browser";
  settings.check = false;
  sync.syncFeatures(view);

  assert.equal(attributes(view.state)["data-citations"], undefined);
  assert.match(attributes(view.state)["aria-label"], /b\.md/);
  assert.notEqual(attributes(view.state).spellcheck, "false");
  assert.equal(view.state.doc.toString(), TEXT);
  assert.equal(view.state.selection.main.anchor, 2);
  assert.equal(view.state.selection.main.head, 7);
});

test("the brackets switch adds and removes its input handler", () => {
  const { settings, sync, view } = open({ brackets: false });
  const off = view.state.facet(EditorView.inputHandler).length;

  settings.brackets = true;
  sync.syncFeatures(view);
  assert.ok(view.state.facet(EditorView.inputHandler).length > off);

  settings.brackets = false;
  sync.syncFeatures(view);
  assert.equal(view.state.facet(EditorView.inputHandler).length, off);
});

test("a file with no prose format gets no spellcheck, whatever proofing says", () => {
  for (const proofing of ["browser", "harper", "off"]) {
    const { view } = open({ path: CODE, format: "", proofing });
    assert.equal(attributes(view.state).spellcheck, "false", proofing);
  }
});

test("turning proofing off on a prose file turns the spellcheck off", () => {
  const { view } = open({ proofing: "off" });
  assert.equal(attributes(view.state).spellcheck, "false");
});

test("the keys host reads the value a state was given, and is empty without one", () => {
  assert.deepEqual(EditorState.create({}).facet(keysHost), {});
  const onsave = () => {};
  const state = EditorState.create({ extensions: keysHost.of({ onsave }) });
  assert.equal(state.facet(keysHost).onsave, onsave);
});

test("syncing a missing view does nothing", () => {
  const { sync } = open();
  sync.sync(null);
  sync.syncKeys(null);
  sync.syncFeatures(null);
  sync.syncTheme(null);
  sync.syncSearch(null);
});

// A late keys download is only checked when it is not already loaded, so
// each of these uses a fresh copy of the module, whose download is still
// pending when the sync runs.
let freshCopies = 0;
async function freshModule() {
  return import(`../../src/lib/source-settings.js?fresh=${freshCopies++}`);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a late Emacs download is applied to a view still on screen", async () => {
  const { createSourceSettings: fresh } = await freshModule();
  const { sync, view } = open({ keys: "emacs" }, { module: { createSourceSettings: fresh } });
  const before = view.state.facet(keymap).length;
  sync.syncKeys(view);
  await settle();
  assert.ok(view.state.facet(keymap).length > before);
});

test("a late Emacs download is dropped once the view is no longer shown", async () => {
  const { createSourceSettings: fresh } = await freshModule();
  let shown = true;
  const { sync, view } = open({ keys: "emacs" }, { module: { createSourceSettings: fresh }, isShown: () => shown });
  const before = view.state.facet(keymap).length;
  sync.syncKeys(view);
  shown = false;
  await settle();
  assert.equal(view.state.facet(keymap).length, before);
});

test("a late Emacs download is dropped once the setting has moved on", async () => {
  const { createSourceSettings: fresh } = await freshModule();
  const { settings, sync, view } = open({ keys: "emacs" }, { module: { createSourceSettings: fresh } });
  const before = view.state.facet(keymap).length;
  sync.syncKeys(view);
  settings.keys = "default";
  await settle();
  assert.equal(view.state.facet(keymap).length, before);
});
