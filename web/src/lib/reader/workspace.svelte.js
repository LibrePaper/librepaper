// The project directory, as the file list shows it.
//
// This owns the directory rather than borrowing it: the files, the folders,
// which one is open, where everyone's caret is, the deployment's placement
// rules, and the figure being looked at all live here, and Reader reads them
// from `state`. What it takes in return are effects it cannot perform itself
// -- saying something to the reader, asking for a repaint, re-pointing the
// preview -- and the session the directory belongs to, which arrives later
// than this module does and is handed over with `attach`.
//
// Holding the list as state rather than deriving it is not a shortcut: what
// it would be derived from is a CRDT that changes outside Svelte's knowledge,
// so a change is an event to be observed, not a value to be recomputed.

import { checkPlacement } from "../file-manager.js";
import * as figures from "../figures.js";
import * as renderers from "../renderers.js";
import { authHeaders, uploadAsset } from "../api.js";
import { openingFile } from "../opening.js";
import { m } from "../paraglide/messages.js";

/** @typedef {ReturnType<typeof import("../collab.js").join>} WorkspaceSession */
/** @typedef {ReturnType<WorkspaceSession["list"]>[number]} WorkspaceFile */
/** @typedef {Parameters<WorkspaceSession["setRules"]>[0]} WorkspaceRules */

/** @param {{ slug: string, key?: string, canEdit?: () => boolean, arrivedFile?: string, say?: (message: string) => void, paint?: () => void, retarget?: () => void, onarrived?: (file: WorkspaceFile) => void, upload?: typeof uploadAsset, gather?: typeof figures.gather }} options */
export function createWorkspace({
  slug,
  key = "",
  canEdit = () => false,
  // The file named by the link this reader arrived on, if any. Opened once,
  // the first time the directory is read. An editor's source pane opens on it;
  // a link holder's document pane shows it in place of the preview.
  arrivedFile = "",
  /// Said when a move has a consequence the file list cannot show: nothing on
  /// screen looks wrong, and the break is in the source files that named the
  /// old path.
  say = () => {},
  paint = () => {},
  // The preview follows the open file unless one was locked, and which file
  // that is can change with any directory read.
  retarget = () => {},
  onarrived = () => {},
  upload = uploadAsset,
  gather = figures.gather,
}) {
  /** @type {{ files: WorkspaceFile[], folders: string[], openFile: string, peersByFile: Map<string, string[]>, participants: Array<{ key: string, name: string, colour: string }>, rules: WorkspaceRules, figure: WorkspaceFile | null, figureUrl: string }} */
  const state = $state({
    files: [],
    folders: [],
    openFile: "",
    peersByFile: new Map(),
    participants: [],
    // The deployment's rules, which say what a path may be and what may sit
    // at one. Fetched rather than compiled in, so a deployment that widens
    // its extension lists widens them here too.
    rules: {},
    // The figure being looked at, when the chosen file is one, and the URL
    // its bytes were fetched to. Held rather than derived because the bytes
    // it needs are fetched.
    figure: null,
    figureUrl: "",
  });

  let session = null;
  let arrivedOpened = false;
  let rulesLoaded = false;

  /// The session whose directory this is. Called once the collaboration
  /// session exists, and again with `null` when it goes away. It does not
  /// read the directory: the first read is the caller's to schedule, because
  /// it is the one that re-points the preview and there is exactly one right
  /// moment for that in the joining sequence.
  /** @param {WorkspaceSession | null} active */
  function attach(active) {
    session = active;
    if (session && rulesLoaded) session.setRules(state.rules);
  }

  /** @param {WorkspaceRules} rules */
  function setRules(rules) {
    rulesLoaded = true;
    state.rules = rules || {};
    session?.setRules(state.rules);
    refresh();
  }

  /// Reading the directory into the list. Deliberately does not paint: the
  /// first call happens while the session is still being joined, before the
  /// frame has even navigated to the documents origin, and a paint sent then
  /// is a postMessage to a window that is not there yet. What paints is a
  /// *change* -- Reader's `filesChanged` -- and the first paint of all is the
  /// one the arriving text triggers, as it always was.
  function refresh() {
    if (!session) return;
    const previousFigure = state.figure;
    const previousFiles = state.files;
    state.files = session.list();
    state.folders = session.folders();
    if (previousFigure) {
      const moved = state.files.filter((file) => file.kind === "asset" && file.sha === previousFigure.sha
        && !previousFiles.some((previous) => previous.path === file.path));
      const current = state.files.find((file) => file.kind === "asset" && file.path === previousFigure.path)
        || (moved.length === 1 ? moved[0] : null);
      state.figure = current || null;
      if (current && state.openFile === previousFigure.id) state.openFile = current.id;
    }
    settle(session.tree().texts);
  }

  /// The directory of a link holder, who has no session: the list is the
  /// project the server last sent, in the shape the session would give. A
  /// text is keyed by the id the server names it by and a figure by its path,
  /// as in a session. Folders are left to the list, which derives them from
  /// the paths.
  /** @param {{ tree?: { files?: Record<string, { kind: string, id?: string, digest?: string }> }, texts?: Record<string, string> }} project */
  function fromProject(project) {
    const tree = project?.tree || {};
    state.files = Object.entries(tree.files || {}).map(([path, file]) => ({
      id: file.kind === "asset" ? path : file.id || path,
      path,
      ...(file.kind === "asset" ? { sha: file.digest } : {}),
      kind: /** @type {"text" | "asset"} */ (file.kind === "asset" ? "asset" : "text"),
    })).sort((a, b) => a.path.localeCompare(b.path));
    state.folders = [];
    if (state.figure && !state.files.some((file) => file.kind === "asset" && file.id === state.figure.id)) state.figure = null;
    settle(project?.texts || {});
  }

  /// What both ways of reading the directory do once the list is in place:
  /// keep the open file one that exists, and open the file the link named.
  /** @param {Record<string, string>} texts */
  function settle(texts) {
    // A file that went away under this browser -- somebody else deleted it --
    // leaves the pane showing something that is not there any more, so it
    // falls back to the document itself.
    if (state.openFile && !state.files.some((file) => file.id === state.openFile)) state.openFile = "";
    // Nothing open: the project lands on the file its opening rule names. This
    // runs when files first appear and again only when the open file is deleted.
    if (!state.openFile && state.files.length) {
      const landing = openingFile(texts);
      const file = landing && state.files.find((file) => file.kind === "text" && file.path === landing);
      if (file) state.openFile = file.id;
    }
    // The file the link named, if the project has one by that name. It is
    // opened once, through the same function a click on the list uses.
    if (arrivedFile && !arrivedOpened && state.files.length) {
      arrivedOpened = true;
      const named = state.files.find((file) => file.path === arrivedFile);
      if (named) onarrived(named);
    }
    retarget();
  }

  function refreshPeers() {
    if (!session) return;
    state.peersByFile = session.whereEveryoneIs();
    state.participants = session.participants();
  }

  /// Show a file. A figure has no editor: choosing one shows it instead. The
  /// id of an asset is its path, since its bytes are not in the shared
  /// document and there is nothing else to key it by.
  /** @param {WorkspaceFile} file */
  function show(file) {
    state.openFile = file.id;
    state.figure = file.kind === "asset" ? file : null;
  }

  function editable() {
    if (!canEdit()) throw new Error(m.common_project_read_only());
  }

  /** @param {"text" | "asset"} kind @param {string} path @param {WorkspaceFile} [existing] */
  function uploadPath(kind, path, existing) {
    const files = session.list();
    let target;
    if (existing) {
      target = files.find((item) => item.id === existing.id);
      if (!target || target.kind !== kind || target.path !== existing.path
        || (kind === "asset" && target.sha !== existing.sha)) {
        throw new Error(m.common_item_changed({ path: existing.path }));
      }
      path = existing.path;
    }
    const placed = checkPlacement(state.rules, { kind, path }, target ? files.filter((item) => item !== target) : files, session.folders());
    if (existing && placed !== existing.path) throw new Error(m.common_item_changed({ path: existing.path }));
    return placed;
  }

  /** @param {string} path */
  function addText(path) {
    editable();
    const placed = checkPlacement(state.rules, { kind: "text", path }, session.list(), session.folders());
    state.openFile = session.addText(placed, "");
    paint();
  }

  /// A text dropped or chosen is read and added as a file. Its bytes are
  /// words, so they belong in the shared document rather than in the store.
  /** @param {File} file @param {string} [path] @param {WorkspaceFile} [existing] */
  async function addDroppedText(file, path = file.name, existing) {
    editable();
    const active = session;
    const text = await file.text();
    if (session !== active || !canEdit()) throw new Error(m.workspace_session_changed());
    const placed = uploadPath("text", path, existing);
    if (existing) {
      session.replaceText(existing.id, text);
      state.openFile = existing.id;
    } else {
      state.openFile = session.addText(placed, text);
    }
    paint();
  }

  /// A figure: the bytes go to the store and the name goes into the shared
  /// document, in that order. The name is this browser's to give; the bytes
  /// are the server's to keep, under their own digest.
  ///
  /// The two are separate requests, which is why the server keeps a figure
  /// nothing refers to for an hour: between them there is a moment when the
  /// bytes are stored and nothing names them.
  /** @param {File} file @param {string} [path] @param {WorkspaceFile} [existing] */
  async function addFigure(file, path = file.name, existing) {
    editable();
    const active = session;
    const placed = uploadPath("asset", path, existing);
    const { sha } = await upload(slug, file, key);
    // An upload yields to other editors; recheck before installing its name.
    if (session !== active || !canEdit()) throw new Error(m.workspace_session_changed());
    const checked = uploadPath("asset", placed, existing);
    session.putAsset(existing?.id ?? checked, sha);
    paint();
    return placed;
  }

  /** @param {string} path */
  function addFolder(path) {
    editable();
    session.addFolder(path, state.rules);
  }

  /** @param {Array<WorkspaceFile | { kind: "folder", id: string, path: string }>} entries @param {string} destination @param {boolean} [rename] */
  function relocate(entries, destination, rename) {
    editable();
    const plan = session.relocate(entries, destination, state.rules, rename);
    if (plan.files.some((file) => file.path !== file.previousPath)) {
      say(m.workspace_files_moved());
    }
  }

  /** @param {Array<WorkspaceFile | { kind: "folder", id: string, path: string }>} entries */
  function remove(entries) {
    editable();
    session.removeEntries(entries);
    paint();
  }

  /** @param {WorkspaceFile} entry @param {string} path */
  function duplicate(entry, path) {
    editable();
    session.duplicateEntry(entry, path, state.rules);
  }

  /// The figures a document already holds, offered to the insert dialog
  /// beside whatever the editor says is in scope.
  function assets() {
    return session.list().filter((file) => file.kind === "asset");
  }

  /// The URL a figure's bytes were fetched to, for a preview of an insertion.
  /** @param {string} path */
  async function assetUrl(path) {
    const sha = session?.tree?.().digests?.[path];
    if (!sha) return "";
    const held = await gather(slug, { [path]: sha }, authHeaders(key));
    return held.urls[path] || "";
  }

  /// Fetch the bytes of whichever figure is being looked at. The fetch is
  /// checked against the figure still wanted on the way back: a reader
  /// clicking down a list of figures starts one of these per click.
  function watchFigure() {
    const wanted = state.figure;
    if (!wanted) {
      state.figureUrl = "";
      return;
    }
    gather(slug, { [wanted.path]: wanted.sha }, authHeaders(key))
      .then((held) => {
        if (state.figure === wanted) state.figureUrl = held.urls[wanted.path] || "";
      })
      .catch(() => {
        if (state.figure === wanted) state.figureUrl = "";
      });
  }

  /// Whether the open file is one this browser could preview on its own.
  function canPreview() {
    return state.files.some((file) => file.id === state.openFile && file.kind === "text"
      && Boolean(renderers.previewFormatOf(file.path)));
  }

  /// The path of the open file, which is what the toolbar names.
  function openPath() {
    return state.files.find((file) => file.id === state.openFile)?.path || "";
  }

  return {
    state,
    attach,
    setRules,
    refresh,
    fromProject,
    refreshPeers,
    show,
    addText,
    addDroppedText,
    addFigure,
    addFolder,
    relocate,
    remove,
    duplicate,
    assets,
    assetUrl,
    watchFigure,
    canPreview,
    openPath,
  };
}
