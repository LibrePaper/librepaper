<script module>
  // Vim is switched on for every file at once, held in one compartment per
  // view rather than baked into a file's state, so flipping the setting
  // reconfigures the live editor without dropping the caret, the scroll
  // position or the undo history.
  import { Compartment, Prec as vimPrec, StateField } from "@codemirror/state";
  import { ViewPlugin } from "@codemirror/view";
  import { cursorAt } from "../lib/loro-cursor.js";
  import { undo as undoFn, redo as redoFn } from "../lib/loro-undo.js";
  import { loroSyncAnnotation } from "../../vendor/loro-codemirror/sync.ts";
  import { keymap } from "@codemirror/view";
  import { mode, onMode } from "../lib/theme.js";
  import { searchMarks } from "../lib/search-marks.js";

  // The keys the editor answers to: Vim's, Emacs's, or nothing extra. One
  // compartment, whichever is chosen, so switching swaps one for the other.
  const vimCompartment = new Compartment();
  // CodeMirror's own light or dark base styles; the colours come from the
  // page's variables. One theme of each, made once: every EditorView.theme()
  // call mints a new class and style sheet, and a state is told which of the
  // two it holds by that class.
  const themeCompartment = new Compartment();
  const darkTheme = EditorView.theme({}, { dark: true });
  const lightTheme = EditorView.theme({}, { dark: false });
  const themeFor = (dark) => (dark ? darkTheme : lightTheme);
  // The compartment lives in each state, so a cached state keeps the theme it
  // was last shown with. It is set again whenever a state is activated.
  function syncTheme(target) {
    target?.dispatch({ effects: themeCompartment.reconfigure(themeFor(mode() === "dark")) });
  }

  // Each switch in the Editor settings is a compartment of its own, so turning
  // one over changes open editors in place. Like the theme, a cached state is
  // brought into line with the setting when it is activated.
  const completionCompartment = new Compartment();
  const bracketsCompartment = new Compartment();
  const latexAssistCompartment = new Compartment();
  const spellcheckCompartment = new Compartment();
  const checkCompartment = new Compartment();
  // The visual layer is drawn only for LaTeX, Typst and Markdown, and its colours follow
  // the page's mode, so it is brought into line when a file or the mode changes.
  // The matches of the project search, marked while its panel is open.
  const searchCompartment = new Compartment();
  // The line numbers, active-line highlight and fold gutter are source-code chrome. They are left
  // off where the visual layer draws the file, so the page reads as a document rather than code.
  // The bracket keymap goes with auto-closing brackets. Its Backspace deletes an
  // empty pair even without closeBrackets, so leaving it in the main keymap
  // would leave the switch half off.
  // Typing wakes completion only where a source can answer (see completionWake), so prose costs no query.
  const completionOn = (on, project) => (on ? [autocompletion({ activateOnTyping: false }), completionWake(project)] : []);
  // The LaTeX \end insertion and environment indentation, for LaTeX files only.
  const latexAssistOn = (on, isLatex) => (isLatex ? latexAssistExtensions(on) : []);
  const bracketsOn = (on) => (on ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : []);
  const checkOn = (on, citations, index) => (on ? [lintGutter(), citations, index] : []);
  // The checker for a source, chosen from the setting, the dialect, the prose
  // format of the file and its text, which is read only when Harper is asked for. Code and data files get no checker, and
  // the browser's spellcheck is off there, where every identifier would be
  // underlined. A prose file gets Harper when the setting says so, this
  // deployment serves it and the text is English. Any other prose file gets
  // the browser's spellcheck, with its markup skipped by spellcheckExtension.
  const usesHarper = (proofing, prose, text) =>
    proofing === "harper" && harperAvailable() && isEnglishDocument(text(), prose);
  const proofingOn = (proofing, dialect, prose, text) => {
    if (!prose || proofing === "off") return EditorView.contentAttributes.of({ spellcheck: "false" });
    if (usesHarper(proofing, prose, text)) return harperExtension(prose, dialect);
    return spellcheckExtension(prose);
  };

  /** @type {StateField<ReturnType<typeof import("../lib/browser-edit-history.js").createBrowserEditHistory> | undefined>} */
  const editHistoryField = StateField.define({
    create: () => undefined,
    update: (history) => history,
  });

  // inputEvent fires before Vim acts, while vim-keypress would see the new
  // mode after keys such as `i` or the motion ending `ciw`.
  const vimUndoBoundaryPlugin = ViewPlugin.fromClass(class {
    constructor(view) {
      this.cm = view.cm;
      this.history = view.state.field(editHistoryField, false);
      this.history?.startVim(this.cm?.state.vim?.insertMode === true);
      this.onInput = (event) => {
        if (event.type === "handleKey") this.history?.onVimKey();
      };
      this.onMode = (event) => {
        this.history?.onVimMode(event.mode === "insert" || event.mode === "replace");
      };
      this.cm?.on("inputEvent", this.onInput);
      this.cm?.on("vim-mode-change", this.onMode);
    }

    update(update) {
      const localEdit = update.transactions.some((transaction) =>
        transaction.docChanged && transaction.annotation(loroSyncAnnotation) === undefined
      );
      if (localEdit) this.history?.onVimLocalEdit();
    }

    destroy() {
      this.cm?.off("inputEvent", this.onInput);
      this.cm?.off("vim-mode-change", this.onMode);
      this.history?.endVim();
    }
  });
  const vimUndoBoundaries = vimPrec.lowest(vimUndoBoundaryPlugin);

  // Each package is fetched only once a browser asks for its keys, and every
  // editor on the page shares the one download and the one module. Once it
  // has resolved, `resolvedVim` (or `resolvedEmacs`) lets a later switch
  // reconfigure a compartment right away, with nothing to await.
  let vimPromise = null;
  let resolvedVim = null;
  let emacsPromise = null;
  let resolvedEmacs = null;
  function loadVim() {
    if (!vimPromise) {
      vimPromise = import("@replit/codemirror-vim").then(({ Vim, vim }) => {
        defineExCommands(Vim);
        resolvedVim = [vim({ status: true }), vimUndoBoundaries];
        return resolvedVim;
      });
    }
    return vimPromise;
  }

  // Emacs undoes with C-/ (and C-_ and C-x u), which route through the Loro
  // undo manager so an undo stays this collaborator's, as Vim's `u` is above.
  function loadEmacs() {
    if (!emacsPromise) {
      emacsPromise = import("@replit/codemirror-emacs").then(({ emacs }) => {
        resolvedEmacs = [keymap.of([
          { key: "Ctrl-/", run: undoFn, preventDefault: true },
          { key: "Ctrl-_", run: undoFn, preventDefault: true },
          { key: "Ctrl-x u", run: undoFn, preventDefault: true }
        ]), emacs()];
        return resolvedEmacs;
      });
    }
    return emacsPromise;
  }

  // The extension for a choice of keys, when it has already been fetched.
  function resolvedKeys(want) {
    return want === "vim" ? resolvedVim : want === "emacs" ? resolvedEmacs : [];
  }

  // `Vim` is a module-wide singleton: defining these twice would be
  // redefining them, not adding a second copy, so the guard is what keeps a
  // second mounted editor -- or a hot reload -- from doing that.
  let exCommandsDefined = false;
  // The Ex commands close over no component: the view they run against is
  // whatever `cm.cm6` names, looked up here to find which editor asked.
  const viewCallbacks = new WeakMap();

  // Vim's `u` leaves one cursor at the start of what came back, in normal
  // mode. The undo plugin puts back the selection the change was made with,
  // in a timeout of its own, and Vim's `dd` made that selection a line; a
  // range put back from outside reads to Vim as visual mode, and the next
  // keys go wrong. So once that selection has landed it is collapsed, which
  // also takes Vim out of visual mode.
  function settleAfterHistory(view) {
    setTimeout(() => {
      const range = view.state.selection.main;
      if (!range.empty) view.dispatch({ selection: { anchor: range.from } });
    }, 0);
  }

  function defineExCommands(Vim) {
    if (exCommandsDefined) return;
    exCommandsDefined = true;
    const save = (cm) => viewCallbacks.get(cm.cm6)?.onsave?.();
    const quit = (cm) => viewCallbacks.get(cm.cm6)?.onquit?.();
    // `:w` reports whether this browser's work has reached the server; there
    // is no save to perform, so the status is the whole of the answer.
    Vim.defineEx("write", "w", save);
    // `:q` closes the source pane, showing the document alone.
    Vim.defineEx("quit", "q", quit);
    Vim.defineEx("wq", "wq", (cm) => {
      save(cm);
      quit(cm);
    });
    Vim.defineEx("xit", "x", (cm) => {
      save(cm);
      quit(cm);
    });
    // Vim's built-in `u` and Ctrl-R route through their respective handlers.
    Vim.defineAction("loroUndo", (cm) => {
      const done = undoFn(cm.cm6);
      if (done) settleAfterHistory(cm.cm6);
      return done;
    });
    Vim.defineAction("loroRedo", (cm) => {
      const done = redoFn(cm.cm6);
      if (done) settleAfterHistory(cm.cm6);
      return done;
    });
    Vim.mapCommand("u", "action", "loroUndo", {}, {});
    Vim.mapCommand("<C-r>", "action", "loroRedo", {}, {});
  }
</script>

<script>
  // The source, in CodeMirror, shared with everyone else editing it.
  //
  // The binding is loro-codemirror: multiple editors across files share the
  // same LoroDoc, and each file has a LoroText within it. Two people typing
  // in the same sentence converge without either waiting for the other, and
  // each of them keeps their own caret, selection and undo history.
  import { ChangeSet, EditorSelection, EditorState, Prec, StateEffect, Text, Transaction } from "@codemirror/state";
  import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, dropCursor, rectangularSelection, drawSelection } from "@codemirror/view";
  import { defaultKeymap, indentWithTab, selectAll, toggleTabFocusMode } from "@codemirror/commands";
  import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, snippet, startCompletion } from "@codemirror/autocomplete";
  import { searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search";
  import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
  import {
    lintGutter,
    lintKeymap,
    setDiagnostics as setLintDiagnostics,
    forEachDiagnostic,
  } from "@codemirror/lint";
  import { supportsFormat } from "../lib/prosemirror-shared/formats.js";
  import FormattingToolbar from "./FormattingToolbar.svelte";
  import { createBrowserEditHistory } from "../lib/browser-edit-history.js";
  import { createDocumentSession } from "../lib/document-session.js";
  import { sourceBinding } from "../lib/source-binding.js";
  import { ephemeralEffect, ephemeralStateField } from "../../vendor/loro-codemirror/ephemeral.ts";
  import { visualPeers, publishVisualSelection, localCursorUser } from "../lib/visual-presence.js";
  import { createEditorController } from "../lib/editor-controller.js";
  import { undoManagerField, undo as undoCommand, redo as redoCommand } from "../lib/loro-undo.js";

  import { sourceFormat, sourceLanguage } from "../lib/source-language.js";
  import { latexAssist as latexAssistExtensions } from "../lib/latex-language/index.js";
  import { onOrgSyntax, onTypstSyntax } from "../lib/source-trees.js";
  import { emphasisCommand } from "../lib/emphasis.js";
  import { canHeading, canLink, canList, headingEdit, linkEdit, listEdit, paragraphEdit } from "../lib/editing-shortcuts.js";
  import { ORG_COMMANDS } from "../lib/org-editing.js";
  import { pasteText } from "../lib/paste-html.js";
  import { pastesPlainAt } from "../lib/paste-context.js";
  import { sourceHighlighting } from "../lib/source-highlight.js";
  import { analyzeBibliography } from "../lib/bibliography-engine.js";
  import { cslText, cslToBibtex, cslYear, fetchDoi, normaliseDoi } from "../lib/doi.js";
  import { bibliographyCache, bibliographyCacheKey, bibliographyCompletion, bibliographyNeedsAnalysis, citationContext, selectedBibliographyFiles } from "../lib/bibliography.js";
  import { citationKeysExtension, citationsChanged } from "../lib/citation-keys-extension.js";
  import { completionExtension, completionWake, formatOfPath } from "../lib/completion/index.js";
  import { createLiveIndex } from "../lib/document-index/live.js";
  import { labelList } from "../lib/document-index/labels.js";
  import { indexEditing, indexDiagnostics, indexChanged } from "../lib/document-index-extensions/index.js";
  import { goToDefinition } from "../lib/document-index-extensions/navigation.js";
  import { findReferencesCommand } from "../lib/document-index-extensions/references.js";
  import { renameCommand } from "../lib/document-index-extensions/rename.js";
  import { searchZotero, zoteroItem } from "../lib/desktop/client.js";
  import { changeMarks, changeMarkClicks, setChangeMarks } from "../lib/change-marks.js";
  import { sourceCommentBar } from "../lib/source-comment-bar.js";
  import { VERBS } from "../lib/annotating.js";
  import { commentMarks, commentMarksField, setCommentMarks as setCommentMarksEffect } from "../lib/source-comment-marks.js";
  import { authorshipRuns, summarize, markSpans } from "../lib/authorship.js";
  import { authorshipMarks, setAuthorshipMarks } from "../lib/authorship-marks.js";
  import { CHANGES, PRUNE_ORIGIN, resolveFileCached, prune } from "../lib/track-changes.js";
  import { bibliographyFormat as formatOf, bibliographyImportTargets as listBibliographyImportTargets, planBibliographyImports } from "../lib/bibliography-import.js";
  import { ANCHORS_ORIGIN } from "../lib/anchors.js";
  import { editTextOf, planSourceEdits } from "../lib/edit-transactions.js";
  import { visualChangeSet } from "../lib/visual-changes.js";
  import { changedRange } from "../lib/changed-range.js";
  import { projectDirectory } from "../lib/projection.js";
  import { openingFile } from "../lib/opening.js";
  import { toLf, healLineEndings, LINE_ENDINGS_ORIGIN } from "../lib/line-endings.js";
  import { mapAdditionalInsertEdit, insertStartAfterEdits, insertResultSelection } from "../lib/insert-plan.js";
  import { attachEditorZoom } from "../lib/editor-zoom.js";
  import { start as startEditorType, onFont, onLineHeight, onSize, size, setSize, DEFAULT_SIZE } from "../lib/editor-type.js";
  import { snippetTemplate } from "../lib/snippet-template.js";
  import { FLASH_MS, flashPresence, presenceFlash } from "../lib/presence-flash.js";
  import { LANDING_FLASH_MS, flashLanding, landingFlash } from "../lib/landing-flash.js";
  import { formatOf as documentFormat } from "../lib/formats.js";
  import { spellcheckExtension } from "../lib/spellcheck/extension.js";
  import { harperExtension } from "../lib/harper/extension.js";
  import { harperAvailable } from "../lib/harper/client.js";
  import { isEnglishDocument } from "../lib/harper/language.js";
  import { untrack, tick } from "svelte";
  import { m } from "../lib/paraglide/messages.js";
  import { report } from "../lib/crash.js";
  import { clipboardReadable } from "../lib/clipboard-readable.js";
  import ProseMirrorPane from "./ProseMirrorPane.svelte";

  // Whether what is typed here is recorded as a tracked change is not a prop
  // to follow. It starts from `tracking` and is flipped by `startTracking` and
  // `stopTracking`; the plugin below reads it through a function, so flipping
  // it does not rebuild any state. Pending changes are drawn either way.
  //
  // `me` is who the tracked edits belong to, `{who, author}`. `selectedChange`
  // is the id of the change the reviewer is looking at.
  /** @type {{ me?: { who: string, author: string }, [key: string]: any }} */
  let { session, format = "", file = "", keys = "default", editable = true,
    completion = true, brackets = true, latexAssist = true, proofing = "browser", dialect = "american", check = true,
    tracking = false, me = { who: "", author: "" }, selectedChange = null,
    // A suggester's typing is always tracked: tracking starts on and cannot be stopped.
    suggestOnly = false,
    visual = false, editorToolbar = false, onvisual = undefined,
    imageUrl = null, compilerAssets = null, compilerProject = "",
    // { query, caseSensitive, wholeWord, regex } | null: the search whose matches are marked.
    searchQuery = null,
    // A getter for the files of the last run (or null); figures that are not project files are drawn from them.
    resultsFiles = null,
    figureEntry = "",
    // A getter from a file's path to the saved Quarto results of its last run, or null.
    quartoResults = null,
    // A getter from a file's path to the reference table of the last preview, or null.
    previewRefs = null,
    analyze = analyzeBibliography,
    onchange, oncaret, onfilechange, onbibliography, onsave, onquit, oncomment, onchangeselect, onEditInSource = null,
    // Whether the bar over a selection offers the annotating verbs, and what
    // a verb does with the selection (`onannotate(which, selection)`).
    annotating = false, onannotate,
    // The Authors tab's view of who wrote what: `{authors, only}`, where
    // `authors` maps each peer to its name, and `only` is the one author to
    // isolate, or null. Null turns the authorship marks off.
    authorship = null,
    // Called with the open file's `{rows, since, missing}` after each redraw,
    // or with null when there is no file to summarise or the marks are off.
    onauthorship = undefined,
    rules = null,
    // The path the preview renders, which Reader passes. It stands in for the
    // open file wherever the project as a whole is read.
    entry = "" } = $props();

  let tracked = $state(untrack(() => tracking || suggestOnly));

  // One field instance for the component, because it is one editor: a state
  // field is identified by the object, so building a fresh one per file would
  // make each file's state carry a field the view's other states do not have.
  const pendingChanges = changeMarks();
  // The same reasoning as `pendingChanges`: one instance, shared by every file.
  const commentMarkExtension = commentMarks({ onselect: (id) => oncomment?.(id) });
  // The same reasoning: a click on a tracked change selects its row in the Changes panel.
  const changeMarkClickExtension = changeMarkClicks({ onselect: (id) => onchangeselect?.(id) });

  // Every file's comment marks, as the reader sent them. Only the file on
  // screen is drawn; `show` draws it again when the file changes.
  /** @type {Array<import("../lib/source-comment-marks.js").CommentMark & { file: string }>} */
  let commentList = [];
  let pmReviewComments = $state.raw([]);
  function drawCommentMarks() {
    if (!showing) return;
    const marks = commentList.filter((entry) => entry.file === showing).map(({ file, ...mark }) => mark);
    pmReviewComments = marks;
    view?.dispatch({
      effects: setCommentMarksEffect.of(marks),
    });
  }

  // CodeMirror already maps these decorations through every local, remote
  // and undo transaction. Publish their resulting ranges before PM sync can
  // redraw review from the new source; never reuse the host's old offsets.
  function syncMappedCommentMarks(state, id) {
    if (!commentList.some(entry => entry.file === id)) return;
    const marks = state.field(commentMarksField, false);
    if (!marks) return;
    const byId = new Map(commentList.filter(entry => entry.file === id).map(entry => [String(entry.id), entry]));
    const mapped = [];
    marks.between(0, state.doc.length, (from, to, decoration) => {
      const entry = byId.get(decoration.spec.attributes?.["data-comment-id"]);
      if (entry) mapped.push({ ...entry, from, to });
    });
    commentList = [...commentList.filter(entry => entry.file !== id), ...mapped];
    pmReviewComments = mapped.map(({ file, ...mark }) => mark);
  }

  function syncVisualCommentMarks(id, changes) {
    if (id !== showing || !commentList.some((entry) => entry.file === id)) return;
    commentList = commentList.flatMap((entry) => {
      if (entry.file !== id) return [entry];
      const start = Math.max(0, entry.from);
      const end = Math.min(changes.length, entry.to);
      if (!(start < end)) return [];
      const from = changes.mapPos(start, 1);
      const to = changes.mapPos(end, -1);
      return from < to ? [{ ...entry, from, to }] : [];
    });
    pmReviewComments = commentList.filter((entry) => entry.file === id).map(({ file, ...mark }) => mark);
  }

  /// Sets the comment marks for every file, and draws the one on screen.
  /// Entries are `{id, file, from, to, highlight, color, selected}`.
  export function setCommentMarks(list) {
    commentList = list;
    drawCommentMarks();
  }

  // The bar over a selection, with the verbs to annotate it. Like the pending
  // changes it is one instance for the component, put in each file's state.
  const commentBar = sourceCommentBar({
    enabled: () => untrack(() => annotating) && untrack(() => editable),
    verbs: () => VERBS,
    onverb: (which) => onannotate?.(which, selection()),
  });
  // The same reasoning as `pendingChanges`: one field per editor, shared by
  // every file's state.
  const authorMarks = authorshipMarks();
  let pmReviewAuthors = $state.raw(null);
  let pmReviewChanges = $state.raw({ changes: [], gaps: [], orphans: [] });

  /// Redraw the pending changes over whichever file is on screen.
  ///
  /// A state carries no decorations until something puts them there, so this
  /// runs when a file is shown, after every document change (local or
  /// imported), and when the selection or the viewer changes.
  let drawnEmpty = null; // [view, file] of the last draw that held no changes
  function drawChanges() {
    if (!showing || !session) return;
    const resolved = session.doc.getMap(CHANGES).size
      ? resolveFileCached(session.doc, showing)
      : { changes: [], gaps: [], orphans: [] };
    pmReviewChanges = resolved;
    if (!view) return;
    // No changes now and none drawn last time: the marks are already empty.
    if (!session.doc.getMap(CHANGES).size) {
      if (drawnEmpty && drawnEmpty[0] === view && drawnEmpty[1] === showing) return;
      drawnEmpty = [view, showing];
    } else drawnEmpty = null;
    view.dispatch({
      effects: setChangeMarks.of({
        ...resolved,
        me,
        selected: selectedChange,
      }),
    });
  }

  // One redraw per tick, however many commits and transactions asked for it.
  let drawQueued = false;
  function scheduleDraw() {
    if (drawQueued) return;
    drawQueued = true;
    queueMicrotask(() => {
      drawQueued = false;
      drawChanges();
    });
  }

  /// Redraw the authorship marks over the file on screen, and tell the reader
  /// who wrote how much of it.
  ///
  /// Every run of text is found by walking the whole file, so this is not run
  /// on each keystroke: see `scheduleAuthorship`, which waits for a pause.
  function drawAuthorship() {
    if (!showing || !session) return;
    if (!authorship) {
      pmReviewAuthors = null;
      view?.dispatch({ effects: setAuthorshipMarks.of(null) });
      untrack(() => onauthorship?.(null));
      return;
    }
    const text = getTextFromDoc(showing);
    if (!text) {
      untrack(() => onauthorship?.(null));
      return;
    }
    const runs = authorshipRuns(session.doc, text);
    const { rows, since, missing } = summarize(runs, authorship.authors);
    pmReviewAuthors = { spans: markSpans(runs, authorship.authors, rows), only: authorship.only };
    view?.dispatch({
      effects: setAuthorshipMarks.of(pmReviewAuthors),
    });
    untrack(() => onauthorship?.({ rows, since, missing }));
  }

  // A document change re-walks the file only after 400 ms without another
  // change, and only while the Authors view is on. Remote edits come through
  // the document subscription, so they wait the same way.
  let authorshipTimer = 0;
  function scheduleAuthorship() {
    if (!authorship) return;
    clearTimeout(authorshipTimer);
    authorshipTimer = setTimeout(() => {
      authorshipTimer = 0;
      drawAuthorship();
    }, 400);
  }

  // Prune tidies records that have rested; it need not run on a keystroke. It
  // runs a few seconds after the last local edit, and at most about every 30
  // seconds of continuous typing, when the browser is idle.
  const PRUNE_QUIET_MS = 4000;
  const PRUNE_MAX_WAIT_MS = 30000;
  let pruneTimer = null;
  let pruneIdle = null;
  let pruneWaitingSince = 0;
  function scheduleIdlePrune() {
    const now = Date.now();
    if (!pruneWaitingSince) pruneWaitingSince = now;
    clearTimeout(pruneTimer);
    pruneTimer = setTimeout(runIdlePrune, Math.max(0, Math.min(PRUNE_QUIET_MS, pruneWaitingSince + PRUNE_MAX_WAIT_MS - now)));
  }
  function runIdlePrune() {
    pruneTimer = null;
    pruneWaitingSince = 0;
    const run = () => {
      pruneIdle = null;
      pruneTrackedRecords(session?.doc);
    };
    pruneIdle = typeof globalThis.requestIdleCallback === "function"
      ? { idle: globalThis.requestIdleCallback(run, { timeout: 5000 }) }
      : { timer: setTimeout(run, 0) };
  }
  function pruneTrackedRecords(doc) {
    if (!doc?.getMap(CHANGES).size) return;
    prune(doc);
    doc.commit({ origin: PRUNE_ORIGIN });
  }

  function cancelIdlePrune() {
    clearTimeout(pruneTimer);
    pruneTimer = null;
    pruneWaitingSince = 0;
    if (pruneIdle?.idle !== undefined) globalThis.cancelIdleCallback?.(pruneIdle.idle);
    if (pruneIdle?.timer !== undefined) clearTimeout(pruneIdle.timer);
    pruneIdle = null;
  }

  // Raw, because the result is replaced and never changed in place. As deep
  // state, the assignment would store a proxy of it, which is never `===` to
  // the cached result, so the cache-hit check in refreshBibliography would
  // always fail.
  let parsedBibliography = $state.raw(null);
  const editorController = createEditorController({
    getBinding: () => fileTarget,
    getSurfaceToken: surface => {
      if (useProseMirror) return surface === "visual" && fileTarget?.ownsPane(pmPane) ? pmPane.mountToken() : null;
      return surface === "source" && fileTarget?.isCurrent() ? sourceMountToken : null;
    },
    textRevision: textId => documentSession?.textRevision(textId) ?? 0,
  });
  // Every cached file state uses the history of this editor's session.
  let editHistory = null;
  /** @type {ReturnType<typeof createDocumentSession> | null} */
  let documentSession = null;

  function canWriteOffscreen(doc = session?.doc) {
    return Boolean(doc && activeDocument === doc && session?.doc === doc && fileTarget?.isCurrent() && documentSession?.canWriteOffscreen());
  }

  function prepareOffscreen(fileId, text, edits) {
    const doc = activeDocument;
    const owner = documentSession;
    if (!doc || !owner || doc !== session?.doc) return null;
    return owner.prepareOffscreen(fileId, text.id, edits, {
      tracked, me,
      readPath: () => activeDocument === doc && session?.doc === doc && documentSession === owner
        ? pathOfDoc(doc, fileId) : "",
    });
  }

  /// Start recording what is typed as tracked changes.
  export function startTracking() {
    tracked = true;
  }

  /// Stop recording. The changes already made stay pending in the document.
  /// A suggester's edits are always recorded, so this does nothing for them.
  export function stopTracking() {
    if (untrack(() => suggestOnly)) return;
    tracked = false;
  }

  /// Whether tracking is on, which the switch in the Changes panel reads back.
  export function trackingOn() {
    return tracked;
  }

  let bibliographyGeneration = 0;
  let bibliographyTimer = null;
  let lastBibliographyKey = "";
  function bibliographyEntries() { return parsedBibliography?.entries || []; }
  function bibliographyRequest() {
    const doc = session.doc;
    const tree = doc ? treeForDoc(doc) : { texts: {} };
    const id = showing;
    const main = pathOfDoc(doc, id) || entry;
    const activeFormat = formatOf(main);
    return { main, format: activeFormat, source: getTextFromDoc(id)?.toString?.() ?? tree.texts?.[main] ?? "", texts: tree.texts || {} };
  }
  function refreshBibliography() {
    if (typeof analyze !== "function" || !session) return;
    const generation = ++bibliographyGeneration;
    const request = bibliographyRequest();
    const key = bibliographyCacheKey(request);
    if (!bibliographyNeedsAnalysis(request)) {
      const changed = parsedBibliography !== null || key !== lastBibliographyKey;
      parsedBibliography = null; lastBibliographyKey = key;
      if (changed) citationsUpdated();
      onbibliography?.({ entries: [], diagnostics: [] }, request);
      return;
    }
    if (key !== lastBibliographyKey) { parsedBibliography = null; citationsUpdated(); }
    lastBibliographyKey = key;
    bibliographyCache.get(request, analyze, key).then((result) => {
      if (generation !== bibliographyGeneration) return;
      const newlyAvailable = !parsedBibliography && result.entries.length > 0;
      // A cache hit returns the very result already shown, so the citation
      // underlines have nothing new to draw.
      const unchanged = result === parsedBibliography;
      parsedBibliography = result;
      if (!unchanged) citationsUpdated();
      scheduleFacts();
      onbibliography?.(result, request);
      if (newlyAvailable && view?.hasFocus) {
        const currentFormat = formatOf(pathOfDoc(session.doc, showing));
        if (citationContext(view.state.doc.toString(), view.state.selection.main.head, currentFormat)) startCompletion(view);
      }
    }).catch((error) => {
      if (generation !== bibliographyGeneration) return;
      parsedBibliography = null;
      citationsUpdated();
      scheduleFacts();
      onbibliography?.({ entries: [], diagnostics: [{ severity: "warning", message: m.editor_bibliography_unavailable({ reason: error?.message || m.editor_parser_not_loaded() }), file: request.main, line: 0 }] }, request);
    });
  }
  // The project index follows any edit to any text, local or remote, any file
  // switch, and the parsed bibliography arriving.
  function scheduleFacts() {
    clearTimeout(indexTimer);
    indexDirty = true;
    indexTimer = setTimeout(refreshIndex, 300);
  }
  // The project index behind go to definition, hover, references, rename and
  // the index diagnostics. It follows the facts' cadence.
  const liveIndex = createLiveIndex();
  let indexTimer = null;
  // Set by any edit, local or remote, and cleared by a refresh. A query reads
  // the index through `currentIndex`, which refreshes first while it is set, so
  // offsets are never those of text that has since changed.
  let indexDirty = true;
  function currentIndex() {
    if (indexDirty) refreshIndex();
    return liveIndex.project;
  }
  function refreshIndex() {
    clearTimeout(indexTimer);
    indexDirty = false;
    untrack(() => {
      if (!session?.doc) return;
      const tree = treeForDoc(session.doc);
      /** @type {Record<string, string>} */
      const texts = {};
      for (const [file, text] of Object.entries(tree.texts)) texts[file] = String(text ?? "");
      const bibliography = parsedBibliography ? parsedBibliography.entries.map((entry) => entry.key) : null;
      // The signal is sent after the current task: a query can refresh the
      // index from inside a view update, where dispatching would throw.
      if (liveIndex.refresh({ texts, files: Object.keys(tree.files), bibliography })) {
        queueMicrotask(() => view?.dispatch({ effects: indexChanged.of(null) }));
      }
    });
  }
  function scheduleBibliography() {
    bibliographyGeneration += 1;
    clearTimeout(bibliographyTimer);
    bibliographyTimer = setTimeout(refreshBibliography, 120);
    scheduleFacts();
  }

  // Redraws the citation underlines once the bibliography has changed.
  function citationsUpdated() {
    view?.dispatch({ effects: citationsChanged.of(null) });
  }

  // Unknown citations are underlined only once the bibliography is parsed, or
  // when the file names one, so a file with neither gets no underlines.
  const citationKeys = citationKeysExtension({
    entries: () => {
      if (!parsedBibliography) return null;
      const source = getTextFromDoc(showing)?.toString?.() ?? "";
      const format = formatOf(pathOfDoc(session?.doc, showing));
      if (!parsedBibliography.entries.length && !selectedBibliographyFiles(source, format).length) return null;
      return parsedBibliography.entries;
    },
    format: () => formatOf(pathOfDoc(session?.doc, showing)),
    // Typst's @name is a reference when a label of that name exists. This can
    // run inside a view update; currentIndex() defers its signal, so it is safe.
    labels: () => (formatOf(pathOfDoc(session?.doc, showing)) === "typst"
      ? new Set(labelList(currentIndex(), {}, { formats: new Set(["typst"]) }).map((label) => label.id))
      : new Set()),
  });

  // What the document-index extensions read and do through the editor.
  /** @type {import("../lib/document-index-extensions/context.js").IndexContext} */
  const indexContext = {
    project: currentIndex,
    path: () => pathOfDoc(session.doc, showing),
    open: (path, at) => {
      const id = textIdForPath(session.doc, path);
      if (id) goToIn(id, at);
    },
    applyEdits: (edits) => {
      if (!canWriteOffscreen()) return;
      const doc = session.doc;
      /** @type {Map<string, typeof edits>} */
      const byFile = new Map();
      for (const edit of edits) {
        const id = textIdForPath(doc, edit.path);
        if (!id) return;
        const fileEdits = byFile.get(id);
        if (fileEdits) fileEdits.push(edit);
        else byFile.set(id, [edit]);
      }
      applySourceFileEdits(doc, showing, byFile, (state, changes) => {
        if (!byFile.has(showing)) return null;
        if (!editable) return false;
        return checkedSourceTransaction(state, changes, { userEvent: "input.rename", scrollIntoView: true });
      });
    },
  };
  const indexChecks = indexDiagnostics(indexContext);

  // Maps a Zotero search response into the entries the completion list reads.
  function zoteroEntries(response) {
    return (response?.entries || []).map((found) => ({
      ...found, key: found.citation_key, year: found.year || "", type: found.item_type,
    }));
  }

  /// Searches Zotero for the Insert > Citation dialog. It throws when Zotero cannot answer.
  export async function zoteroSearch(query) {
    return zoteroEntries(await searchZotero(query));
  }

  // Preflight the active transaction and every auxiliary file before writing.
  function applySourceFileEdits(doc, activeFile, edits, prepareActive) {
    const sourceView = view;
    const owner = documentSession;
    const history = editHistory;
    if (!sourceView || !owner || !canWriteOffscreen(doc) || sourceView.state.readOnly) return refusedReplacement;
    const activeText = getTextFromDoc(activeFile);
    const state = sourceView.state;
    if (!activeText || state.doc.toString() !== activeText.toString()) return refusedReplacement;

    const changes = state.changes(edits.get(activeFile) ?? []);
    const transaction = prepareActive(state, changes);
    if (transaction === false) return refusedReplacement;
    const offscreen = [];
    for (const [id, fileEdits] of edits) {
      if (id === activeFile) continue;
      const text = getTextFromDoc(id);
      if (!text) return refusedReplacement;
      const write = prepareOffscreen(id, text, fileEdits);
      if (!write) return refusedReplacement;
      offscreen.push(write);
    }

    let committed = false;
    const accepted = owner.runSourceBatch(() => {
      if (view !== sourceView || sourceView.state !== state || !canWriteOffscreen(doc)) return false;
      if (transaction) {
        const revision = owner.textRevision(activeText.id);
        sourceView.dispatch(transaction);
        const after = activeText.toString();
        committed = after !== state.doc.toString() || owner.textRevision(activeText.id) !== revision;
      }
      for (const write of offscreen) {
        const outcome = write();
        committed ||= outcome.committed === true;
        if (!outcome.accepted) return false;
      }
      return true;
    });
    if (committed) history?.isolateNextLocalEdit();
    if (accepted && tracked) pruneTrackedRecords(doc);
    return { accepted, committed };
  }

  /**
   * Refuse the batch if an editor filter alters the intended source text.
   * @param {import("@codemirror/state").EditorState} state
   * @param {import("@codemirror/state").ChangeSet} changes
   * @param {import("@codemirror/state").TransactionSpec} spec
   */
  function checkedSourceTransaction(state, changes, spec) {
    const transaction = state.update({ ...spec, changes });
    return transaction.newDoc.eq(changes.apply(state.doc)) ? transaction : false;
  }

  function applySourceBibliographyEdits(doc, activeFile, edits, bias) {
    return applySourceFileEdits(doc, activeFile, edits, (state, changes) => {
      if (changes.empty) return null;
      return checkedSourceTransaction(state, changes, { selection: state.selection.map(changes, bias ?? -1) });
    }).accepted;
  }

  function bibliographyImportState(file) {
    if (!editable || !session || !showing || (!useProseMirror && !view)) return "unavailable";
    return file?.isCurrent() ? "ready" : "stale";
  }

  function importTargetsFor(file) {
    try { return listBibliographyImportTargets(session, file.id, file.path, entry); }
    catch { return { files: [], declared: false }; }
  }

  /// The .bib files the Insert > Citation dialog can import into: { files, declared }. No files when no editable file is showing.
  export function bibliographyImportTargets() {
    const file = fileTarget;
    return bibliographyImportState(file) === "ready"
      ? importTargetsFor(file)
      : { files: [], declared: false };
  }

  function writeBibliographyImports(file, kind, records, bibPath) {
    if (!records.length) return [];
    let keys;
    try {
      const { edits, creations, keys: plannedKeys, bias } = planBibliographyImports(session, {
        activeFile: file.id, activePath: file.path, entryPath: entry, kind, records, bibPath, rules,
      });
      const applied = useProseMirror
        ? applyVisualExternalEdits(edits, bias).accepted
        : applySourceBibliographyEdits(file.owner, file.id, edits, bias);
      if (!applied) throw new Error(m.project_session_file_changed());
      for (const [path, body] of creations) session.addText(path, body);
      keys = plannedKeys;
    } catch (error) {
      if (error?.code === "bibliography_not_bibtex") throw new Error(m.editor_bibliography_not_bibtex());
      throw error;
    }
    scheduleBibliography();
    return keys;
  }

  function bibliographyTargetGuard(file, bibPath, context) {
    const target = context && editorController.insertTarget(context.targetId);
    const bibBinding = () => {
      const id = textIdForPath(file.owner, bibPath);
      return { id: id || undefined, containerId: id ? getTextFromDoc(id)?.id : undefined };
    };
    const bibliography = bibPath ? (context ? target?.fileSnapshots.get(bibPath) : bibBinding()) : undefined;
    return () => {
      if (context && (!target || editorController.insertTarget(context.targetId) !== target ||
          context.path !== file.path)) return false;
      if (!bibPath) return true;
      const { id, containerId } = bibBinding();
      return id === bibliography?.id && containerId === bibliography?.containerId &&
        importTargetsFor(file).files.includes(bibPath);
    };
  }

  /// Imports several Zotero items for the Insert > Citation dialog. Errors throw to the caller. It returns the citation key of each item, in order.
  export async function importZoteroItems(items, bibPath, context = null) {
    const file = fileTarget;
    if (bibliographyImportState(file) !== "ready") throw new Error(m.editor_zotero_needs_file());
    const isCurrent = bibliographyTargetGuard(file, bibPath, context);
    if (!isCurrent()) throw new Error(m.editor_zotero_changed());
    const fetchedItems = await Promise.all(items.map((item) => zoteroItem(item.zotero_item)));
    if (bibliographyImportState(file) !== "ready" || !isCurrent()) throw new Error(m.editor_zotero_changed());
    return writeBibliographyImports(file, "zotero", fetchedItems.map((fetched, index) => ({
      ...fetched, zotero_item: items[index].zotero_item,
    })), bibPath);
  }

  /// Looks a DOI up on doi.org for the Insert > Citation dialog. It throws an Error with a message for the person.
  export async function lookupDoi(text) {
    const doi = normaliseDoi(text);
    if (!doi) throw new Error(m.editor_doi_invalid());
    let csl;
    try { csl = await fetchDoi(doi); }
    catch (error) { throw new Error(error?.code === "not_found" ? m.editor_doi_not_found() : m.editor_doi_unreachable()); }
    const { key, bibtex } = cslToBibtex(csl, doi);
    const authors = (Array.isArray(csl?.author) ? csl.author : []).map((author) => cslText(author?.family || author?.literal)).filter(Boolean);
    const year = cslYear(csl);
    return { doi, key, bibtex, title: cslText(csl?.title), authors, year: year ? Number(year) : "", type: cslText(csl?.type) };
  }

  /// Adds looked-up DOI entries ({ doi, key, bibtex }) to the project's .bib for the Insert > Citation dialog. It returns the citation key of each entry, in order.
  export async function importDoiEntries(entries, bibPath, context = null) {
    const file = fileTarget;
    const state = bibliographyImportState(file);
    if (state === "unavailable") throw new Error(m.editor_doi_needs_file());
    if (state === "stale") throw new Error(m.project_session_file_changed());
    if (!bibliographyTargetGuard(file, bibPath, context)()) throw new Error(m.common_insertion_target_changed());
    return writeBibliographyImports(file, "doi", entries, bibPath);
  }

  let host = $state(null);
  /** @type {any} */
  let fileTarget = $state.raw(null);
  let pmPane = $state.raw(null);
  let remoteVisualPeers = $state.raw([]);
  function visualSelectionChanged(selection, paneToken) {
    const binding = fileTarget;
    if (!binding?.ownsPane(pmPane) || pmPane.mountToken() !== paneToken || !session?.ephemeral) return;
    const text = getTextFromDoc(binding.id);
    if (!text) return;
    if (selection) {
      if (!useProseMirror || !editorController.isCurrentVisualSelection(binding, selection, text.length)) return;
      binding.lastCaret = selection.head;
    }
    publishVisualSelection(binding.owner, text, session.ephemeral, selection, localCursorUser(session.localPresence?.()));
  }
  /** @type {Map<string, any> | null} */
  let recovery = null;
  let pmRecoveryRevision = $state(0);
  const pmRecovery = $derived.by(() => {
    void pmRecoveryRevision;
    return fileTarget?.readRecovery();
  });
  let sourceSelection = null;
  // Carry the field effects to Source alongside the Visual selection handoff.
  /** @type {{target: any, source: string, revision: number, effects: Transaction["effects"]} | null} */
  let visualSnippet = null;
  function visualEditTarget(doc, canRead) {
    return documentSession?.forTarget((fileId) => {
      if (!canRead(fileId)) return null;
      const path = pathOfDoc(doc, fileId);
      return path ? { path } : null;
    });
  }
  function visualEditOptions() {
    return { tracked, me, schedulePrune: scheduleIdlePrune };
  }
  function makeFileTarget(owner, id, textId, path, restoreVisualFocus) {
    const ownerSession = session;
    const drafts = recovery;
    const isCurrent = () => ownerSession === session && owner === session?.doc &&
      id === showing && target === fileTarget && getTextFromDoc(id)?.id === textId &&
      pathOfDoc(owner, id) === path;
    const edits = documentSession?.forTarget(fileId => fileId === id && path && isCurrent() ? { path } : null);
    const getEditSnapshot = () => edits?.readSnapshot(id) ?? null;
    const getVisualHistory = () => isCurrent() ? editHistory : null;
    const matchesPane = pane => pane?.mountedBindingHandle() === target;
    const ownsPane = pane => matchesPane(pane) && isCurrent();
    const target = { owner, id, path, generation: Symbol(), isCurrent, ownsPane, matchesPane, restoreVisualFocus,
      editFile: { doc: owner, fileId: id, path, containerId: textId },
      getEditSnapshot,
      getVisualHistory,
      readSourceSelection(source) {
        if (!isCurrent()) return undefined;
        if (sourceSelection?.target === target) {
          const handoff = sourceSelection;
          sourceSelection = null;
          if (handoff.source === source) return handoff.selection;
        }
        const state = states.get(owner)?.get(textId);
        if (!state) return undefined;
        if (state.doc.toString() === source) {
          const { anchor, head } = state.selection.main;
          return { anchor, head };
        }
        // Separate edits can surround the saved selection while Source is away.
        const saved = sourceSelectionCursors.get(state);
        if (!saved || saved.owner !== owner || saved.textId !== textId ||
            getTextFromDoc(id)?.toString() !== source) return undefined;
        try {
          const from = owner.getCursorPos(saved.start)?.offset;
          if (from === undefined || from < 0 || from > source.length) return undefined;
          if (!saved.end) return { anchor: from, head: from };
          const end = owner.getCursorPos(saved.end);
          if (!end) return undefined;
          const at = end.offset;
          const point = source.codePointAt(at);
          if (at < 0 || at > source.length || (!end.update && point === undefined)) return undefined;
          // A deleted endpoint resolves to a gap. Advance only past a live character.
          const to = Math.max(from, end.update ? at : at + (point !== undefined && point > 0xffff ? 2 : 1));
          return saved.backward ? { anchor: to, head: from } : { anchor: from, head: to };
        } catch {
          return undefined;
        }
      },
      restoreSourceSelection(source, selection) {
        if (!isCurrent() || useProseMirror || getTextFromDoc(id)?.toString() !== source) return;
        if (view?.state.doc.toString() === source) {
          view.dispatch({ selection: EditorSelection.range(selection.anchor, selection.head) });
        } else {
          sourceSelection = { target, source, selection };
        }
      },
      submitVisualEdit(plan) {
        if (!edits || !isCurrent() || !useProseMirror || !editable) return null;
        const history = editHistory;
        if (!history) return null;
        const result = withVisualUndoSelection(history, [plan], () => edits.transact(plan, {
          ...visualEditOptions(),
          visualUndo: { isolate: Boolean(plan.isolateUndo) },
        }));
        return result.accepted ? result.snapshots[0] : null;
      },
      readRecovery: () => drafts?.get(id),
      // Teardown may report a draft after the next document became active.
      onRecovery(fileId, draft) {
        const invalidated = editTextOf(owner, id)?.id !== textId || ownerSession.pathOf(id) !== path;
        if (invalidated && !draft) return;
        if (invalidated) draft = { ...draft, stale: true, reason: "source-changed" };
        if (draft) drafts?.set(fileId, draft);
        else drafts?.delete(fileId);
        pmRecoveryRevision++;
      },
    };
    return target;
  }
  const pmReview = $derived({
    comments: pmReviewComments,
    authors: pmReviewAuthors,
    changes: { ...pmReviewChanges, me, selected: selectedChange },
    tracked: tracked || suggestOnly,
    selectedChange,
    annotating,
    onComment: (id) => oncomment?.(id),
    onChangeSelect: (id) => onchangeselect?.(id),
    onAnnotate: (which) => onannotate?.(which, selection()),
  });
  let compilerVisualUnavailableFor = $state.raw(null);
  const compilerVisualUnavailable = $derived(Boolean(fileTarget && compilerVisualUnavailableFor === fileTarget));
  const useProseMirror = $derived(visual && editable && fileTarget && !compilerVisualUnavailable
    && supportsFormat(documentFormat(fileTarget.path)));

  $effect(() => {
    const activeSession = session;
    const target = useProseMirror ? fileTarget : null;
    if (!target || target.owner !== activeSession?.doc || !activeSession.ephemeral) {
      remoteVisualPeers = [];
      return;
    }
    const refresh = () => {
      const next = visualPeers(activeSession, target.id);
      const last = untrack(() => remoteVisualPeers);
      if (next.length === last.length && next.every((peer, i) =>
        peer.peer === last[i].peer && peer.anchor === last[i].anchor && peer.head === last[i].head &&
        peer.name === last[i].name && peer.colorClassName === last[i].colorClassName)) return;
      remoteVisualPeers = next;
    };
    const stopPresence = activeSession.ephemeral.subscribe((event) => {
      if (event.by !== "local") refresh();
    });
    // Re-resolve carets after edits, including imports that arrive after a
    // caret, and clear or restore them when checking out another version.
    const stopDocument = target.owner.subscribe(refresh);
    refresh();
    return () => {
      stopPresence();
      stopDocument();
    };
  });

  let view = $state.raw(null);
  // One editor state per file, made the first time that file is opened and
  // kept afterwards. Switching files swaps the state rather than rebuilding
  // it, so a visit to another chapter costs nothing and keeps the undo
  // history and the selection where they were -- which is the whole
  // difference between a directory of files and one text somebody keeps
  // scrolling through.
  // A CodeMirror state owns a Loro binding and undo field. Cache it under
  // the owning LoroDoc and the LoroText container ID because a file can
  // keep its ID when its text is replaced.
  // The scroll position is not part of an EditorState, so setState drops it.
  // It is kept in its own small cache, `tops`, as the place from scrollPlace()
  // (the position on the top screen row and the pixels scrolled into it), and
  // put back after each swap.
  let states = new WeakMap();
  const sourceSelectionCursors = new WeakMap();
  let tops = new WeakMap();
  let activeDocument = null;
  const stateMap = (document_) => {
    let map = states.get(document_);
    if (!map) { map = new Map(); states.set(document_, map); }
    return map;
  };
  const topMap = (document_) => {
    let map = tops.get(document_);
    if (!map) { map = new Map(); tops.set(document_, map); }
    return map;
  };
  // Which file the view is currently showing, so a swap can put the state it
  // is leaving back in the map before taking the next one.
  let showing = "";

  // What the compiler last said. `all` is every diagnostic, across every file
  // in the document, because walking them is a walk through the document and
  // not through one file of it; `shown` is the subset belonging to the file on
  // screen, in this editor's own coordinates, which is all that can be painted
  // here.
  let all = [];
  let shown = [];
  // The last problem count spoken, so a compile that changes nothing is silent.
  let announced = "";

  /// Which file a diagnostic is about. The engines agree on this: `file` is
  /// empty for the file the preview renders and a path otherwise, and `line: 0`
  /// means the diagnostic has no place at all -- which is a different thing from
  /// being about that file, and is why the line is checked first.
  function fileOf(diagnostic) {
    const doc = session.doc;
    if (!diagnostic.file) return doc && entry ? textIdForPath(doc, entry) : "";
    return textIdForPath(doc, diagnostic.file);
  }

  /// Whether the view's lint state already holds exactly these diagnostics.
  /// The state maps what it holds through every edit, so this compares against
  /// what is on screen now, whatever happened since the last call: typing, a
  /// file switch, or a reconfigure that emptied it.
  function lintHolds(state, list) {
    let index = 0;
    let same = true;
    forEachDiagnostic(state, (diagnostic, from, to) => {
      const item = list[index++];
      if (!item || item.from !== from || item.to !== to || item.severity !== diagnostic.severity || item.message !== diagnostic.message) same = false;
    });
    return same && index === list.length;
  }

  function activeTextDocument() {
    if (!useProseMirror) return view?.state.doc;
    const source = session && showing ? getTextFromDoc(showing)?.toString() : null;
    return source == null ? null : Text.of(source.split("\n"));
  }

  /// Paints what a compile had to say: an underline on the span it names, a
  /// mark in the gutter of that line, and the message and hints on hover.
  /// Called with an empty list to clear, which a successful render does.
  ///
  /// Lines and columns are one-based and count UTF-16 units, which is what
  /// CodeMirror counts in; a diagnostic with no span (line 0) has no place to
  /// be painted and is left to the badge and the panel.
  export function setDiagnostics(list) {
    all = list || [];
    const doc = activeTextDocument();
    if (!doc) {
      shown = [];
      return;
    }
    const place = (line, column) => {
      const at = doc.line(Math.min(Math.max(line, 1), doc.lines));
      return Math.min(at.from + Math.max(column - 1, 0), at.to);
    };
    // A compile has many diagnostics but few files, and resolving a file walks
    // the whole project, so each file is resolved once per call.
    const idOfFile = new Map();
    const fileIdOf = (diagnostic) => {
      if (!idOfFile.has(diagnostic.file)) idOfFile.set(diagnostic.file, fileOf(diagnostic));
      return idOfFile.get(diagnostic.file);
    };
    shown = all
      // Only this file's. An underline drawn at line 40 of the chapter on
      // screen, for an error at line 40 of a different chapter, would be a
      // confident lie.
      .filter((diagnostic) => fileIdOf(diagnostic) === showing)
      .filter((diagnostic) => diagnostic.severity !== "info")
      .filter((diagnostic) => diagnostic.line > 0 && diagnostic.line <= doc.lines)
      .map((diagnostic) => {
        const from = place(diagnostic.line, diagnostic.column);
        // An end column of 0 means "to the end of the line": a compiler that
        // names a line but no column (TeX, when its context was cut) gets the
        // whole line underlined, not its first character.
        const to = diagnostic.end_line
          ? Math.max(diagnostic.end_column > 0
            ? place(diagnostic.end_line, diagnostic.end_column)
            : doc.line(Math.min(Math.max(diagnostic.end_line, 1), doc.lines)).to, from + 1)
          : from + 1;
        const hints = (diagnostic.hints || []).join("\n");
        return {
          from,
          to: Math.min(to, doc.length),
          severity: diagnostic.severity === "warning" ? "warning" : "error",
          message: hints ? `${diagnostic.message}\n${hints}` : diagnostic.message,
        };
      })
      .sort((a, b) => a.from - b.from);
    // With the check off nothing is drawn in either surface, while the reader's
    // list of messages is unchanged. PM can be mounted while CodeMirror is
    // intentionally unmounted, so send its decorations before the CM guard.
    const drawn = untrack(() => check) ? shown : [];
    if (useProseMirror) pmPane?.setDiagnostics(doc.toString(), drawn);
    // A live preview compiles on every keystroke and mostly says the same
    // again, so a list the view already shows is not sent to CodeMirror:
    // rebuilding the lint state redraws the gutter.
    if (!view) return;
    if (!lintHolds(view.state, drawn)) view.dispatch(setLintDiagnostics(view.state, drawn));
    // The gutter marks are the only sign of a compile's result, and a screen
    // reader gets none of them, so the counts are spoken when they change.
    const errors = shown.filter((diagnostic) => diagnostic.severity === "error").length;
    const warnings = shown.filter((diagnostic) => diagnostic.severity === "warning").length;
    const summary = !errors && !warnings ? (announced ? m.editor_problems_none() : "") : errors && warnings ? m.editor_problems_both({ errors, warnings }) : errors ? m.editor_problems_errors({ count: errors }) : m.editor_problems_warnings({ count: warnings });
    if (summary !== announced && untrack(() => check)) {
      announced = summary;
      if (summary) view.dispatch({ effects: EditorView.announce.of(summary) });
    }
  }

  /// Moves the caret to the diagnostic after the one the caret is at, round
  /// the list, and scrolls it into the middle of the view. What clicking the
  /// badge does.
  ///
  /// The walk is over the whole document, not the open file: an error in a
  /// chapter is an error in the document, and a badge that walked only the
  /// file on screen would say "1 error" and then refuse to go to it. Reaching
  /// one in another file opens that file first.
  export function nextDiagnostic() {
    if (!useProseMirror && !view) return false;
    // In this file, after the caret: the ordinary case, and no swap.
    const at = caret();
    const here = shown.find((diagnostic) => diagnostic.from > at);
    if (here) {
      goTo(here.from);
      return true;
    }
    // Otherwise the next one anywhere, in the order the files are listed,
    // wrapping round to the first.
    const placed = all.filter((diagnostic) => diagnostic.line > 0 && fileOf(diagnostic));
    if (placed.length === 0) return false;
    const order = (diagnostic) => [fileOf(diagnostic), diagnostic.line, diagnostic.column];
    placed.sort((a, b) => String(order(a)).localeCompare(String(order(b))));
    const elsewhere = placed.find((diagnostic) => fileOf(diagnostic) !== showing) || placed[0];
    openAt(fileOf(elsewhere), elsewhere.line, elsewhere.column);
    return true;
  }

  /// Opens a file and puts the caret at an offset in it, in one go. The swap
  /// has to happen before the caret moves -- an offset means nothing until the
  /// view is showing the text it is an offset into -- which is why this is one
  /// function and not the caller doing both.
  export function goToIn(id, at, options = {}) {
    if (!session || !id) return;
    show(id, { focus: options.focus ?? true });
    goTo(at, options);
  }

  /// Opens a file and puts the caret on a line in it. What choosing a
  /// diagnostic in the panel does, and what the badge does when the next one
  /// is in another chapter.
  export function openAt(id, line, column = 1, options = {}) {
    if (!session || !id) return;
    show(id, { focus: options.focus ?? true });
    // The state has just been swapped, so the coordinates are this file's.
    const doc = activeTextDocument();
    if (!doc) return;
    const at = doc.line(Math.min(Math.max(line, 1), doc.lines));
    goTo(Math.min(at.from + Math.max(column - 1, 0), at.to), options);
  }

  // show() swaps the host document before Svelte mounts its keyed pane.
  function selectVisualSource(id, from, to, focus, flash) {
    const owner = session;
    const move = () => {
      const target = fileTarget;
      if (session !== owner || target?.id !== id || !target.ownsPane(pmPane)) return false;
      pmPane.selectSource(from, to, focus, flash);
      return true;
    };
    if (!move()) void tick().then(move);
  }

  /// Opens a file and selects a range in it, scrolled to the middle of the
  /// view. What choosing a result in the Search panel does. The editor takes
  /// focus unless `focus` is false, so Enter in the search box can keep stepping.
  export function selectIn(id, from, to, { focus = true } = {}) {
    if (!session || !id) return;
    show(id);
    if (useProseMirror) {
      selectVisualSource(id, from, to, focus, false);
      return;
    }
    if (!view) return;
    const length = view.state.doc.length;
    const clamp = (at) => Math.min(Math.max(Number(at) || 0, 0), length);
    const anchor = clamp(from);
    const head = clamp(to);
    view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    if (focus) view.focus();
  }

  const refusedReplacement = Object.freeze({ accepted: false, committed: false });

  /// Replaces ranges in one file for the Search panel. `edits` are
  /// { from, to, insert } in that file's current text and do not overlap.
  export function replaceOutcome(id, edits) {
    if (!editable || !session || !id || !edits?.length) return refusedReplacement;
    if (id === showing && !fileTarget?.isCurrent()) return refusedReplacement;
    if (useProseMirror) return applyVisualExternalEdits(new Map([[id, edits]]), null, { allowLoadingPane: true });
    const owner = documentSession;
    const history = editHistory;
    if (!view || !owner) return refusedReplacement;
    // Supply edits in ascending order to avoid repeated change composition.
    const sorted = [...edits].sort((a, b) => a.from - b.from);
    const text = getTextFromDoc(id);
    if (!text) return refusedReplacement;
    if (id === showing) {
      const sourceView = view;
      const binding = fileTarget;
      const state = sourceView.state;
      const before = text.toString();
      if (state.readOnly || state.doc.toString() !== before) return refusedReplacement;
      const changes = state.changes(sorted);
      const expected = changes.apply(state.doc).toString();
      const revision = owner.textRevision(text.id);
      owner.runSourceBatch(() => sourceView.dispatch({ changes }));
      const after = text.toString();
      const committed = after !== before || owner.textRevision(text.id) !== revision;
      if (committed) history?.isolateNextLocalEdit();
      return { accepted: binding.isCurrent() && expected === after, committed };
    }
    const write = prepareOffscreen(id, text, sorted);
    if (!write) return refusedReplacement;
    const { accepted, committed = false } = owner.runSourceBatch(write);
    if (committed) history?.isolateNextLocalEdit();
    if (accepted && tracked) pruneTrackedRecords(session.doc);
    return { accepted, committed };
  }

  /// The text as it stands, which is what a save publishes.
  export function text(expectedFile) {
    if (expectedFile && showing !== expectedFile) return null;
    if (useProseMirror) return session?.textOf(showing)?.toString() ?? "";
    return view ? view.state.doc.toString() : "";
  }

  /// Where the caret is, as an offset into that text.
  export function caret() {
    return activeSelection()?.head ?? 0;
  }

  export function activeSelection() {
    if (useProseMirror) {
      const binding = fileTarget;
      if (!binding?.matchesPane(pmPane)) return null;
      const selection = pmPane.getSourceSelection();
      // Reject old projections before reading the full text. A matching
      // revision still needs a source comparison for uncommitted edits.
      if (!selection || selection.revision !== documentSession?.textRevision(binding.editFile.containerId)) return null;
      const text = getTextFromDoc(binding.id);
      return text ? editorController.visualSelection({
        selection, source: text.toString(), displayedSource: pmPane.getSource(),
      }) : null;
    }
    if (!view) return null;
    const { selection, doc } = view.state;
    return editorController.sourceSelection(selection.ranges, selection.mainIndex, doc.length);
  }

  export function selection() {
    const snapshot = activeSelection();
    if (!snapshot || snapshot.from === snapshot.to) return null;
    const { file, from, to } = snapshot;
    return { file, from, to };
  }

  let flashTimer = 0;
  /// Shows a collaborator's place: opens its file when it is not the one shown,
  /// scrolls the range into view and flashes it in their colour. The caret,
  /// the selection and the focus stay where they are; only the view moves.
  /// `colour` is their presence colour, a "#rrggbb" hex, or anything else for
  /// the theme's fallback.
  export function revealPeer(id, from, to = from, colour = "") {
    if (!session || !id) return;
    // Looking at a collaborator is not typing: the keyboard stays put.
    show(id, { focus: false });
    if (useProseMirror || !view) return;
    const length = view.state.doc.length;
    const clamp = (at) => Math.min(Math.max(Number(at) || 0, 0), length);
    const start = clamp(Math.min(from, to));
    const end = clamp(Math.max(from, to));
    const className = typeof colour === "string" && colour.startsWith("#")
      ? `user-color-${colour.slice(1).toLowerCase()}`
      : "";
    view.dispatch({
      effects: [
        EditorView.scrollIntoView(start, { y: "center" }),
        flashPresence.of({ from: start, to: end, className }),
      ],
    });
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashTimer = 0;
      view?.dispatch({ effects: flashPresence.of(null) });
    }, FLASH_MS);
  }

  let landingTimer = 0;
  /// Puts the caret at an offset and scrolls it into the middle of the view:
  /// what a click in the document does when the two are kept in step. With
  /// `focus: false` the caret and the view move but the keyboard stays where
  /// it is, which is what a click in the preview needs. With `flash: true` the
  /// line the caret lands on is tinted for about a second, so the person can
  /// see where a jump went.
  export function goTo(at, { focus = true, flash = false } = {}) {
    if (useProseMirror) {
      selectVisualSource(showing, at, at, focus, flash);
      return;
    }
    if (!view) return;
    // A place remembered earlier may lie past the end of a file that has
    // shrunk since, and CodeMirror throws on a selection outside the text.
    const place = Math.min(Math.max(Number(at) || 0, 0), view.state.doc.length);
    view.dispatch({
      selection: { anchor: place },
      effects: [
        EditorView.scrollIntoView(place, { y: "center" }),
        ...(flash ? [flashLanding.of(place)] : []),
      ],
    });
    if (flash) {
      clearTimeout(landingTimer);
      landingTimer = setTimeout(() => {
        landingTimer = 0;
        view?.dispatch({ effects: flashLanding.of(null) });
      }, LANDING_FLASH_MS);
    }
    if (focus) view.focus();
  }

  export function focus() {
    if (useProseMirror) {
      const target = fileTarget;
      const focusPane = () => {
        if (!useProseMirror || !target?.ownsPane(pmPane)) return false;
        pmPane.focus();
        return true;
      };
      // The controller and pane can finish switching surfaces on the next tick.
      if (!focusPane()) void tick().then(focusPane);
      return;
    }
    if (editorController.isActiveSurface("source")) view?.focus();
  }

  /// Scrolls the caret into sight when the keyboard has covered the lower part
  /// of the screen. Only while the editor has the focus: otherwise nothing is
  /// being typed and the reader's place is not moved.
  export function revealCaret() {
    if (!view || !view.hasFocus) return;
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "nearest", yMargin: 24 }) });
  }

  // Where the scroller is: the position on the screen row at the top of the
  // view, and how many pixels of that row lie above the view. A row and not
  // a line, because a wrapped line can be several screens tall and its start
  // would be a long way from where the reader was.
  // A hidden editor (the phone showing the document) has no geometry to read,
  // so it answers with the last place measured while it was on screen.
  let lastSeen = null;
  function scrollPlace() {
    if (!view.scrollDOM.getClientRects().length) {
      return lastSeen?.file === showing ? { top: lastSeen.top, offset: lastSeen.offset } : { top: 0, offset: 0 };
    }
    return measuredPlace();
  }
  function noteSeen() {
    if (view?.scrollDOM.getClientRects().length) lastSeen = { file: showing, ...measuredPlace() };
  }
  function measuredPlace() {
    const edge = view.scrollDOM.getBoundingClientRect().top;
    const left = view.contentDOM.getBoundingClientRect().left + 1;
    const top = view.posAtCoords({ x: left, y: edge + 1 }, false);
    const row = view.coordsAtPos(top, 1);
    return { top, offset: row ? Math.max(0, Math.round(edge - row.top)) : 0 };
  }

  // Scrolls the row holding `place.top` back to `place.offset` pixels above
  // the top of the view. scrollIntoView keeps the editor's top scroll margin
  // clear of its target, so that margin is added back here, the way
  // CodeMirror combines the sources of it. One scroll request and nothing
  // deferred, so a jump or a collaborator shown right after replaces it.
  function scrollBack(place) {
    const at = Math.min(Math.max(0, place.top || 0), view.state.doc.length);
    lastSeen = { file: showing, top: at, offset: place.offset || 0 };
    let margin = 0;
    for (const source of view.state.facet(EditorView.scrollMargins)) margin = Math.max(margin, source(view)?.top ?? 0);
    view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "start", yMargin: -((place.offset || 0) + margin) }) });
  }

  // The caret and the scroll place of the view, for the reader to keep while
  // the page is hidden.
  export function place() {
    if (useProseMirror && session && showing) {
      if (activeDocument !== session.doc) return null;
      const text = getTextFromDoc(showing);
      if (!text) return null;
      const last = fileTarget?.owner === activeDocument && fileTarget.id === showing &&
        fileTarget.editFile.containerId === text.id ? fileTarget.lastCaret : undefined;
      const head = activeSelection()?.head ??
        last ??
        states.get(activeDocument)?.get(text.id)?.selection.main.head;
      if (head == null) return null;
      const scroll = topMap(session.doc).get(showing) ?? { top: 0, offset: 0 };
      return { caret: Math.max(0, Math.min(head, text.length)), ...scroll };
    }
    if (!view) return null;
    return { caret: view.state.selection.main.head, ...scrollPlace() };
  }

  // Puts back a place kept by place(), in the file already shown. It does not
  // focus the editor: focusing a field on a phone raises the keyboard, and the
  // person has not asked to type.
  export function restorePlace(id, { caret = 0, top = 0, offset = 0 } = {}) {
    if (!session || !id) return;
    show(id, { focus: false });
    if (useProseMirror) {
      topMap(session.doc).set(id, { top, offset });
      selectVisualSource(id, caret, caret, false, false);
      return;
    }
    if (!view) return;
    const end = view.state.doc.length;
    const clamp = (at) => Math.min(Math.max(0, at), end);
    view.dispatch({ selection: { anchor: clamp(caret) } });
    scrollBack({ top, offset });
  }

  // Whether the browser lets the editor read the clipboard. Paste is greyed
  // while it does not: the probe runs when the editor starts, and a read that
  // is refused turns it off.
  let pasteReadable = $state(true);
  // Set by Mod+Shift+V just before the browser's paste event, so that paste
  // inserts the text/plain it carries and not the converted HTML. Cleared by
  // that paste, or by the timer if no paste comes.
  let plainNext = false;
  let plainTimer = null;
  function probeClipboard() {
    return clipboardReadable(navigator).then((readable) => { pasteReadable = readable; });
  }
  probeClipboard();

  const visualFormats = {
    bold: "bold", italic: "italic", "numbered-list": "ordered", "bulleted-list": "bullet",
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map(level => [`heading-${level}`, `h${level}`])),
  };

  function visualEditPane() {
    if (!useProseMirror || !pmPane?.canRunCommands()) return null;
    const text = getTextFromDoc(showing);
    return text && visualInsertReady(text) ? pmPane : null;
  }

  export function editAvailability() {
    const pane = useProseMirror ? visualEditPane() : null;
    if (useProseMirror ? !pane : !view || !fileTarget?.isCurrent()) return {};
    if (!editorController.isActiveSurface(pane ? "visual" : "source")) return {};
    const mapped = pane ? activeSelection() : view?.state.selection.main;
    const availability = editorController.editAvailability({
      history: editHistory, editable: Boolean(pane) || editable, selection: mapped, pasteReadable, annotating,
    });
    if (pane) {
      const maxHeading = pane.maxMenuHeading();
      return {
        ...availability,
        replace: Boolean(mapped),
        // Link insertion is owned by Reader's InsertMenu so Visual and Source
        // use the same format-aware dialog and guarded insertion target.
        link: Boolean(formatHere() !== "html" && mapped && mapped.from < mapped.to),
        ...Object.fromEntries(Object.keys(visualFormats).map(id => [id, Boolean(mapped) &&
          (!id.startsWith("heading-") || Number(id.slice(8)) <= maxHeading)])),
      };
    }
    const format = formatHere();
    return {
      ...availability,
      replace: editable,
      "go-to-definition": true, "find-references": true, "rename-symbol": editable,
      bold: editable, italic: editable,
      link: editable && canLink(format),
      "numbered-list": editable && canList(format), "bulleted-list": editable && canList(format),
      paragraph: editable && canHeading(format, 1),
      "heading-1": editable && canHeading(format, 1), "heading-2": editable && canHeading(format, 2),
      "heading-3": editable && canHeading(format, 3), "heading-4": editable && canHeading(format, 4),
      "heading-5": editable && canHeading(format, 5), "heading-6": editable && canHeading(format, 6),
      // The Org structure commands, in an Org file only.
      ...Object.fromEntries(Object.keys(ORG_COMMANDS).map((id) => [id, editable && format === "org"])),
      "tab-focus": Boolean(view),
    };
  }

  // A failed compiler-backed Visual mount is a transient document error, not
  // a permanent format capability decision. The View menu uses this hook to
  // clear the per-file guard and let ProseMirror retry on its next mount.
  export function retryCompilerVisual() {
    compilerVisualUnavailableFor = null;
  }

  // The format of the open file for the markup commands, or "" with no session.
  function formatHere() {
    return session ? emphasisFormat() : "";
  }

  // Markup written into the file, in the file's own syntax: each builder is in
  // lib/editing-shortcuts.js and is run from the keymap and the Edit menu alike.
  const structure = {
    link: () => linkEdit(view.state, formatHere()),
    "numbered-list": () => listEdit(view.state, formatHere(), "numbered"),
    "bulleted-list": () => listEdit(view.state, formatHere(), "bulleted"),
    paragraph: () => paragraphEdit(view.state, formatHere()),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((level) => [`heading-${level}`, () => headingEdit(view.state, formatHere(), level)])),
  };
  function runStructure(id) {
    if (!view || view.state.readOnly) return false;
    const spec = structure[id]?.();
    if (!spec) return false;
    view.dispatch(spec);
    return true;
  }

  // Clipboard content as the text to insert: source for the file's format
  // (lib/paste-html.js), or plain text where the caret is in math or code, or
  // where the person asked for plain text.
  function convertPaste(state, { html, text, plain }) {
    const format = formatHere();
    const { from } = state.selection.main;
    const asPlain = plain || pastesPlainAt(state.doc.toString(), from, format);
    return pasteText({ html, text, format, plain: asPlain });
  }
  // Dispatched like the plain paste was, so tracked changes and Loro cursors
  // see it as one edit.
  function dispatchPaste(target, insert) {
    target.dispatch({ ...target.state.replaceSelection(insert), annotations: Transaction.userEvent.of("input.paste"), scrollIntoView: true });
  }
  function insertPaste(target, clip) {
    dispatchPaste(target, convertPaste(target.state, clip));
  }

  // The Edit menu's paste reads the clipboard itself, so it can reach the HTML
  // the browser holds. Where read() is missing or refused, readText() gives the
  // plain text as before, and a refusal of that is left to the caller.
  async function readClipboard(type = null, visual = false) {
    let items;
    try {
      items = await navigator.clipboard.read();
    } catch {
      return { html: "", text: await navigator.clipboard.readText() };
    }
    const rtfType = entry => entry.types.find(kind => ["text/rtf", "application/rtf"].includes(kind));
    const item = (type && items.find(entry => entry.types.includes(type))) ??
      items.find(entry => entry.types.includes("text/html")) ??
      (visual && items.find(entry => rtfType(entry))) ??
      (visual && items.find(entry => entry.types.includes("text/plain")));
    if (!item) return { html: "", text: await navigator.clipboard.readText() };
    const html = item.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
    const text = item.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
    const token = type && item.types.includes(type) ? await (await item.getType(type)).text() : "";
    const rtfKind = visual && !html && rtfType(item);
    let rtf = "";
    if (rtfKind) {
      try { rtf = await (await item.getType(rtfKind)).text(); }
      catch { if (!text) return { html: "", text: await navigator.clipboard.readText() }; }
    }
    return { html, text, token, rtf };
  }

  async function writeVisualClipboard(type, { text, html, token }) {
    if ((html || token) && typeof ClipboardItem === "function" && navigator.clipboard.write) {
      const data = { "text/plain": new Blob([text], { type: "text/plain" }) };
      if (html) data["text/html"] = new Blob([html], { type: "text/html" });
      try {
        await navigator.clipboard.write([new ClipboardItem(token ? {
          ...data, [type]: new Blob([token], { type: type.slice(4) }),
        } : data)]);
        return;
      } catch {
        if (token && html) {
          try {
            await navigator.clipboard.write([new ClipboardItem(data)]);
            return;
          } catch { /* Fall back to plain clipboard data. */ }
        }
      }
    }
    await navigator.clipboard.writeText(text);
  }

  async function editVisualCommand(command) {
    const pane = visualEditPane();
    if (!pane) return;
    if (command === "find" || command === "replace") return pane.openSearch(command === "replace");
    pane.focus();
    if (command === "comment") return onannotate?.("comment", selection());
    if (command === "undo" || command === "redo" || command === "select-all" || Object.hasOwn(visualFormats, command)) {
      return pane.runCommand(visualFormats[command] ?? command);
    }
    const target = pane.captureClipboardTarget();
    if (!target) return;
    const mount = pane.mountToken(), textId = fileTarget?.editFile.containerId;
    const revision = documentSession?.textRevision(textId);
    const current = () => visualEditPane() === pane && editorController.isActiveSurface("visual", mount) && revision === documentSession?.textRevision(textId) && target.isCurrent();
    if (command === "copy" || command === "cut") {
      const content = target.content();
      if (!content) return;
      const cut = command === "cut" ? target.prepareCut() : null;
      if (command === "cut" && !cut) return;
      await writeVisualClipboard(target.type, content);
      content.remember();
      if (cut) {
        if (!current()) throw new Error(m.editor_cut_changed());
        cut();
      }
    } else if (command === "paste" || command === "paste-plain") {
      let clip;
      try {
        clip = command === "paste" ? await readClipboard(target.type, true) : { html: "", text: await navigator.clipboard.readText(), plain: true };
      } catch (error) {
        pasteReadable = false;
        throw error;
      }
      if (!current()) throw new Error(m.editor_paste_changed());
      target.paste(clip);
    }
  }

  export async function editCommand(command) {
    if (!editAvailability()[command]) return;
    if (useProseMirror) return editVisualCommand(command);
    const target = view;
    const state = target.state;
    const binding = fileTarget;
    const mount = sourceMountToken;
    const current = () => fileTarget === binding && view === target && target.state === state &&
      editorController.isActiveSurface("source", mount) && editable;
    target.focus();
    if (command === "undo") undoCommand(target);
    else if (command === "redo") redoCommand(target);
    else if (command === "select-all") selectAll(target);
    else if (command === "bold") boldCommand(target);
    else if (command === "italic") italicCommand(target);
    else if (command === "comment") onannotate?.("comment", selection());
    else if (Object.hasOwn(structure, command)) runStructure(command);
    else if (Object.hasOwn(ORG_COMMANDS, command)) ORG_COMMANDS[command](target);
    else if (command === "tab-focus") toggleTabFocusMode(target);
    else if (command === "go-to-definition") goToDefinition(target, indexContext);
    else if (command === "find-references") findReferencesCommand(indexContext)(target);
    else if (command === "rename-symbol") renameCommand(indexContext)(target);
    else if (command === "find" || command === "replace") {
      openSearchPanel(target);
      if (command === "replace") target.dom.querySelector('[name="replace"]')?.focus();
    } else if (command === "copy" || command === "cut") {
      const { from, to } = state.selection.main;
      await navigator.clipboard.writeText(state.sliceDoc(from, to));
      if (command === "cut") {
        if (!current()) throw new Error(m.editor_cut_changed());
        target.dispatch({ changes: { from, to }, selection: { anchor: from }, annotations: Transaction.userEvent.of("delete.cut") });
      }
    } else if (command === "paste" || command === "paste-plain") {
      let clip;
      try {
        // Paste as plain text reads only text/plain, so no HTML is converted.
        clip = command === "paste" ? await readClipboard() : { html: "", text: await navigator.clipboard.readText() };
      } catch (error) {
        // A refused read: Paste is greyed from now on, and the error still goes to the caller.
        pasteReadable = false;
        throw error;
      }
      if (!current()) throw new Error(m.editor_paste_changed());
      // With several cursors the clipboard text goes to each one as it is: converted markup per cursor is not worth losing CodeMirror's line-wise paste.
      insertPaste(target, { ...clip, plain: command === "paste-plain" || state.selection.ranges.length > 1 });
    }
  }

  function visualInsertReady(text, allowLoadingPane = false) {
    if (!fileTarget?.ownsPane(pmPane) || fileTarget.editFile.containerId !== text.id) return false;
    return pmPane.isReady() ? pmPane.getSource() === text.toString() : allowLoadingPane;
  }

  // Capture the target using Loro cursors. Unlike raw CodeMirror offsets, these
  // survive edits made by collaborators while an Insert dialog is open. The
  // session and file identity are retained so a late dialog result cannot
  // write into a different document.
  function captureInsertTarget() {
    if (!session || !showing || editable === false || (!useProseMirror && !view)) return null;
    const doc = session.doc;
    const loroText = getTextFromDoc(showing);
    if (!loroText) return null;
    if (useProseMirror && !visualInsertReady(loroText)) return null;
    const snapshot = activeSelection();
    if (!snapshot || snapshot.file !== showing) return null;
    const { from, to } = snapshot;
    const source = loroText.toString();
    return {
      session,
      doc,
      file: showing,
      // Loro's getCursor and getCursorPos both speak UTF-16 here, as CodeMirror does.
      fromCursor: cursorAt(loroText, from, 0),
      toCursor: cursorAt(loroText, to, 0),
      capturedText: source.slice(from, to),
      surface: useProseMirror ? "visual" : "source",
      from,
      to,
      selectionIdentity: snapshot,
      visualSource: useProseMirror ? source : null,
    };
  }

  // The format of the file being edited, for the emphasis commands.
  function emphasisFormat() {
    const path = pathOfDoc(session.doc, showing);
    return documentFormat(path) || (!path ? format : "");
  }
  const boldCommand = emphasisCommand("bold", emphasisFormat);
  const italicCommand = emphasisCommand("italic", emphasisFormat);

  // Context consumed by InsertMenu's format-aware generators. `target` is an
  // implementation detail used by applyInsertResult and intentionally lives
  // alongside the serializable context rather than in the menu itself.
  export function getInsertContext() {
    const target = captureInsertTarget();
    if (!target) return null;
    const doc = target.doc;
    const path = pathOfDoc(doc, showing);
    const insertFormat = documentFormat(path) || (!path ? format : "");
    const tree = treeForDoc(doc);
    const entryPath = entry || path;
    const entryText = tree.texts?.[entryPath] || "";
    const source = target.visualSource ?? view?.state.doc.toString();
    if (source == null) return null;
    // A path and file ID can survive a replacement of their text container.
    // Capture all three so setup edits cannot be redirected to new text.
    const projectFiles = tree.files;
    const visual = target.surface === "visual";
    const paths = new Set(Object.keys(tree.texts || {}));
    if (path) paths.add(path);
    target.fileSnapshots = new Map();
    for (const filePath of paths) {
      const file = projectFiles[filePath];
      const id = filePath === path ? showing : file?.kind === "text" ? file.id : "";
      const containerId = getTextFromDoc(id)?.id;
      if (!containerId) continue;
      target.fileSnapshots.set(filePath, {
        id,
        containerId,
        revision: visual ? documentSession?.textRevision(containerId) ?? 0 : undefined,
        source: filePath === path ? source : tree.texts[filePath],
      });
    }
    const targetId = editorController.rememberInsertTarget(target);
    if (!targetId) return null;
    return {
      format: insertFormat,
      path,
      text: source,
      selection: { from: target.from, to: target.to, text: target.capturedText },
      entryText,
      entryPath,
      files: Object.entries(tree.texts || {}).map(([filePath, text]) => ({ path: filePath, text: String(text ?? "") })),
      bibliography: bibliographyEntries(),
      targetId,
    };
  }

  export function releaseInsertContext(context) {
    editorController.releaseInsertTarget(context?.targetId);
  }

  function visualBatchContext({ allowLoadingPane = false } = {}) {
    const owner = session, doc = owner?.doc, activeFile = showing, pane = pmPane, target = fileTarget;
    if (!doc || !activeFile || !editable || !useProseMirror || !pane) return null;
    const text = getTextFromDoc(activeFile);
    if (!text || !visualInsertReady(text, allowLoadingPane)) return null;
    const isCurrent = () => useProseMirror && pane === pmPane && target?.ownsPane(pane);
    const edits = visualEditTarget(doc, isCurrent);
    return edits && { activeFile, pane, ...edits };
  }

  // The Visual pane owns its caret while mounted. Save the previous selection
  // on the shared Loro step so Source can restore it if it later undoes the edit.
  /** @template T
   * @param {typeof editHistory} history
   * @param {import("../lib/edit-transactions.js").EditPlan[]} plans
   * @param {() => T} submit
   * @returns {T}
   */
  function withVisualUndoSelection(history, plans, submit) {
    const manager = history?.bindingManager();
    const binding = fileTarget;
    if (!manager || !binding?.matchesPane(pmPane)) return submit();
    const plan = plans.find(({ file, source, baseSource }) =>
      file.doc === binding.owner && file.fileId === binding.id && file.path === binding.path &&
      file.containerId === binding.editFile.containerId && source !== baseSource);
    if (!plan) return submit();
    // The writer checks the exact base against Loro before it can push an undo
    // entry. Here we only need to verify that the pane selected on that base.
    const selection = editorController.visualSelection({
      selection: pmPane.getSourceSelection(), source: plan.baseSource, displayedSource: pmPane.getSource(),
    });
    if (!selection || selection.revision !== plan.baseRevision) return submit();
    const text = getTextFromDoc(binding.id);
    if (!text || text.id !== plan.file.containerId || selection.to > text.length) return submit();

    const anchor = cursorAt(text, selection.anchor, 0, plan.baseSource);
    const head = cursorAt(text, selection.head, 0, plan.baseSource);
    if (!anchor || !head) return submit();
    manager.setOnPush(isUndo => ({ value: null, cursors: isUndo ? [anchor, head] : [] }));
    try {
      return submit();
    } finally {
      // A Source binding installed during submission owns its own callback.
      if (!view && editHistory === history) manager.setOnPush(null);
    }
  }

  function submitVisualBatch(context, editPlans, selection) {
    const history = editHistory;
    const submitted = withVisualUndoSelection(history, editPlans, () => context.transactBatch(editPlans, {
      selection,
      ...visualEditOptions(),
    }));
    if (submitted.committed || (submitted.accepted && editPlans.some(plan => plan.source !== plan.baseSource))) {
      history?.isolateNextVisualEdit();
    }
    return submitted;
  }

  function applyVisualExternalEdits(editsByFile, selectionBias = null, options = undefined) {
    const context = visualBatchContext(options);
    if (!context) return refusedReplacement;
    const { activeFile, pane, readSnapshot } = context;
    const editPlans = [];
    let selection;
    for (const [fileId, edits] of editsByFile) {
      const snapshot = readSnapshot(fileId);
      if (!snapshot || edits.some(edit => !edit || !Number.isInteger(edit.from) ||
          !Number.isInteger(edit.to) || typeof edit.insert !== "string")) return refusedReplacement;
      const plan = planSourceEdits(snapshot, edits.map(({ from, to, insert }) => ({
        from, to, insert: toLf(insert), expected: snapshot.source.slice(from, to),
      })));
      if (!plan) return refusedReplacement;
      if (fileId === activeFile) {
        editPlans.unshift(plan);
        if (selectionBias !== null) {
          const place = activeSelection()?.ranges[0];
          if (place) {
            const changes = ChangeSet.of(plan.changes, plan.baseSource.length);
            const { anchor, head } = EditorSelection.range(place.anchor, place.head).map(changes, selectionBias);
            selection = { anchor, head };
          }
        }
      } else editPlans.push(plan);
    }
    const submitted = submitVisualBatch(context, editPlans, selection);
    if (submitted.accepted && selection) pane.selectSource(selection.anchor, selection.head, false);
    return { accepted: submitted.accepted, committed: submitted.committed ?? false };
  }

  /** @param {EditorState} state @param {string} insert @param {number} from @param {number} to */
  function expandInsertSnippet(state, insert, from, to) {
    /** @type {Transaction | undefined} */
    let expansion;
    // The snippet command reads the real state's indentation and fields. Only
    // the transaction that will be dispatched should run Source's filters.
    /** @param {import("@codemirror/state").TransactionSpec} spec */
    const update = spec => state.update({ ...spec, filter: false });
    const expansionState = new Proxy(state, {
      get(target, property) {
        return property === "update" ? update : Reflect.get(target, property);
      },
    });
    snippet(snippetTemplate(insert))({
      state: expansionState,
      dispatch: transaction => { expansion = transaction; },
    }, null, from, to);
    return expansion;
  }

  // Setup edits already precede the insert in source order when they end
  // at its start, including any zero-width setup edits at the same caret.
  function withInsertEdit(edits, from, to, insert) {
    const index = edits.findIndex(edit => edit.to > from);
    const at = index < 0 ? edits.length : index;
    return [...edits.slice(0, at), { from, to, insert }, ...edits.slice(at)];
  }

  function finishInsert(capturedContext, submitted) {
    if (submitted.accepted || submitted.committed) releaseInsertContext(capturedContext);
    if (!submitted.accepted && submitted.committed) throw new Error(m.editor_insert_partial());
    return submitted.accepted;
  }

  function applyVisualInsert(capturedContext, plans, {
    from, to, insert, snippet, insertionStart, insertionEnd, selection, focus,
  }) {
    const context = visualBatchContext();
    if (!context) return false;
    const target = fileTarget;
    const { pane, readSnapshot } = context;
    const editPlans = [];
    /** @type {Transaction | undefined} */
    let snippetExpansion;
    for (const [file, { containerId, edits }] of plans) {
      const snapshot = readSnapshot(file);
      if (!snapshot || snapshot.file.containerId !== containerId) return false;
      const exact = changes => changes.map(edit => ({
        ...edit, expected: snapshot.source.slice(edit.from, edit.to),
      }));
      let changes = edits;
      if (file === context.activeFile) {
        if (snippet) {
          const setup = planSourceEdits(snapshot, exact(edits));
          if (!setup) return false;
          // Run CodeMirror's template expansion against the source after setup.
          const state = EditorState.create({
            doc: setup.source,
            selection: { anchor: insertionStart, head: insertionEnd },
            extensions: EditorState.allowMultipleSelections.of(true),
          });
          snippetExpansion = expandInsertSnippet(state, insert, insertionStart, insertionEnd);
          if (!snippetExpansion) return false;
          insert = "";
          snippetExpansion.changes.iterChanges((_from, _to, _start, _end, text) => {
            insert = text.toString();
          });
          const { anchor, head } = snippetExpansion.newSelection.main;
          selection = { anchor, head };
        }
        changes = withInsertEdit(edits, from, to, insert);
      }
      const plan = planSourceEdits(snapshot, exact(changes));
      if (!plan) return false;
      editPlans.push(plan);
    }
    const submitted = submitVisualBatch(context, editPlans, selection);
    if (!finishInsert(capturedContext, submitted)) return false;
    const selected = pane.selectSource(selection.anchor, selection.head, focus);
    visualSnippet = selected && snippetExpansion?.effects.length
      ? { target, source: snippetExpansion.newDoc.toString(),
          revision: documentSession?.textRevision(target.editFile.containerId) ?? 0, effects: snippetExpansion.effects }
      : null;
    return true;
  }

  // Validate every change before touching shared text. Preamble setup and the
  // snippet share the active editor's Loro transaction and undo entry.
  export function applyInsertResult(result, capturedContext = null, { focus = true } = {}) {
    if (!result || typeof result.text !== "string" || !session || !editable) return false;
    const target = editorController.insertTarget(capturedContext?.targetId);
    if (!target || target.session !== session || target.doc !== session.doc || target.file !== showing || pathOfDoc(target.doc, showing) !== capturedContext.path) return false;
    const loroText = getTextFromDoc(showing);
    const doc = target.doc;
    if (!loroText) return false;
    if (target.surface === "visual" && (!useProseMirror || !visualInsertReady(loroText))) return false;
    if (target.surface === "source" && (useProseMirror || !view || !canWriteOffscreen(doc))) return false;
    if (!editorController.canApplyInsert(activeSelection(), target, loroText.toString())) return false;

    // Resolve the captured cursors in UTF-16 and confirm the selected text.
    let from, to;
    try {
      const start = doc.getCursorPos(target.fromCursor);
      const end = doc.getCursorPos(target.toCursor);
      if (!start || !end) return false;
      from = Math.min(start.offset, end.offset);
      to = Math.max(start.offset, end.offset);
    } catch {
      return false;
    }
    if (loroText.toString().slice(from, to) !== target.capturedText) return false;
    // File IDs keep all setup for the active file in the same transaction.
    const plans = new Map([[showing, { containerId: loroText.id, edits: [] }]]);
    const visualBatch = target.surface === "visual";
    for (const edit of result.additionalEdits || []) {
      if (!edit) return false;
      const path = edit.path || capturedContext.path;
      const fileId = textIdForPath(doc, path);
      const captured = target.fileSnapshots.get(path);
      if (!captured || captured.id !== fileId) return false;
      const fileText = getTextFromDoc(fileId);
      if (!fileText || captured.containerId !== fileText.id) return false;
      const current = fileText.toString();
      if (visualBatch && (captured.source !== current
          || captured.revision !== (documentSession?.textRevision(fileText.id) ?? 0))) return false;
      const change = mapAdditionalInsertEdit(edit, captured.source, current);
      if (!change || (fileId === showing && change.from < to && change.to > from)) return false;
      if (!plans.has(fileId)) plans.set(fileId, { containerId: fileText.id, edits: [] });
      plans.get(fileId).edits.push({ ...change, insert: toLf(change.insert) });
    }
    for (const { edits } of plans.values()) {
      edits.sort((a, b) => a.from - b.from || a.to - b.to);
      for (let i = 1; i < edits.length; i++) if (edits[i - 1].to > edits[i].from) return false;
    }

    const changes = plans.get(showing).edits;
    const insertionStart = insertStartAfterEdits(from, changes);
    const insertionEnd = insertionStart + to - from;
    const insert = toLf(result.text);
    const plainSelection = insertResultSelection(insertionStart, result.text, result.selection, toLf);
    if (visualBatch) {
      return applyVisualInsert(capturedContext, plans, {
        from, to, insert, snippet: result.snippet, insertionStart, insertionEnd, selection: plainSelection, focus,
      });
    }
    const sourceEdits = new Map([...plans].map(([file, { edits }]) => [file, edits]));
    if (!result.snippet) sourceEdits.set(showing, withInsertEdit(changes, from, to, insert));

    const submitted = applySourceFileEdits(doc, showing, sourceEdits, (state, activeChanges) => {
      let changes = activeChanges;
      let selection = EditorSelection.single(plainSelection.anchor, plainSelection.head);
      /** @type {readonly import("@codemirror/state").StateEffect<unknown>[]} */
      let effects = [];
      if (result.snippet) {
        // Expand on the state after setup, then compose both changes into one
        // Source transaction. The snippet effects keep their field navigation.
        const setup = state.update({
          changes: activeChanges,
          selection: { anchor: insertionStart, head: insertionEnd },
          filter: false,
        });
        const expansion = expandInsertSnippet(setup.state, insert, insertionStart, insertionEnd);
        if (!expansion) return false;
        changes = activeChanges.compose(expansion.changes);
        selection = expansion.newSelection;
        effects = expansion.effects;
      }
      return checkedSourceTransaction(state, changes, {
        selection,
        effects: [...effects, EditorView.scrollIntoView(selection.main.head)],
      });
    });
    if (!finishInsert(capturedContext, submitted)) return false;
    // A picker that stays open keeps the keyboard.
    if (focus) view?.focus();
    return true;
  }

  function healFile(id) {
    if (editable && healLineEndings(getTextFromDoc(id))) session.doc.commit({ origin: LINE_ENDINGS_ORIGIN });
  }

  function bindEditorFile(id, textId, path = pathOfDoc(activeDocument, id), restoreVisualFocus = false) {
    editorController.clearInsertTargets();
    healFile(id);
    fileTarget = makeFileTarget(activeDocument, id, textId, path, restoreVisualFocus);
    editHistory?.setVisualMode(Boolean(useProseMirror));
  }

  /// Builds the state for one file, bound to its own LoroText.
  function stateFor(id, text) {
    const bound = session.doc;
    const path = pathOfDoc(bound, id);
    const history = editHistory;

    // Who the caret belongs to. The session publishes {name, color, tab}; the
    // binding wants {name, colorClassName}, and paints through a class rather
    // than a value. The palette in lib/presence-colour.js is six fixed colours
    // with a rule apiece in the stylesheet, so the class is the colour with
    // its hash dropped. Somebody with no colour yet gets no class, and the
    // stylesheet falls back to a theme token rather than to a colour written
    // down here.
    const { name: userName, colorClassName } = localCursorUser(session.localPresence?.());
    const store = session.ephemeral;

    const owner = documentSession;
    const historyManager = history.bindingManager();
    return EditorState.create({
      doc: text.toString(),
      extensions: [
        EditorView.editable.of(Boolean(editable)),
        EditorView.contentAttributes.of({ "aria-readonly": Boolean(editable) ? "false" : "true" }),
        sourceLabelCompartment.of(sourceLabel(path)),
        spellcheckCompartment.of(proofingOn(untrack(() => proofing), untrack(() => dialect), proseFormat(path), () => text.toString())),
        // Vim, when the setting says so, and always first: an earlier
        // extension has precedence, and Vim has to see a key before the
        // default keymap does, or `j` inserts a letter instead of moving.
        vimCompartment.of(resolvedKeys(untrack(() => keys)) || []),
        themeCompartment.of(themeFor(mode() === "dark")),
        lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), foldGutter(),
        drawSelection(),
        highlightSpecialChars(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        rectangularSelection(),
        bracketMatching(),
        bracketsCompartment.of(bracketsOn(untrack(() => brackets))),
        latexAssistCompartment.of(latexAssistOn(untrack(() => latexAssist), sourceFormat(path, format) === "latex")),
        indentOnInput(),
        highlightSelectionMatches(),
        sourceHighlighting,
        languageCompartment.of(sourceLanguage(path, format)),
        completionCompartment.of(completionOn(untrack(() => completion), completionProject)),
        completionExtension({
          project: completionProject,
          sources: [bibliographyCompletion({ entries: bibliographyEntries, format: () => formatOf(pathOfDoc(session.doc, showing)) })],
        }),
        // Go to definition, hover, references and rename over the project index.
        indexEditing(indexContext),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) syncMappedCommentMarks(update.state, id);
        }),
        // Where a compile's errors are shown: the gutter mark, and with it the
        // underline and the hover the lint extension draws. Drawn only while
        // the check is on.
        checkCompartment.of(checkOn(untrack(() => check), citationKeys, indexChecks)),
        searchCompartment.of(searchMarks(untrack(() => searchQuery))),
        EditorView.lineWrapping,
        // Pending changes, drawn in the text they changed.
        pendingChanges,
        // The flash over a collaborator's place after a click on their avatar.
        presenceFlash,
        // The tint over the line a jump landed on (goTo with flash).
        landingFlash,
        // The bar over a selection, offering the annotating verbs.
        commentBar,
        authorMarks,
        keymap.of([
          // Everyone tries Ctrl/Cmd-S in an editor.
          { key: "Mod-s", preventDefault: true, run: () => (onsave?.(), true) },
          // Replace, which the search panel has always offered and no key
          // reached. The editor owns it, like everything else in the panel:
          // lib/commands.js names the binding so the menu and the shortcut
          // table can print it, and this is the one place it is run.
          { key: "Mod-Alt-f", preventDefault: true, run: () => (void editCommand("replace"), true) },
          // Bold and italic; lib/commands.js names these bindings. Not in a
          // highest-precedence keymap, so Vim and Emacs keep Ctrl+B and Ctrl+I.
          { key: "Mod-b", preventDefault: true, run: boldCommand },
          { key: "Mod-i", preventDefault: true, run: italicCommand },
          // Link, headings and lists, and the comment on the selection; the
          // names are lib/commands.js's, as for bold and italic.
          { key: "Mod-k", preventDefault: true, run: () => runStructure("link") },
          { key: "Mod-Alt-1", preventDefault: true, run: () => runStructure("heading-1") },
          { key: "Mod-Alt-2", preventDefault: true, run: () => runStructure("heading-2") },
          { key: "Mod-Alt-3", preventDefault: true, run: () => runStructure("heading-3") },
          { key: "Mod-Alt-4", preventDefault: true, run: () => runStructure("heading-4") },
          { key: "Mod-Alt-5", preventDefault: true, run: () => runStructure("heading-5") },
          { key: "Mod-Alt-6", preventDefault: true, run: () => runStructure("heading-6") },
          { key: "Mod-Shift-7", preventDefault: true, run: () => runStructure("numbered-list") },
          { key: "Mod-Shift-8", preventDefault: true, run: () => runStructure("bulleted-list") },
          // Paste as plain text. Not preventDefault and returns false: the browser
          // still sends its paste event, and the paste handler below sees plainNext.
          { key: "Mod-Shift-v", run: () => { plainNext = true; clearTimeout(plainTimer); plainTimer = setTimeout(() => { plainNext = false; }, 500); return false; } },
          { key: "Mod-Alt-m", preventDefault: true, run: () => (void editCommand("comment"), true) },
          // Source text size. The keyboard half of the pinch: lib/commands.js names
          // these bindings, and the size is the one lib/editor-zoom.js changes.
          { key: "Mod-=", preventDefault: true, run: () => (setSize(size() + 1), true) },
          { key: "Mod-+", preventDefault: true, run: () => (setSize(size() + 1), true) },
          { key: "Mod--", preventDefault: true, run: () => (setSize(size() - 1), true) },
          { key: "Mod-0", preventDefault: true, run: () => (setSize(DEFAULT_SIZE), true) },
          ...foldKeymap,
          indentWithTab,
          ...completionKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          // Ctrl-Shift-M opens the list of what the compiler said.
          ...lintKeymap,
        ]),
        // Native paste (Mod+V, middle click, the browser's menu). Rich text on the
        // clipboard is converted for the file's format; anything else is left to
        // CodeMirror, which keeps its multi-cursor and line-wise paste.
        EditorView.domEventHandlers({
          paste(event, view) {
            if (!editable || view.state.readOnly) return false;
            const html = event.clipboardData?.getData("text/html") ?? "";
            if (!html) return false;
            if (plainNext) {
              plainNext = false;
              clearTimeout(plainTimer);
              return false;
            }
            // Several cursors: CodeMirror's own paste spreads the lines over them, which is worth more than converted markup per cursor.
            if (view.state.selection.ranges.length > 1) return false;
            const text = event.clipboardData.getData("text/plain");
            const insert = convertPaste(view.state, { html, text, plain: false });
            // Nothing to convert (plain text in math or code, or an unknown format): CodeMirror pastes natively, line-wise.
            if (insert === text) return false;
            event.preventDefault();
            dispatchPaste(view, insert);
            return true;
          },
        }),
        // Undo and redo are ours, not the binding's. The binding binds Mod-z
        // at Prec.high from inside LoroUndoPlugin, so ours has to outrank it
        // to be the one that runs; `undoManagerField` hands it the same
        // manager the binding was given. See lib/loro-undo.js for why.
        editHistoryField.init(() => history),
        undoManagerField.init(() => historyManager),
        Prec.highest(keymap.of([
          { key: "Mod-z", run: undoCommand, preventDefault: true },
          { key: "Mod-y", mac: "Mod-Shift-z", run: redoCommand, preventDefault: true },
          { key: "Mod-Shift-z", run: redoCommand, preventDefault: true },
        ])),
        sourceBinding({
          doc: bound, fileId: id, text, owner,
          isCurrent: () => owner === documentSession && session?.doc === bound,
          presence: store ? { store, user: { name: userName, colorClassName } } : undefined,
          readReview: () => ({ tracked, me }),
          schedulePrune: scheduleIdlePrune,
          onLocalEdit: () => { viewEdited = true; },
        }),
        commentMarkExtension,
        changeMarkClickExtension,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            // The marks were mapped through the edit. Drawing them again from
            // the document picks up the change the edit just recorded, and
            // has to happen after the transaction rather than inside it. The
            // draw is queued, so the commits of one tick share one redraw.
            scheduleDraw();
            scheduleAuthorship();
            onchange?.();
          }
          // Only a deliberate move counts: typing moves the caret constantly,
          // and scrolling the document on every keystroke would make the
          // preview unreadable.
          if (update.selectionSet && !update.docChanged) oncaret?.();
          // On a phone the keyboard covers the lower half of the screen, and a
          // tap is what raises it, so the tapped line goes to the top of the
          // editor where it stays in sight. Only a pointer tap that places the
          // caret counts: a drag or a double tap selects a range to act on,
          // and typing, arrow keys, goTo and other people's cursors match
          // nothing here, so all of those leave the scroll position alone.
          // The scroll waits a frame because a view may not dispatch from
          // inside its own update.
          if (update.selectionSet && update.state.selection.main.empty
              && update.transactions.some((tr) => tr.isUserEvent("select.pointer"))
              && window.matchMedia("(max-width: 767px)").matches) {
            const head = update.state.selection.main.head;
            requestAnimationFrame(() => {
              if (!view || view.state.selection.main.head !== head) return;
              view.dispatch({ effects: EditorView.scrollIntoView(head, { y: "start", yMargin: 8 }) });
            });
          }
        }),
      ],
    });
  }

  /// Reconfigures the live view's Vim compartment to match the `keys` prop.
  /// A state built while the setting was different -- or fetched from the
  /// cache before the package had loaded -- is brought into line here rather
  /// than when it was built, which is the one place both are reconciled with
  /// the browser's current choice.
  function syncKeys(target) {
    if (!target) return;
    // Read without tracking: the mount effect and the file effect call this
    // too, and neither may re-run -- rebuilding the view -- when the setting
    // changes. The effect below is the one that follows it.
    const want = untrack(() => keys);
    if (want !== "vim" && want !== "emacs") {
      target.dispatch({ effects: vimCompartment.reconfigure([]) });
      return;
    }
    const ready = resolvedKeys(want);
    if (ready) {
      target.dispatch({ effects: vimCompartment.reconfigure(ready) });
      return;
    }
    (want === "vim" ? loadVim() : loadEmacs()).then((extension) => {
      // The setting, or the view, may have moved on while the download ran.
      if (view === target && untrack(() => keys) === want) {
        target.dispatch({ effects: vimCompartment.reconfigure(extension) });
      }
    });
  }

  /// Reconfigures the live view's completion, bracket, proofing and check
  /// switches to match their props, in one transaction. `id` is the file the
  /// view shows, which decides whether proofing applies. Like `syncKeys`, it
  /// reads the props without tracking, so the effect at the end of the script
  /// is the one that follows them.
  const languageCompartment = new Compartment();
  const sourceLabelCompartment = new Compartment();

  function sourceLabel(path) {
    return EditorView.contentAttributes.of({ "aria-label": path ? m.editor_aria_label_of({ path }) : m.common_editor() });
  }

  function syncFeatures(target, id = showing) {
    if (!target) return;
    const path = pathOfDoc(session.doc, id);
    target.dispatch({
      effects: [
        sourceLabelCompartment.reconfigure(sourceLabel(path)),
        languageCompartment.reconfigure(sourceLanguage(path, format)),
        completionCompartment.reconfigure(completionOn(untrack(() => completion), completionProject)),
        bracketsCompartment.reconfigure(bracketsOn(untrack(() => brackets))),
        latexAssistCompartment.reconfigure(latexAssistOn(untrack(() => latexAssist), sourceFormat(path, format) === "latex")),
        spellcheckCompartment.reconfigure(proofingOn(untrack(() => proofing), untrack(() => dialect), proseFormat(path), () => target.state.doc.toString())),
        checkCompartment.reconfigure(checkOn(untrack(() => check), citationKeys, indexChecks)),
      ],
    });
  }

  // Cached per-file states keep their old search marks, so each show redraws them.
  function syncSearch(target) {
    target?.dispatch({ effects: searchCompartment.reconfigure(searchMarks(untrack(() => searchQuery))) });
  }

  // The prose format of a file, or empty for code and data files, which spellcheck leaves alone.
  function proseFormat(path) {
    return documentFormat(path) || (!path ? format : "");
  }

  // Get the text for a file from the room's document.
  function getTextFromDoc(id) {
    const doc = session?.doc;
    if (documentSession && activeDocument === doc) return documentSession.textOf(id);
    return editTextOf(doc, id);
  }

  function refreshEditorBinding() {
    const doc = activeDocument;
    if (!doc || doc !== session?.doc || !showing) return false;
    const text = getTextFromDoc(showing);
    const oldTarget = fileTarget;
    const path = pathOfDoc(doc, showing);
    if (text ? oldTarget?.editFile.containerId === text.id && oldTarget.path === path : !oldTarget) return false;

    const sameText = Boolean(text && oldTarget?.owner === doc && oldTarget.id === showing &&
      oldTarget.editFile.containerId === text.id);
    // The old path has expired, but its pane can still describe the live text.
    const pane = useProseMirror && oldTarget?.matchesPane(pmPane) ? pmPane : null;
    const source = sameText ? pane?.getSource() : null;
    const selection = sameText ? pane?.getSourceSelection() : null;
    const handoff = selection && text && source === text.toString() &&
      editorController.isCurrentVisualSelection(oldTarget, selection, source.length)
      ? { source, selection } : null;
    const retainFocus = Boolean(sameText && (pane?.isFocused() || view?.hasFocus));
    if (pane) publishVisualSelection(doc, text, session.ephemeral, null, null);

    sourceSelection = null;
    visualSnippet = null;
    viewEdited = false;
    indexDirty = true;
    if (!sameText && oldTarget) topMap(doc).delete(showing);
    const draft = recovery?.get(showing);
    if (draft && oldTarget) oldTarget.onRecovery(showing, { ...draft, stale: true, reason: "source-changed" });
    if (text) {
      bindEditorFile(showing, text.id, path, retainFocus);
      if (handoff) sourceSelection = { target: fileTarget, ...handoff };
      if (pane && !useProseMirror) focusSource = retainFocus;
      if (view && !useProseMirror) {
        if (sameText) {
          reconcileShown();
          syncFeatures(view);
          setDiagnostics(all);
        } else {
          view.setState(sourceState(showing));
          prepareSource(false);
        }
      } else if (view) {
        focusSource = view.hasFocus;
        if (sameText) cacheSource();
        unmountSource();
      }
    } else {
      unmountSource();
      editorController.clearInsertTargets();
      fileTarget = null;
      editHistory?.setVisualMode(false);
    }
    onchange?.();
    return true;
  }

  function pathOfDoc(doc, id) {
    return doc && doc === session?.doc ? session.pathOf(id) : "";
  }
  function textIdForPath(doc, path) {
    return doc && doc === session?.doc ? session.idOf(path) : "";
  }
  // Project facts for completion sources. The format comes from the edited
  // file's raw path, which is cheap to read. The projected path and the project
  // walk run only when a source first asks for them.
  /** @returns {import("../lib/completion/paths.js").CompletionProject} */
  function completionProject() {
    const doc = session.doc;
    if (!doc) return { path: "", format: "", texts: {}, files: [] };
    const raw = doc.getMap("paths").get(showing);
    const rawPath = typeof raw === "string" ? raw : "";
    let tree = null;
    let projected = null;
    const load = () => {
      if (!tree) tree = treeForDoc(doc);
      return tree;
    };
    /** @type {Record<string, string> | null} the stringified texts, built once */
    let stringTexts = null;
    const allTexts = () => {
      if (stringTexts === null) {
        /** @type {Record<string, string>} */
        const texts = {};
        for (const [file, text] of Object.entries(load().texts)) texts[file] = String(text ?? "");
        stringTexts = texts;
      }
      return stringTexts;
    };
    return {
      get path() {
        if (projected === null) projected = pathOfDoc(doc, showing) || rawPath;
        return projected;
      },
      format: formatOfPath(rawPath),
      get texts() {
        return allTexts();
      },
      get files() {
        return Object.keys(load().files).sort();
      },
      // Labels from the live index, which refreshes before it answers.
      labels(options) {
        return labelList(currentIndex(), allTexts(), options);
      },
    };
  }
  // The project directory as the editor reads it. For the session's own doc
  // this is session.tree(), which caches the projection by the document's
  // version and its rules, so the several refreshes that follow one edit share
  // one build. Its top-level maps are fresh per call and its texts are strings,
  // so callers may read them freely. Any other doc is projected directly.
  function treeForDoc(doc) {
    if (session && doc === session.doc) return session.tree();
    const projection = projectDirectory(doc, rules ?? null);
    const texts = Object.create(null), files = Object.create(null), digests = Object.create(null);
    for (const [path, file] of projection.files) {
      if (file.kind === "text") {
        texts[path] = projection.texts.get(path);
        files[path] = { kind: "text", id: file.id };
      } else {
        digests[path] = file.digest;
        files[path] = { kind: "asset", sha: file.digest };
      }
    }
    return { texts, files, digests };
  }
  function watchIncludeFiles(refresh, currentFile) {
    return session.onFiles?.(events => {
      if (session.directoryChanged(events) || events.some(event => event.path?.[0] === "files" && event.path[1] !== currentFile)) refresh();
    });
  }
  // The mounted Visual editor's project refresh, so a change of preview entry reaches its macros without a remount.
  const projectRefreshers = new Set();
  function subscribeVisualProject(refresh, currentFile) {
    projectRefreshers.add(refresh);
    const stop = watchIncludeFiles(refresh, currentFile);
    return () => { projectRefreshers.delete(refresh); stop?.(); };
  }
  function visualEditorProject(path) {
    const tree = session.doc ? treeForDoc(session.doc) : { texts: {}, digests: {} };
    return {
      main: path,
      // The preview's file, which may include the open one; its macros apply to the open file too.
      entry: untrack(() => entry) || undefined,
      figureEntry,
      texts: tree.texts,
      assets: tree.digests,
      compilerAssets: untrack(() => compilerAssets),
      compilerProject: untrack(() => compilerProject),
      assetUrl: (file) => untrack(() => imageUrl)?.(file, path) ?? null,
      resultsFiles: () => untrack(() => resultsFiles)?.(path) ?? null,
    };
  }
  /// Bring the file on screen up to its LoroText after a local write that did
  /// not come through this view: accepting or rejecting a change from the
  /// Changes panel, for one. The binding copies only imported edits into the
  /// view, so without this the screen would keep the old text. The dispatch is
  /// marked the way the undo plugin marks its own, as already in the document.
  /// The mark keeps the binding from writing the text back, and the anchors
  /// plugin from recording it. The decision that wrote the document already
  /// read the anchor index back (`settleAnchors` in Reader.svelte).
  let viewEdited = false; // a keystroke in this view has not been seen by a local batch yet
  function reconcileShown() {
    if (!view || !showing) return;
    const text = getTextFromDoc(showing);
    if (!text) return;
    const old = view.state.doc.toString();
    const next = text.toString();
    if (old === next) return;
    view.dispatch({
      changes: changedRange(old, next),
      annotations: [loroSyncAnnotation.of("undo"), Transaction.addToHistory.of(false)],
    });
  }

  function cacheSource() {
    if (!view || !showing || !activeDocument) return;
    if (landingTimer || flashTimer) {
      clearTimeout(landingTimer);
      clearTimeout(flashTimer);
      landingTimer = flashTimer = 0;
      view.dispatch({ effects: [flashLanding.of(null), flashPresence.of(null)] });
    }
    const state = view.state;
    const text = getTextFromDoc(showing);
    const source = state.doc.toString();
    const mountedTextId = fileTarget?.owner === activeDocument && fileTarget.id === showing
      ? fileTarget.editFile.containerId : null;
    if (text && mountedTextId === text.id && text.toString() === source) {
      const { anchor, head, from, to, empty } = state.selection.main;
      const start = cursorAt(text, from, empty ? 0 : -1, source);
      // Keep the right edge on the last selected character so edits immediately
      // after it stay outside the restored selection.
      const preceding = to >= 2 ? source.codePointAt(to - 2) : undefined;
      const last = to - (preceding !== undefined && preceding > 0xffff ? 2 : 1);
      const end = empty ? undefined : cursorAt(text, last, 1, source);
      if (start && (empty || end)) {
        sourceSelectionCursors.set(state, { owner: activeDocument, textId: text.id,
          start, end, backward: head < anchor });
      }
    }
    if (mountedTextId) stateMap(activeDocument).set(mountedTextId, state);
    topMap(activeDocument).set(showing, scrollPlace());
  }

  function sourceState(id) {
    const documentStates = stateMap(activeDocument);
    const text = getTextFromDoc(id);
    const state = documentStates.get(text.id) ?? stateFor(id, text);
    const next = text.toString();
    const previous = state.doc.toString();
    let result = previous === next ? state : state.update({
      changes: changedRange(previous, next),
      annotations: Transaction.addToHistory.of(false),
    }).state;
    const presence = result.field(ephemeralStateField, false);
    if (presence) {
      // Source may have missed store updates while this state was cached.
      const peers = visualPeers(session, id);
      const present = new Set(peers.map(({ peer }) => peer));
      const effects = [];
      const checkout = session.doc.isDetached();
      if (presence.isCheckout !== checkout) effects.push(ephemeralEffect.of({ type: "checkout", checkout }));
      for (const peer of presence.remoteCursors.keys()) {
        if (!present.has(peer)) effects.push(ephemeralEffect.of({ type: "delete", peer }));
      }
      for (const { peer, anchor, head, name, colorClassName } of peers) {
        effects.push(
          ephemeralEffect.of({ type: "cursor", peer, cursor: { anchor, head } }),
          ephemeralEffect.of({ type: "user", peer, user: { name, colorClassName } }),
        );
      }
      if (effects.length) result = result.update({ effects }).state;
    }
    documentStates.set(text.id, result);
    return result;
  }

  let stopSourceScroll = null;
  let sourceMountToken = null;
  function unmountSource() {
    if (!view) return;
    stopSourceScroll?.();
    stopSourceScroll = null;
    viewCallbacks.delete(view);
    drawnEmpty = null;
    try {
      view.destroy();
    } finally {
      view = null;
      sourceMountToken = null;
      viewEdited = false;
      const manager = editHistory?.bindingManager();
      manager?.setOnPush(null);
      manager?.setOnPop(null);
    }
  }

  function prepareSource(focus) {
    syncKeys(view);
    syncFeatures(view);
    syncTheme(view);
    syncSearch(view);
    setDiagnostics(all);
    drawChanges();
    drawCommentMarks();
    drawAuthorship();
    if (focus) view.focus();
    const saved = topMap(activeDocument).get(showing);
    if (saved !== undefined) scrollBack(saved);
  }

  function mountSource(parent, focus) {
    if (view || !parent || !showing || useProseMirror || !session) return;
    const text = getTextFromDoc(showing);
    if (!text) return;
    if (!fileTarget?.isCurrent()) return;
    const target = new EditorView({ state: sourceState(showing), parent });
    view = target;
    sourceMountToken = Symbol();
    viewCallbacks.set(target, { onsave, onquit });
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; noteSeen(); });
    };
    target.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    stopSourceScroll = () => {
      target.scrollDOM.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
    prepareSource(focus);
    const pending = sourceSelection;
    const snippet = visualSnippet;
    visualSnippet = null;
    sourceSelection = null;
    if (pending?.target === fileTarget && pending.target.id === showing &&
        pending.source === target.state.doc.toString()) {
      // Dispatch through the mounted binding so the undo plugin records it.
      const { anchor, head } = pending.selection;
      if (snippet?.target === fileTarget && snippet.source === pending.source &&
        fileTarget.editFile.containerId === getTextFromDoc(showing)?.id &&
        snippet.revision === documentSession?.textRevision(fileTarget.editFile.containerId)) {
        target.dispatch({ effects: snippet.effects });
      }
      target.dispatch({ selection: EditorSelection.range(anchor, head) });
    }
  }

  let focusSource = true;
  /// Shows a file, keeping the state of the one being left. The view is made
  /// once and re-stated, rather than destroyed and rebuilt, so that switching
  /// files does not flash.
  function show(id, { focus = true, announce = true } = {}) {
    if (!id || id === showing || activeDocument !== session?.doc) return;
    const text = getTextFromDoc(id);
    if (!text) return;
    cacheSource();
    sourceSelection = null;
    visualSnippet = null;
    showing = id;
    bindEditorFile(id, text.id);
    focusSource = focus;
    announced = "";
    if (useProseMirror) {
      unmountSource();
      setDiagnostics(all);
      drawChanges();
      drawCommentMarks();
      drawAuthorship();
    } else if (view) {
      view.setState(sourceState(id));
      prepareSource(focus);
    } else if (host) mountSource(host, focus);
    session.inFile?.(id);
    if (announce) onfilechange?.(id);
  }

  export function openFile() {
    return showing;
  }

  // A pinch over the source sizes its text, and nothing else on the page.
  $effect(() => {
    if (!host) return;
    return attachEditorZoom(host, () => view);
  });

  $effect(() => {
    const activeSession = session;
    const doc = activeSession?.doc;
    if (!doc) return;
    return untrack(() => {
      const mounted = activeSession.mountEditing(() => {
        const history = createBrowserEditHistory(doc);
        return {
          history,
          documentSession: createDocumentSession(doc, {
            anchors: activeSession.anchors,
            anchorMemory: activeSession.anchorMemory,
            editHistory: history,
          }),
          recovery: new Map(),
        };
      });
      if (!mounted) return;
      const editing = mounted.state;
      /** @type {Array<() => unknown>} */
      const subscriptions = [];
      /** @type {(() => void) | undefined} */
      let detachHistory;
      let observing = true;

      function cleanup() {
        observing = false;
        bibliographyGeneration += 1;
        clearTimeout(bibliographyTimer);
        clearTimeout(indexTimer);
        clearTimeout(authorshipTimer);
        cancelIdlePrune();
        // Finish all cleanup even if destroying a view or subscription throws.
        const errors = [];
        for (const dispose of [...subscriptions, unmountSource, detachHistory, mounted.release]) {
          try { dispose?.(); }
          catch (error) { errors.push(error); }
        }
        documentSession = null;
        recovery = null;
        editorController.clearInsertTargets();
        states = new WeakMap();
        tops = new WeakMap();
        editHistory = null;
        sourceSelection = null;
        visualSnippet = null;
        focusSource = true;
        lastSeen = null;
        fileTarget = null;
        pmPane = null;
        activeDocument = null;
        showing = "";
        if (errors.length) throw errors[0];
      }

      function setup() {
        activeDocument = doc;
        documentSession = editing.documentSession;
        recovery = editing.recovery;
        editHistory = editing.history;
        detachHistory = editHistory.attachView({
          ownsVisualCaret: () => Boolean(useProseMirror && fileTarget?.ownsPane(pmPane) && pmPane?.isReady()),
          activeTextId: () => fileTarget?.editFile.containerId,
        });
        subscriptions.push(onMode(() => syncTheme(view)));
        startEditorType();
        subscriptions.push(onSize(value => {
          globalThis.document?.documentElement?.style.setProperty("--editor-font-size", `${value}px`);
          view?.requestMeasure();
        }));
        subscriptions.push(onFont(() => {
          view?.requestMeasure();
          globalThis.document?.fonts?.ready?.then(() => view?.requestMeasure());
        }));
        subscriptions.push(onLineHeight(() => view?.requestMeasure()));
        const unsubscribeBibliography = activeSession.onFiles?.(scheduleBibliography);
        if (typeof unsubscribeBibliography === "function") subscriptions.push(unsubscribeBibliography);
        const first = file || textIdForPath(doc, openingFile(treeForDoc(doc).texts)) || "";
        show(first, { announce: false });
        subscriptions.push(editing.documentSession.observeChanges((batch) => {
          untrack(() => {
            if (!observing || session !== activeSession || activeDocument !== doc || !showing) return;
            const activeTextId = fileTarget?.editFile.containerId;
            if (!fileTarget?.isCurrent() || !batch.events.some((event) => event.target === activeTextId && event.diff.type === "text" &&
                event.diff.diff.some((delta) => delta.insert || delta.delete))) return;
            indexDirty = true;
            if (useProseMirror) {
              const pane = fileTarget.matchesPane(pmPane) ? pmPane : null;
              const snippet = visualSnippet;
              visualSnippet = null;
              const hasCommentMarks = commentList.some(entry => entry.file === showing);
              // A pane submitting its own plan will update from the writer's
              // acknowledgment. Map decorations here only when they need it.
              const paneNeedsSync = pane && !(batch.by === "local" && pane.isApplyingEdit());
              if (paneNeedsSync || snippet || hasCommentMarks) {
                const before = pane?.getSource();
                const text = getTextFromDoc(showing);
                if (text && text.id === activeTextId) {
                  const after = text.toString();
                  const changes = visualChangeSet(batch.events, activeTextId, before, after);
                  if (changes && snippet?.target === fileTarget && snippet.source === before) {
                    const revision = editing.documentSession.textRevision(activeTextId);
                    const revisionSteps = batch.events.filter(event => event.target === activeTextId && event.diff.type === "text").length;
                    if (snippet.revision === revision - revisionSteps) {
                      visualSnippet = { target: fileTarget, source: after, revision,
                        effects: StateEffect.mapEffects(snippet.effects, changes) };
                    }
                  }
                  if (hasCommentMarks) {
                    const marks = changes ?? visualChangeSet(batch.events, activeTextId, null, after);
                    if (marks) syncVisualCommentMarks(showing, marks);
                  }
                  if (paneNeedsSync) pane.syncDocument(before == null ? null : changes);
                }
              }
              onchange?.();
            }
          });
          queueMicrotask(() => {
            if (!observing || session !== activeSession || activeDocument !== doc) return;
            const rebound = activeSession.directoryChanged(batch.events) && refreshEditorBinding();
            if (!rebound && view && batch.by === "local" && batch.origin !== ANCHORS_ORIGIN && batch.origin !== PRUNE_ORIGIN) {
              if (viewEdited) viewEdited = false;
              else reconcileShown();
            }
            scheduleDraw();
            scheduleAuthorship();
          });
        }));
        refreshBibliography();
        refreshIndex();
      }

      try {
        setup();
      } catch (error) {
        try { cleanup(); }
        catch (cleanupError) { report(cleanupError, "editor cleanup"); }
        throw error;
      }
      return cleanup;
    });
  });

  $effect(() => {
    const id = file;
    const activeSession = session;
    if (activeSession && id) untrack(() => {
      show(id);
      scheduleBibliography();
    });
  });

  $effect(() => {
    void rules;
    untrack(refreshEditorBinding);
  });

  $effect.pre(() => {
    const target = fileTarget;
    const ownsVisual = useProseMirror;
    untrack(() => {
      editHistory?.setVisualMode(Boolean(ownsVisual));
      if (!target || target.owner !== session?.doc) return;
      if (ownsVisual) {
        if (view) {
          focusSource = view.hasFocus;
          cacheSource();
          unmountSource();
        }
      } else if (target.ownsPane(pmPane)) {
        focusSource = pmPane.isFocused();
        // Capture while the pane is still bound. Its teardown may run after
        // Svelte has cleared the binding or the Source view has mounted.
        const selection = pmPane.getSourceSelection();
        if (selection) target.restoreSourceSelection(pmPane.getSource(), selection);
      }
    });
  });

  $effect(() => {
    const parent = host;
    const target = fileTarget;
    if (parent && target && !useProseMirror) untrack(() => mountSource(parent, focusSource));
  });

  $effect(() => {
    void format;
    if (session) untrack(scheduleBibliography);
  });

  // Draw the pending changes again when the selection or the viewer changes.
  // This effect is not inside a panel's markup, so a throw from the drawing
  // is caught here: the marks stay as they were rather than the editor going.
  $effect(() => {
    void selectedChange;
    void me;
    if (!showing) return;
    try {
      drawChanges();
    } catch (error) {
      report(error, "tracked changes");
    }
  });

  // Turning the Authors view on or off, or isolating one author, redraws the
  // marks at once: the reader is waiting on the answer, so the pause that
  // document changes take does not apply. A pending timer belongs to the old
  // `authorship`, so it is dropped first.
  $effect(() => {
    void authorship;
    if (showing) {
      clearTimeout(authorshipTimer);
      untrack(() => drawAuthorship());
    }
  });

  // `:w` and `:q` run through the WeakMap rather than closing over this
  // component, so it is kept current with whichever callbacks the reader
  // passed in this render.
  $effect(() => {
    if (view) viewCallbacks.set(view, { onsave, onquit });
  });

  // Flipping the menu item reconfigures the live view in place; a state
  // rebuilt from scratch would drop the caret, the scroll position and the
  // undo history.
  $effect(() => {
    void keys;
    if (view) syncKeys(view);
  });

  // The completion, bracket and proofing switches work the same way.
  $effect(() => {
    void completion;
    void brackets;
    void latexAssist;
    void proofing;
    void dialect;
    if (view) syncFeatures(view);
  });

  // So does the check, and turning it back on redraws the last render's marks
  // while turning it off clears them. Only this switch redraws: the marks on
  // screen have moved with every edit since the render, and drawing them again
  // from the compiler's lines would put them back where the text used to be.
  $effect(() => {
    void check;
    if (view) syncFeatures(view);
    if (view || (useProseMirror && pmPane)) untrack(() => setDiagnostics(all));
  });

  // The search marks follow the panel's query.
  $effect(() => {
    void searchQuery;
    if (view) untrack(() => syncSearch(view));
  });

  // typst-syntax.wasm loads after the first paint. The Typst files were seen
  // without a tree until now, so the index reads them again. The spellcheck
  // and Harper plugins rescan on their own, and the reader follows the load
  // itself for the outline.
  $effect(() => onTypstSyntax(() => {
    liveIndex.invalidate((path) => path.endsWith(".typ"));
    indexDirty = true;
    refreshIndex();
  }));
  // The same for org.wasm and the Org files.
  $effect(() => onOrgSyntax(() => {
    liveIndex.invalidate((path) => path.endsWith(".org"));
    indexDirty = true;
    refreshIndex();
  }));
  // Switching the preview's entry changes the macros of the open file; refresh the mounted editor, which keeps its document.
  let entrySeen = untrack(() => entry);
  $effect(() => {
    const current = entry;
    if (current === entrySeen) return;
    entrySeen = current;
    for (const refresh of projectRefreshers) refresh();
  });

</script>

{#if useProseMirror && fileTarget}
  {#key fileTarget}
    {@const boundTarget = fileTarget}
    <ProseMirrorPane
      bind:this={pmPane}
      isActive={(paneToken) => pmPane?.mountToken() === paneToken
        && boundTarget.ownsPane(pmPane)}
      format={documentFormat(boundTarget.path)}
      spellcheck={proofing !== "off"
        && !usesHarper(proofing, documentFormat(boundTarget.path), () => boundTarget.getEditSnapshot()?.source ?? "")}
      proofing={proofing === "harper" && usesHarper(proofing, documentFormat(boundTarget.path), () => boundTarget.getEditSnapshot()?.source ?? "") ? "harper" : "off"} {dialect}
      project={() => visualEditorProject(boundTarget.path)}
      subscribeProject={(refresh) => subscribeVisualProject(refresh, boundTarget.id)}
      bibliography={bibliographyEntries()}
      {keys}
      review={pmReview}
      {quartoResults}
      resolved={previewRefs ? previewRefs(boundTarget.path) : null}
      {resultsFiles}
      recoveryDraft={pmRecovery ?? null}
      onCaret={() => oncaret?.()}
      binding={boundTarget}
      onEditInSource={onEditInSource}
      canEditInSource={Boolean(onEditInSource) && !tracked && !suggestOnly}
      {onvisual}
      onCompilerVisualUnavailable={() => { compilerVisualUnavailableFor = boundTarget; }}
      peers={remoteVisualPeers}
      onPresence={visualSelectionChanged}
    />
  {/key}
{/if}
{#if !useProseMirror && (compilerVisualUnavailable || (editorToolbar && view && onvisual))}
  <div class="source-toolbar">
    {#if editorToolbar && view && onvisual}
      <FormattingToolbar onvisual={enabled => {
        if (enabled) compilerVisualUnavailableFor = null;
        onvisual(enabled);
      }} />
    {/if}
    {#if compilerVisualUnavailable}
      <p class="compiler-visual-warning" role="status">{m.editor_quarto_visual_unavailable()}</p>
    {/if}
  </div>
{/if}
<div class="editorhost" bind:this={host} style:display={useProseMirror ? "none" : undefined}></div>
{#if !useProseMirror && fileTarget && pmRecovery}
  <details open role="alert" style="position:fixed;right:1rem;bottom:1rem;z-index:30;width:min(32rem,calc(100vw - 2rem));padding:.6rem .8rem;border:1px solid var(--color-border);border-radius:.5rem;background:var(--color-raised);color:var(--color-text);box-shadow:0 8px 24px color-mix(in srgb,var(--color-text) 16%,transparent)">
    <summary>{pmRecovery.draft != null
      ? pmRecovery.stale ? m.pm_dialog_draft_stale() : m.pm_dialog_draft_recovered()
      : pmRecovery.kind === "composition" ? m.pm_composition_conflict()
      : pmRecovery.reason === "source-changed" ? m.pm_source_outdated() : m.pm_source_invalid()}</summary>
    <textarea readonly aria-label={m.pm_source()} value={pmRecovery.draft ?? pmRecovery.source} style="display:block;width:100%;max-height:10rem;margin-top:.45rem;padding:.4rem;resize:vertical;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:.8rem/1.4 ui-monospace,monospace"></textarea>
    <button type="button" onclick={() => fileTarget.onRecovery(fileTarget.id, null)}>{m.pm_discard()}</button>
  </details>
{/if}

<!-- A pending change is painted by `.change-added`, `.change-removed` and
     `.change-selected` in `styles/librepaper.css`, beside the rest of the
     review. -->

<style>
  .compiler-visual-warning {
    margin: 0;
    padding: .4rem .75rem;
    color: var(--color-text-secondary);
    font-size: var(--panel-meta-size);
  }
</style>
