// The project directory, driven directly.
//
// The workspace owns the file list, so it can be built here and exercised
// without a component, a VM realm, or a browser. What is checked is what used
// to be checked by slicing Reader.svelte's `refreshFiles` out of its source:
// what happens to the open file when the directory changes underneath it.
import assert from "node:assert/strict";
import { loadRunes } from "../helpers/runes.mjs";

const { createWorkspace } = await loadRunes(new URL("../../src/lib/reader/workspace.svelte.js", import.meta.url));

const RULES = { text_extensions: [".md", ".tex"], asset_extensions: [".png"], derived_extensions: [".log"] };

function fakeSession(entries = [], folders = []) {
  const session = {
    files: entries,
    folderList: folders,
    added: [],
    assets: [],
    removed: [],
    list: () => session.files,
    folders: () => session.folderList,
    addText(path, text) {
      const file = { id: `id:${path}`, path, kind: "text" };
      session.files = [...session.files, file];
      session.added.push({ path, text });
      return file.id;
    },
    putAsset(path, sha) {
      session.files = [...session.files, { id: path, path, kind: "asset", sha }];
      session.assets.push({ path, sha });
    },
    removeEntries: (entries_) => session.removed.push(entries_),
    addFolder: (path, rules) => session.folderList.push({ path, rules }),
    duplicateEntry: (entry, path, rules) => session.folderList.push({ entry, path, rules }),
    relocate: () => ({ files: [{ path: "b.md", previousPath: "a.md" }] }),
    whereEveryoneIs: () => new Map([["id:main.md", ["ada"]]]),
    participants: () => ["ada"],
    tree: () => ({
      texts: Object.fromEntries(session.files.filter((file) => file.kind === "text").map((file) => [file.path, session.bodies?.[file.path] || ""])),
      digests: { "fig.png": "sha-fig" },
    }),
  };
  return session;
}

function build(extra = {}) {
  const said = [];
  const events = { paints: 0, retargets: 0, arrived: [] };
  const workspace = createWorkspace({
    slug: "paper",
    key: "",
    canEdit: () => true,
    say: (message) => said.push(message),
    paint: () => events.paints++,
    retarget: () => events.retargets++,
    onarrived: (file) => events.arrived.push(file.path),
    upload: async () => ({ sha: "sha-new" }),
    gather: async (_slug, digests) => ({
      assets: {},
      urls: Object.fromEntries(Object.keys(digests).map((path) => [path, `blob:${path}`])),
    }),
    ...extra,
  });
  workspace.state.rules = RULES;
  return { workspace, said, events };
}

// The directory read: the list and the folders come from the session, and
// re-pointing the preview happens after, once, on every read.
{
  const { workspace, events } = build();
  const session = fakeSession([{ id: "id:main.md", path: "main.md", kind: "text" }]);
  workspace.attach(session);
  // Attaching does not read: the first read is the caller's to schedule,
  // because it is the one that re-points the preview.
  assert.deepEqual(workspace.state.files, []);
  assert.equal(events.retargets, 0);
  workspace.refresh();
  assert.deepEqual(workspace.state.files.map((file) => file.path), ["main.md"]);
  assert.equal(workspace.state.openFile, "id:main.md", "with nothing open, the opening file is");
  assert.equal(events.retargets, 1);
}

// The landing rule: the file that renders on its own and is not included
// opens, not the first by path.
{
  const { workspace } = build();
  const session = fakeSession([
    { id: "id:README.md", path: "README.md", kind: "text" },
    { id: "id:chapters/intro.tex", path: "chapters/intro.tex", kind: "text" },
    { id: "id:thesis.tex", path: "thesis.tex", kind: "text" },
  ]);
  session.bodies = {
    "README.md": "# Thesis\n",
    "chapters/intro.tex": "\\section{Intro}\n",
    "thesis.tex": "\\documentclass{book}\n\\begin{document}\\input{chapters/intro}\\end{document}\n",
  };
  workspace.attach(session);
  workspace.refresh();
  assert.equal(workspace.state.openFile, "id:thesis.tex", "the project opens on the file that renders on its own");
  workspace.state.openFile = "id:README.md";
  workspace.refresh();
  assert.equal(workspace.state.openFile, "id:README.md", "the landing rule does not move a file that is open");
}

// A file that went away under this browser leaves the editor showing
// something that is not there any more, so it falls back to the document.
{
  const { workspace } = build();
  const session = fakeSession([
    { id: "id:main.md", path: "main.md", kind: "text" },
    { id: "id:other.md", path: "other.md", kind: "text" },
  ]);
  workspace.attach(session);
  workspace.refresh();
  workspace.state.openFile = "id:other.md";
  session.files = session.files.filter((file) => file.id !== "id:other.md");
  workspace.refresh();
  assert.equal(workspace.state.openFile, "id:main.md", "a deleted open file falls back to the opening file");
}

// A figure renamed by somebody else is still the figure being looked at, and
// stays open if it was open.
{
  const { workspace } = build();
  const figure = { id: "fig.png", path: "fig.png", kind: "asset", sha: "sha-fig" };
  const session = fakeSession([{ id: "id:main.md", path: "main.md", kind: "text" }, figure]);
  workspace.attach(session);
  workspace.refresh();
  workspace.show(figure);
  assert.equal(workspace.state.figure.path, "fig.png");
  session.files = [session.files[0], { ...figure, id: "moved.png", path: "moved.png" }];
  workspace.refresh();
  assert.equal(workspace.state.figure.path, "moved.png", "the renamed figure is followed by its digest");
  assert.equal(workspace.state.openFile, "moved.png", "and stays the open file");
}

// The file a link named is opened once, for an editor from the session and
// for a link holder from the project the server sent.
{
  const entries = [{ id: "id:main.md", path: "main.md", kind: "text" }, { id: "id:ch.md", path: "ch.md", kind: "text" }];
  const reader = build({ arrivedFile: "ch.md", canEdit: () => false });
  const project = { tree: { files: {
    "main.md": { kind: "text", id: "id:main.md", digest: "a" },
    "ch.md": { kind: "text", id: "id:ch.md", digest: "b" },
    "fig.png": { kind: "asset", digest: "c" },
  } }, texts: { "main.md": "# Main\n{{< include ch.md >}}\n", "ch.md": "Chapter\n" } };
  reader.workspace.fromProject(project);
  reader.workspace.fromProject(project);
  assert.deepEqual(reader.events.arrived, ["ch.md"], "a link holder opens it, once");
  assert.deepEqual(reader.workspace.state.files.map((file) => file.path), ["ch.md", "fig.png", "main.md"], "by path");
  assert.equal(reader.workspace.state.files.find((file) => file.path === "fig.png").id, "fig.png", "a figure is keyed by its path");
  assert.equal(reader.workspace.state.openFile, "id:main.md", "the file the project opens on is open");

  const editor = build({ arrivedFile: "ch.md" });
  editor.workspace.attach(fakeSession([...entries]));
  editor.workspace.refresh();
  editor.workspace.refresh();
  assert.deepEqual(editor.events.arrived, ["ch.md"], "an editor opens it, once");
}

// A stale menu callback still needs permission when it runs, even while the
// session remains attached during controlled close.
{
  let allowed = true;
  const entry = { id: "id:main.md", path: "main.md", kind: "text" };
  const session = fakeSession([entry]);
  const { workspace, said, events } = build({ canEdit: () => allowed });
  workspace.attach(session);
  allowed = false;

  assert.throws(() => workspace.addText("new.md"), /read-only/);
  assert.throws(() => workspace.addFolder("new-folder"), /read-only/);
  assert.throws(() => workspace.relocate([entry], "new-folder"), /read-only/);
  assert.throws(() => workspace.remove([entry]), /read-only/);
  assert.throws(() => workspace.duplicate(entry, "copy.md"), /read-only/);
  await assert.rejects(workspace.addFigure({ name: "fig.png" }), /read-only/);
  await assert.rejects(workspace.addDroppedText({ name: "new.md", text: async () => "x" }), /read-only/);
  assert.deepEqual(session.list(), [entry]);
  assert.deepEqual(session.folders(), []);
  assert.deepEqual(session.removed, []);
  assert.deepEqual(said, []);
  assert.equal(events.paints, 0);
}

// Adding: the placement rules are applied before anything is written, and
// what was added becomes the open file.
{
  const { workspace, events } = build();
  const session = fakeSession([{ id: "id:main.md", path: "main.md", kind: "text" }]);
  workspace.attach(session);
  workspace.addText("chapter.md");
  assert.equal(workspace.state.openFile, "id:chapter.md");
  assert.deepEqual(session.added, [{ path: "chapter.md", text: "" }]);
  assert.equal(events.paints, 1, "a new file changes what a compiler would produce");
  assert.throws(() => workspace.addText("notes.exe"), /allowed file extensions are \.md, \.tex, \.png/);
  assert.throws(() => workspace.addText("main.md"), /already a file or folder/);
  assert.throws(() => workspace.addText("build.log"), /allowed file extensions are \.md, \.tex, \.png/);
}

// A figure: the bytes go to the store and the name goes into the shared
// document, in that order, and an upload that lands in a session that has
// since changed installs nothing.
{
  const { workspace } = build();
  const session = fakeSession([{ id: "id:main.md", path: "main.md", kind: "text" }]);
  workspace.attach(session);
  const path = await workspace.addFigure({ name: "figure.png" });
  assert.equal(path, "figure.png");
  assert.deepEqual(session.assets, [{ path: "figure.png", sha: "sha-new" }]);
}
{
  const swapped = build({
    upload: async () => {
      swapped.workspace.attach(fakeSession());
      return { sha: "sha-new" };
    },
  });
  swapped.workspace.attach(fakeSession([{ id: "id:main.md", path: "main.md", kind: "text" }]));
  await assert.rejects(swapped.workspace.addFigure({ name: "figure.png" }), /editing session changed/);
}

// Replacing a figure is tied to the digest the caller saw. If it changes
// while the new bytes are uploading, do not install the replacement.
{
  let finishUpload;
  const upload = new Promise((resolve) => { finishUpload = resolve; });
  const { workspace } = build({ upload: () => upload });
  const existing = { id: "fig.png", path: "fig.png", kind: "asset", sha: "sha-before" };
  const session = fakeSession([existing]);
  workspace.attach(session);
  const pending = workspace.addFigure({ name: "replacement.png" }, "fig.png", existing);
  session.files = [{ ...existing, sha: "sha-after" }];
  finishUpload({ sha: "sha-new" });
  await assert.rejects(pending, /changed/);
  assert.deepEqual(session.assets, []);
}

// A text dropped is read before it is placed, and the same session check
// applies: reading a file yields to other editors.
{
  const { workspace, events } = build();
  const session = fakeSession([{ id: "id:main.md", path: "main.md", kind: "text" }]);
  workspace.attach(session);
  await workspace.addDroppedText({ name: "notes.md", text: async () => "dropped" });
  assert.deepEqual(session.added, [{ path: "notes.md", text: "dropped" }]);
  assert.equal(workspace.state.openFile, "id:notes.md");
  assert.equal(events.paints, 1);
}

// Replacing a text file is also tied to the identity the caller saw. A
// rename or replacement while its bytes are being read must leave the new
// contents unapplied.
{
  let finishRead;
  const file = { name: "replacement.md", text: () => new Promise((resolve) => { finishRead = resolve; }) };
  const { workspace } = build();
  const existing = { id: "id:notes.md", path: "notes.md", kind: "text" };
  const session = fakeSession([existing]);
  workspace.attach(session);
  const pending = workspace.addDroppedText(file, "notes.md", existing);
  session.files = [{ ...existing, id: "id:other.md" }];
  finishRead("replacement");
  await assert.rejects(pending, /changed/);
  assert.deepEqual(session.added, []);
}

// Moving files says so: a reference in a source file is not rewritten, and
// somebody has to know that.
{
  const { workspace, said } = build();
  workspace.attach(fakeSession());
  workspace.relocate([{ path: "a.md" }], "folder", false);
  assert.match(said[0], /were not rewritten/);
}

// Removing a file repaints the preview.
{
  const { workspace, events } = build();
  const session = fakeSession();
  workspace.attach(session);
  workspace.remove([{ path: "a.md" }]);
  assert.equal(session.removed.length, 1);
  assert.equal(events.paints, 1);
}

// Where everyone is, and who they are, are read together.
{
  const { workspace } = build();
  workspace.attach(fakeSession());
  workspace.refreshPeers();
  assert.deepEqual([...workspace.state.peersByFile.keys()], ["id:main.md"]);
  assert.deepEqual(workspace.state.participants, ["ada"]);
}

// The figure being looked at has its bytes fetched, and a fetch that comes
// back for a figure nobody is looking at any more is dropped.
{
  let settle;
  const { workspace } = build({
    gather: () => new Promise((resolve) => { settle = () => resolve({ assets: {}, urls: { "fig.png": "blob:fig" } }); }),
  });
  workspace.attach(fakeSession());
  workspace.state.figure = { path: "fig.png", sha: "sha-fig" };
  workspace.watchFigure();
  workspace.state.figure = null;
  settle();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(workspace.state.figureUrl, "", "a figure nobody is looking at gets no URL");
}

// What the toolbar names, and whether this browser could preview it.
{
  const { workspace } = build();
  const session = fakeSession([
    { id: "id:main.md", path: "main.md", kind: "text" },
    { id: "fig.png", path: "fig.png", kind: "asset" },
  ]);
  workspace.attach(session);
  workspace.refresh();
  assert.equal(workspace.openPath(), "main.md");
  assert.equal(workspace.canPreview(), true);
  workspace.state.openFile = "fig.png";
  assert.equal(workspace.openPath(), "fig.png");
  assert.equal(workspace.canPreview(), false, "a figure is not a document to preview");
}

console.log("workspace: the directory, its rules, and what is open in it");

// Revocation can happen while the same workspace stays attached and reads a file.
{
  let allowed = true;
  let finishRead;
  const { workspace } = build({ canEdit: () => allowed });
  const session = fakeSession([]);
  workspace.attach(session);
  const pending = workspace.addDroppedText({
    name: "uncommitted.md",
    text: () => new Promise((resolve) => { finishRead = resolve; }),
  });
  allowed = false;
  finishRead("this text must stay out of the document");
  await assert.rejects(pending, /editing session changed/);
  assert.deepEqual(session.list(), []);
}
