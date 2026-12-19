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

  /** @type {StateField<ReturnType<typeof import("../lib/edit-history.js").createEditHistory> | undefined>} */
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
    openLintPanel,
  } from "@codemirror/lint";
  import { supportsFormat } from "../lib/prosemirror-v2/formats.js";
  import { createEditHistory } from "../lib/edit-history.js";
  import { LoroExtensions } from "../../vendor/loro-codemirror/index.ts";
  import { ephemeralEffect, ephemeralStateField } from "../../vendor/loro-codemirror/ephemeral.ts";
  import { visualPeers, publishVisualSelection, localCursorUser } from "../lib/visual-presence.js";
  import { selectionSnapshot, sameVisualSelection } from "../lib/editor-selection.js";
  import { undoManagerField, undo as undoCommand, redo as redoCommand } from "../lib/loro-undo.js";
  import { LoroText } from "loro-crdt";

  import { sourceFormat, sourceLanguage } from "../lib/source-language.js";
  import { latexAssist as latexAssistExtensions } from "../lib/latex-language/index.js";
  import { onOrgSyntax, onTypstSyntax } from "../lib/source-trees.js";
  import { emphasisCommand } from "../lib/emphasis.js";
  import { canHeading, canLink, canList, headingEdit, linkEdit, listEdit } from "../lib/editing-shortcuts.js";
  import { ORG_COMMANDS } from "../lib/org-editing.js";
  import { pasteText } from "../lib/paste-html.js";
  import { pastesPlainAt } from "../lib/paste-context.js";
  import { sourceHighlighting } from "../lib/source-highlight.js";
  import { analyzeBibliography } from "../lib/bibliography-engine.js";
  import { cslText, cslToBibtex, cslYear, fetchDoi, normaliseDoi } from "../lib/doi.js";
  import { bibliographyCache, bibliographyTargets, bibliographyCacheKey, bibliographyCompletion, bibliographyNeedsAnalysis, citationContext, planDoiImport, planZoteroImport, selectedBibliographyFiles } from "../lib/bibliography.js";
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
  import { CHANGES, PRUNE_ORIGIN, resolveFile, resolveFileCached, trackedSplices, untrackedSplices, prune } from "../lib/track-changes.js";
  import { DIRECTORY_ORIGIN } from "../lib/project-session.js";
  import { ANCHORS_ORIGIN, fragmentRangesFor } from "../lib/anchors.js";
  import { captureBoundTracking, commitBoundAnchors, commitBoundTracking, planSourceEdits, readEditSnapshot, submitEditBatch, submitEditTransaction } from "../lib/edit-transactions.js";
  import { visualChangeSet } from "../lib/visual-changes.js";
  import { projectDirectory, projectPaths } from "../lib/projection.js";
  import { openingFile } from "../lib/opening.js";
  import { toLf, healLineEndings, LINE_ENDINGS_ORIGIN } from "../lib/line-endings.js";
  import { attachEditorZoom } from "../lib/editor-zoom.js";
  import { start as startEditorType, onFont, onLineHeight, size, setSize, DEFAULT_SIZE } from "../lib/editor-type.js";
  import { snippetTemplate } from "../lib/snippet-template.js";
  import { FLASH_MS, flashPresence, presenceFlash } from "../lib/presence-flash.js";
  import { LANDING_FLASH_MS, flashLanding, landingFlash } from "../lib/landing-flash.js";
  import { formatOf as documentFormat } from "../lib/formats.js";
  import { spellcheckExtension } from "../lib/spellcheck/extension.js";
  import { harperExtension } from "../lib/harper/extension.js";
  import { harperAvailable } from "../lib/harper/client.js";
  import { isEnglishDocument } from "../lib/harper/language.js";
  import { untrack, tick } from "svelte";
  import { hasFoldLayer, toggleAllFolds } from "../lib/visual/folds.js";
  import "../lib/visual-markup/markup.css";
  import { applyFormat, formatState } from "../lib/visual-markup/formatting.js";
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
    visual = false, cleanView = false, oncleanview = undefined, imageUrl = null,
    // (digests) => Promise of path -> bytes, for formats that compile figures in the paper view (or null).
    figureBytes = null,
    // { query, caseSensitive, wholeWord, regex } | null: the search whose matches are marked.
    searchQuery = null,
    // A getter for the files of the last run (or null); figures that are not project files are drawn from them.
    resultsFiles = null,
    // A getter from a file's path to the saved Quarto results of its last run, or null.
    quartoResults = null,
    // Names which run those files are of; when it changes, figure widgets draw again.
    resultsRevision = "",
    analyze = analyzeBibliography,
    onchange, oncaret, onfilechange, onbibliography, onsave, onquit, oncomment, onchangeselect, onEditInSource = null,
    // Called with the caret's formatting (formatState) while visual mode is on.
    onformatstate,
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
  let localCleanView = $state(false);
  const effectiveCleanView = $derived(oncleanview ? cleanView : localCleanView);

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

  /// Takes each local, user transaction as a tracked change while tracking is
  /// on. The sync binding sits between the two plugins returned here, and
  /// neither of them writes text.
  ///
  /// Loro delivers subscription events synchronously inside `doc.commit()`.
  /// A list cached from those events would already be re-resolved against the
  /// edited text by the time a plugin behind the binding runs, so the records
  /// are read from the document at the point they are needed.
  ///
  /// `before` runs ahead of the binding and reads the records while the text
  /// is still as it was. `after` runs behind the binding. It plans against
  /// that snapshot, in the coordinates of each transaction's start state,
  /// writes the records, prunes and commits.
  ///
  /// `after` has the lowest precedence. Vim's undo boundary plugin also has
  /// the lowest precedence, and it sits earlier in the extensions. It restores
  /// Loro's merge interval right after the binding commits the first edit of
  /// a Vim command. The records committed here then join that edit's undo step
  /// instead of making their own.
  ///
  /// A transaction carrying the binding's annotation is its own write or an
  /// undo, and is already in the document.
  ///
  /// Every local edit, tracked or not, also prunes: an untracked edit can
  /// delete the character a pending change's cursor is attached to, and the
  /// prune rewrites that cursor against live text while the history that
  /// locates it is still there.
  ///
  /// While tracking is off, an edit is still planned, untracked. It records
  /// nothing and changes no text, but pending spans shrink, move or split
  /// around it, and the gaps it collapses merge in order. With no records in
  /// the document, nothing is planned.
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
      const doc = session?.doc;
      if (!doc || !doc.getMap(CHANGES).size) return;
      prune(doc);
      // Under its own origin, so undo leaves the tidying out (see the
      // UndoManager below) and the view does not reconcile for it.
      doc.commit({ origin: PRUNE_ORIGIN });
    };
    pruneIdle = typeof globalThis.requestIdleCallback === "function"
      ? { idle: globalThis.requestIdleCallback(run, { timeout: 5000 }) }
      : { timer: setTimeout(run, 0) };
  }
  function cancelIdlePrune() {
    clearTimeout(pruneTimer);
    pruneTimer = null;
    pruneWaitingSince = 0;
    if (pruneIdle?.idle !== undefined) globalThis.cancelIdleCallback?.(pruneIdle.idle);
    if (pruneIdle?.timer !== undefined) clearTimeout(pruneIdle.timer);
    pruneIdle = null;
  }

  // A binding-annotated transaction is already in Loro. Preserve its place
  // in mixed updates so the core can keep the established tracking fast path.
  function recordsEdits(transaction) {
    return transaction.annotation(loroSyncAnnotation) === undefined;
  }

  function boundEditBatches(update) {
    return update.transactions.filter(transaction => transaction.docChanged).map(transaction => {
      if (!recordsEdits(transaction)) return { edits: null };
      const edits = [];
      transaction.changes.iterChanges((from, to, fromB, toB, insert) => {
        edits.push({ from, to, insert: insert.sliceString(0, insert.length, "\n") });
      });
      return { edits, before: () => transaction.startState.doc.toString() };
    });
  }

  function trackChanges(fileId, history) {
    let snapshot;
    let created = [];
    const isLocal = update => update.docChanged && update.transactions.some(transaction => transaction.docChanged && recordsEdits(transaction));
    const before = ViewPlugin.define(() => {
      const doc = session.doc;
      return {
        update(update) {
          if (!isLocal(update)) return;
          history.beforeLocalEdit();
          snapshot = captureBoundTracking(doc, fileId);
        },
      };
    });
    const after = Prec.lowest(ViewPlugin.define(() => {
      const doc = session.doc;
      return {
        update(update) {
          if (!isLocal(update)) return;
          history.afterLocalEdit();
          created = commitBoundTracking({ doc, fileId, snapshot, readBatches: () => boundEditBatches(update),
            tracked, me, schedulePrune: scheduleIdlePrune });
          snapshot = null;
        },
      };
    }));
    return { before, after, created: () => created };
  }

  // Anchor following runs behind tracking so it can attach to new fragments.
  // The index loads here while the view and the document agree. It follows
  // imports and undo itself and the Reader handles Changes panel decisions.
  function anchorsPlugin(fileId, createdFragments) {
    return Prec.lowest(ViewPlugin.define(() => {
      session.anchors.load(fileId);
      return {
        update(update) {
          if (!update.docChanged || !update.transactions.some(recordsEdits)) return;
          viewEdited = true;
          const { doc, anchors, anchorMemory } = session;
          commitBoundAnchors({ doc, fileId, anchors, anchorMemory, batches: boundEditBatches(update),
            createdFragments: createdFragments() });
        },
      };
    }));
  }

  // Raw, because the result is replaced and never changed in place. As deep
  // state, the assignment would store a proxy of it, which is never `===` to
  // the cached result, so the cache-hit check in refreshBibliography would
  // always fail.
  let parsedBibliography = $state.raw(null);
  const insertTargets = new Map();
  const textRevisions = new Map();
  // Every cached file state uses the history of this editor's session.
  let editHistory = null;

  /// Writes a file that is not on screen, and records the edit in the anchor
  /// index, which only sees the file on screen through its plugin. The text is
  /// committed before the records are written, so the commit that carries the
  /// text keeps its origin and stays in the undo history.
  function writeText(fileId, text, from, to, insert) {
    writeTexts(fileId, text, [{ from, to, insert }]);
  }

  /// Writes several edits to a file that is not on screen, in one pass: one
  /// read of the text, one commit of the splices and one anchor record. `edits`
  /// are { from, to, insert } in the coordinates of `text`, not overlapping, in
  /// any order. The splices run from the end of the file back, so each offset
  /// is still valid when it is used. The anchor index takes the edits in
  /// ascending order, as its Edit contract requires.
  function writeTexts(fileId, text, edits) {
    const doc = session.doc;
    const ascending = edits.map(({ from, to, insert }) => ({ from, to, insert: toLf(insert) })).sort((a, b) => a.from - b.from);
    const before = text.toString();
    session.anchors.get(fileId);
    const known = new Set(doc.getMap(CHANGES).size ? resolveFile(doc, fileId).gaps.flatMap((gap) => gap.fragments.map((f) => f.id)) : []);
    if (tracked) trackedSplices(doc, fileId, ascending, me);
    else untrackedSplices(doc, fileId, ascending);
    doc.commit();
    let fragments = [];
    if (ascending.some((edit) => edit.to > edit.from) && doc.getMap(CHANGES).size) {
      const created = resolveFile(doc, fileId).gaps.flatMap((gap) => gap.fragments.filter((f) => !known.has(f.id)).map((f) => ({ id: f.id, text: f.text, at: gap.at })));
      fragments = fragmentRangesFor(before, ascending, created);
    }
    session.anchors.record([{ fileId, edits: ascending, fragments }], session.anchorMemory);
    doc.commit({ origin: ANCHORS_ORIGIN });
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
  function formatOf(path) {
    const lower = String(path || "").toLowerCase();
    if (lower.endsWith(".typ")) return "typst";
    if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".qmd")) return "markdown";
    if (lower.endsWith(".tex") || lower.endsWith(".ltx")) return "latex";
    if (lower.endsWith(".org")) return "org";
    return "";
  }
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
      const byPath = new Map();
      for (const edit of edits) {
        if (!byPath.has(edit.path)) byPath.set(edit.path, []);
        byPath.get(edit.path).push(edit);
      }
      const here = pathOfDoc(session.doc, showing);
      for (const [path, list] of byPath) {
        const id = textIdForPath(session.doc, path);
        if (!id) continue;
        if (path === here && view) {
          view.dispatch({
            changes: list.map(({ from, to, insert }) => ({ from, to, insert })),
            userEvent: "input.rename",
            scrollIntoView: true,
          });
          continue;
        }
        const text = getTextFromDoc(id);
        if (!text) continue;
        for (const { from, to, insert } of [...list].sort((a, b) => b.from - a.from)) writeText(id, text, from, to, insert);
      }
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

  function bibliographyImportTarget(doc, activeFile, activePath) {
    const tree = treeForDoc(doc);
    // Register in the preview's file when it shares the citing file's format.
    const entryId = entry && formatOf(entry) === formatOf(activePath) ? textIdForPath(doc, entry) : "";
    const regPath = entryId ? entry : activePath;
    const regId = entryId || activeFile;
    const reg = getTextFromDoc(regId);
    return { regId, reg, target: {
      source: reg?.toString() || "", targetPath: regPath, texts: tree.texts,
      format: formatOf(regPath), chapterPath: activePath,
      chapterText: getTextFromDoc(activeFile)?.toString() || "",
      entryPath: entry || "", entryText: (entry && tree.texts[entry]) || "",
    } };
  }

  function writeSourceBibliographyImport(doc, activeFile, activePath, makePlan) {
    const { regId, reg, target } = bibliographyImportTarget(doc, activeFile, activePath);
    const plan = makePlan(target);
    const bibId = textIdForPath(doc, plan.path);
    const bib = bibId ? getTextFromDoc(bibId) : null;
    if (bib) {
      if (plan.addition) {
        const end = bib.toString().length;
        writeText(bibId, bib, end, end, plan.addition);
      }
    } else addTextToDoc(doc, plan.path, plan.bibtex);
    if (plan.registration && reg && regId !== activeFile) {
      writeText(regId, reg, plan.registration.from, plan.registration.to, plan.registration.insert);
    }
    registerImport(plan, regId, activeFile);
    return plan.key;
  }

  function writeVisualBibliographyImports(doc, activeFile, activePath, makePlans) {
    if (!makePlans.length) return [];
    const { regId, target } = bibliographyImportTarget(doc, activeFile, activePath);
    const texts = { ...target.texts };
    const keys = [];
    const bibliographies = new Set();
    let source = target.source;
    let registration;
    let registrationCount = 0;
    for (const makePlan of makePlans) {
      const plan = makePlan({ ...target, texts, source,
        chapterText: activeFile === regId ? source : target.chapterText,
        entryText: target.entryPath === target.targetPath ? source : target.entryText,
      });
      keys.push(plan.key);
      bibliographies.add(plan.path);
      // Existing files preserve their trailing whitespace, as the Source append does.
      texts[plan.path] = plan.create ? toLf(plan.bibtex) : texts[plan.path] + toLf(plan.addition);
      if (plan.registration) {
        const { from, to, insert } = plan.registration;
        source = source.slice(0, from) + toLf(insert) + source.slice(to);
        registration = plan.registration;
        registrationCount++;
      }
    }
    if (registrationCount > 1) registration = textChange(target.source, source);
    const edits = new Map();
    if (registration) edits.set(regId, [registration]);
    const creations = new Map();
    for (const path of bibliographies) {
      const bibId = textIdForPath(doc, path);
      if (!bibId) {
        creations.set(path, texts[path]);
        continue;
      }
      const original = target.texts[path];
      if (texts[path] === original) continue;
      const end = original.length;
      edits.set(bibId, [...(edits.get(bibId) ?? []), { from: end, to: end, insert: texts[path].slice(end) }]);
    }
    const bias = registration && regId === activeFile ? (registration.from === 0 ? 1 : -1) : null;
    if (!applyVisualExternalEdits(edits, bias)) throw new Error(m.project_session_file_changed());
    for (const [path, bibtex] of creations) addTextToDoc(doc, path, bibtex);
    return keys;
  }

  /// The .bib files the Insert > Citation dialog can import into: { files, declared }. No files when no editable file is showing.
  export function bibliographyImportTargets() {
    if (!editable || !session || !showing || (!useProseMirror && !view)) return { files: [], declared: false };
    const { target } = bibliographyImportTarget(session.doc, showing, pathOfDoc(session.doc, showing));
    try { return bibliographyTargets(target); }
    catch { return { files: [], declared: false }; }
  }

  function writeBibliographyImports(doc, activeFile, activePath, makePlans) {
    let keys;
    try {
      if (useProseMirror) keys = writeVisualBibliographyImports(doc, activeFile, activePath, makePlans);
      else {
        keys = makePlans.map(makePlan => writeSourceBibliographyImport(doc, activeFile, activePath, makePlan));
        if (tracked) prune(doc);
        doc.commit();
      }
    } catch (error) {
      if (error?.code === "bibliography_not_bibtex") throw new Error(m.editor_bibliography_not_bibtex());
      throw error;
    }
    scheduleBibliography();
    return keys;
  }

  /// Imports several Zotero items for the Insert > Citation dialog. Errors throw to the caller. It returns the citation key of each item, in order.
  export async function importZoteroItems(items, bibPath) {
    if (!editable || !session || !showing || (!useProseMirror && !view)) throw new Error(m.editor_zotero_needs_file());
    const activeSession = session, doc = session.doc, activeFile = showing, activePath = pathOfDoc(doc, showing);
    const fetchedItems = await Promise.all(items.map((item) => zoteroItem(item.zotero_item)));
    if (session !== activeSession || session.doc !== doc || showing !== activeFile || pathOfDoc(doc, activeFile) !== activePath || !editable) {
      throw new Error(m.editor_zotero_changed());
    }
    return writeBibliographyImports(doc, activeFile, activePath, fetchedItems.map((fetched, index) => (target) => planZoteroImport({
      ...target, bibPath, item: { ...fetched, zotero_item: items[index].zotero_item },
    })));
  }

  // Source imports dispatch the active registration through CodeMirror.
  // A caret where frontmatter is inserted at the top moves past it, so the citation lands in the body.
  // A caret where a bibliography is inserted lower down stays before it.
  function registerImport(plan, regId, activeFile) {
    if (!useProseMirror && plan.registration && regId === activeFile) {
      const changes = view.state.changes(plan.registration);
      view.dispatch({ changes, selection: view.state.selection.map(changes, plan.registration.from === 0 ? 1 : -1) });
    }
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
  export async function importDoiEntries(entries, bibPath) {
    if (!editable || !session || !showing || (!useProseMirror && !view)) throw new Error(m.editor_doi_needs_file());
    const doc = session.doc, activeFile = showing, activePath = pathOfDoc(doc, showing);
    return writeBibliographyImports(doc, activeFile, activePath, entries.map((doiEntry) => (target) =>
      planDoiImport({ ...target, bibPath, entry: doiEntry })));
  }

  let host = $state(null);
  /** @type {any} */
  let pmTarget = $state.raw(null);
  let pmPane = $state.raw(null);
  let remoteVisualPeers = $state.raw([]);
  function visualSelectionChanged(selection, paneToken) {
    if (!pmTarget || !pmPane || pmPane.mountToken() !== paneToken || pmTarget.id !== showing ||
        pmTarget.owner !== session?.doc || pmPane.mountedFile() !== pmTarget.id || !session?.ephemeral) return;
    const owner = pmTarget.owner, id = pmTarget.id;
    const text = session.textOf(id);
    if (!text) return;
    const user = localCursorUser(session.localPresence?.());
    if (selection && (selection.file !== id || selection.from < 0 || selection.to < selection.from || selection.to > text.length)) return;
    if (selection && text.id === pmTarget.editFile.containerId) pmTarget.lastCaret = selection.head;
    publishVisualSelection(owner, text, session.ephemeral, selection, user);
  }
  const pmRecoveryByDocument = new WeakMap();
  let pmRecoveryRevision = $state(0);
  const pmRecoveryByFile = $derived.by(() => {
    void pmRecoveryRevision;
    return pmTarget?.owner ? pmRecoveryByDocument.get(pmTarget.owner) ?? {} : {};
  });
  let sourceSelection = null;
  // Carry the field effects to Source alongside the Visual selection handoff.
  /** @type {{target: any, source: string, revision: number, effects: Transaction["effects"]} | null} */
  let visualSnippet = null;
  function makePMTarget(owner, id, path) {
    const ownerSession = session;
    const textId = getTextFromDoc(id)?.id;
    const isCurrent = () => ownerSession === session && owner === session?.doc &&
      id === showing && target === pmTarget && getTextFromDoc(id)?.id === textId;
    const getEditSnapshot = () => isCurrent() ? readEditSnapshot(owner, id, pathOfDoc(owner, id), selectionRevision) : null;
    const getVisualHistory = () => isCurrent() ? editHistory : null;
    const target = { owner, id, path,
      editFile: { doc: owner, fileId: id, containerId: textId },
      getEditSnapshot,
      getVisualHistory,
      readSourceSelection(source) {
        if (!isCurrent()) return undefined;
        const state = states.get(owner)?.get(id);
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
        if (!isCurrent() || !useProseMirror || !editable) return null;
        const history = getVisualHistory();
        const result = withVisualUndoSelection(history, [plan], () => submitEditTransaction(plan, {
          readSnapshot: getEditSnapshot,
          history,
          anchors: session.anchors, anchorMemory: session.anchorMemory,
          tracked, me, schedulePrune: scheduleIdlePrune,
          onTextCommit: () => history?.onVimLocalEdit(),
        }));
        return result.accepted ? result.snapshots[0] : null;
      },
      // Teardown may report a draft after the next document became active.
      onRecovery: (fileId, recovery) => updatePMRecovery(owner, fileId, recovery),
    };
    return target;
  }
  const pmReview = $derived({
    comments: pmReviewComments,
    authors: pmReviewAuthors,
    changes: { ...pmReviewChanges, me, selected: selectedChange },
    clean: effectiveCleanView,
    tracked: tracked || suggestOnly,
    selectedChange,
    annotating,
    onComment: (id) => oncomment?.(id),
    onChangeSelect: (id) => onchangeselect?.(id),
    onAnnotate: (which) => onannotate?.(which, selection()),
    onToggleClean: (value) => {
      if (oncleanview) oncleanview(Boolean(value));
      else localCleanView = Boolean(value);
    },
  });
  function updatePMRecovery(owner, id, recovery) {
    if (!owner || !id) return;
    const next = { ...pmRecoveryByDocument.get(owner) };
    if (recovery) next[id] = recovery;
    else delete next[id];
    if (Object.keys(next).length) pmRecoveryByDocument.set(owner, next);
    else pmRecoveryByDocument.delete(owner);
    pmRecoveryRevision++;
  }
  const useProseMirror = $derived(visual && editable && pmTarget && supportsFormat(documentFormat(pmTarget.path)));

  $effect(() => {
    const activeSession = session;
    const target = useProseMirror ? pmTarget : null;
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
  // A CodeMirror state owns a Loro binding and undo field. File ids are only
  // unique inside a document, and a session swap brings a new document, so
  // cache states under their owning LoroDoc as well as the file id.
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
    // With the check off nothing is drawn in the source, and the reader's list
    // of messages is unchanged. A live preview compiles on every keystroke and
    // mostly says the same again, so a list the view already shows is not sent:
    // rebuilding the lint state redraws the gutter.
    if (!view) return;
    const drawn = untrack(() => check) ? shown : [];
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
    const move = () => {
      if (showing === id && pmPane?.mountedFile() === id) pmPane.selectSource(from, to, focus, flash);
    };
    if (pmPane?.mountedFile() === id) move();
    else void tick().then(move);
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

  /// Replaces ranges in one file for the Search panel. `edits` are
  /// { from, to, insert } in that file's current text and do not overlap.
  /// Visual replacements use the same batch writer as other Visual commands.
  /// Source replacements dispatch to the active view or write directly to offscreen text.
  export function replaceIn(id, edits) {
    if (!editable || !session || !id || !edits?.length) return false;
    if (useProseMirror) return applyVisualExternalEdits(new Map([[id, edits]]), null, { allowLoadingPane: true });
    if (!view) return false;
    // CodeMirror changes all refer to the document as it was, and out-of-order
    // specs are composed one by one, which is quadratic. So ascending.
    const sorted = [...edits].sort((a, b) => a.from - b.from);
    if (id === showing) {
      view.dispatch({ changes: sorted.map(({ from, to, insert }) => ({ from, to, insert })) });
      return true;
    }
    const text = session.textOf(id);
    if (!text) return false;
    writeTexts(id, text, sorted);
    // As importDoiEntries does: prune drops the records of files that are gone,
    // empty records that have stayed empty, and stale cursors that have stayed
    // stale. The edits above can leave such records behind.
    if (tracked) prune(session.doc);
    session.doc.commit();
    return true;
  }

  /// The panel CodeMirror provides, for the document with nine errors. The
  /// badge is the whole of it for the common case, which is one.
  export function showDiagnosticPanel() {
    if (view) openLintPanel(view);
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

  // Invalidate open dialogs when a surface is replaced, even on a return
  // to the same file. Remote edits still resolve Source targets by cursor.
  let selectionRevision = 0;
  let selectionMount = Symbol();

  export function activeSelection() {
    if (!showing || !session) return null;
    const textBinding = getTextFromDoc(showing)?.id ?? showing;
    if (useProseMirror) {
      if (!pmPane || pmPane.mountedFile() !== showing) return null;
      const place = pmPane?.getSourceSelection();
      if (!place) return null;
      if (!Number.isInteger(place.anchor) || !Number.isInteger(place.head)) return null;
      const source = getTextFromDoc(showing)?.toString();
      if (source == null || pmPane.getSource() !== source || place.revision !== selectionRevision) return null;
      return selectionSnapshot({ file: place.file || showing, textBinding, mountToken: selectionMount, surfaceToken: pmPane.mountToken(),
        revision: selectionRevision, ranges: [{ anchor: place.anchor, head: place.head }] });
    }
    if (!view) return null;
    const selection = view.state.selection;
    return selectionSnapshot({ file: showing, textBinding, mountToken: selectionMount, surfaceToken: selectionMount, revision: selectionRevision,
      ranges: selection.ranges.map(({anchor, head}) => ({anchor, head})), primary: selection.mainIndex });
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
      const id = showing;
      const focusPane = () => {
        if (useProseMirror && showing === id && pmPane?.mountedFile() === id) pmPane.focus();
      };
      if (pmPane?.mountedFile() === id) focusPane();
      else void tick().then(focusPane);
      return;
    }
    view?.focus();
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
      const last = pmTarget?.owner === activeDocument && pmTarget.id === showing &&
        pmTarget.editFile.containerId === text.id ? pmTarget.lastCaret : undefined;
      const head = activeSelection()?.head ??
        last ??
        states.get(activeDocument)?.get(showing)?.selection.main.head;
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

  // Applies a formatting tool from lib/visual-markup/formatting.js to the open
  // file, in its own format, then puts the caret back in the editor. Named
  // formatSelection because `format` is the document's format prop.
  export function formatSelection(id) {
    if (editable === false) return false;
    if (useProseMirror) return visualEditPane()?.formatSelection(id) ?? false;
    if (!view) return false;
    const done = applyFormat(view, formatOf(pathOfDoc(session.doc, showing)), id);
    view.focus();
    return done;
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
    const history = editHistory;
    if (useProseMirror) {
      const pane = visualEditPane();
      if (!pane) return {};
      const mapped = activeSelection();
      const selected = Boolean(mapped && mapped.from < mapped.to);
      const maxHeading = pane.maxMenuHeading();
      return {
        undo: history?.canUndo() ?? false,
        redo: history?.canRedo() ?? false,
        cut: selected, copy: selected,
        paste: Boolean(mapped) && pasteReadable, "paste-plain": Boolean(mapped) && pasteReadable,
        "select-all": true, find: true, comment: Boolean(annotating) && selected,
        ...Object.fromEntries(Object.keys(visualFormats).map(id => [id, Boolean(mapped) &&
          (!id.startsWith("heading-") || Number(id.slice(8)) <= maxHeading)])),
      };
    }
    if (!view) return {};
    const format = formatHere();
    const selected = !view.state.selection.main.empty;
    return {
      undo: editable && (history?.canUndo() ?? false),
      redo: editable && (history?.canRedo() ?? false),
      cut: editable && selected, copy: selected,
      paste: editable && pasteReadable, "paste-plain": editable && pasteReadable, "select-all": true, find: true, replace: editable,
      "go-to-definition": true, "find-references": true, "rename-symbol": editable,
      bold: editable, italic: editable,
      link: editable && canLink(format),
      "numbered-list": editable && canList(format), "bulleted-list": editable && canList(format),
      "heading-1": editable && canHeading(format, 1), "heading-2": editable && canHeading(format, 2),
      "heading-3": editable && canHeading(format, 3), "heading-4": editable && canHeading(format, 4),
      "heading-5": editable && canHeading(format, 5), "heading-6": editable && canHeading(format, 6),
      // The Org structure commands, in an Org file only.
      ...Object.fromEntries(Object.keys(ORG_COMMANDS).map((id) => [id, editable && format === "org"])),
      // A comment is made on a selection in the source, and only where the
      // reader may comment: the same question the bar over a selection asks.
      comment: Boolean(annotating) && editable && selected,
      "tab-focus": Boolean(view),
      // The source of every fold in the visual layer, shown or folded again.
      "visual-show-source": Boolean(view) && hasFoldLayer(view.state),
    };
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
  async function readClipboard(type = null) {
    let items;
    try {
      items = await navigator.clipboard.read();
    } catch {
      return { html: "", text: await navigator.clipboard.readText() };
    }
    const item = items.find(entry => entry.types.includes("text/html")) ??
      (type && items.find(entry => entry.types.includes("text/plain")));
    if (!item) return { html: "", text: await navigator.clipboard.readText() };
    const html = item.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
    const text = item.types.includes("text/plain") ? await (await item.getType("text/plain")).text() : "";
    const token = type && item.types.includes(type) ? await (await item.getType(type)).text() : "";
    return { html, text, token };
  }

  async function writeVisualClipboard(type, { text, token }) {
    if (token && typeof ClipboardItem === "function" && navigator.clipboard.write) {
      try {
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          [type]: new Blob([token], { type: type.slice(4) }),
        })]);
        return;
      } catch { /* Fall back to plain clipboard data. */ }
    }
    await navigator.clipboard.writeText(text);
  }

  async function editVisualCommand(command) {
    const pane = visualEditPane();
    if (!pane) return;
    if (command === "find") return pane.openSearch();
    pane.focus();
    if (command === "comment") return onannotate?.("comment", selection());
    if (command === "undo" || command === "redo" || command === "select-all" || Object.hasOwn(visualFormats, command)) {
      return pane.runCommand(visualFormats[command] ?? command);
    }
    const target = pane.captureClipboardTarget();
    if (!target) return;
    const mount = selectionMount, revision = selectionRevision;
    const current = () => visualEditPane() === pane && mount === selectionMount && revision === selectionRevision && target.isCurrent();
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
        clip = command === "paste" ? await readClipboard(target.type) : { html: "", text: await navigator.clipboard.readText() };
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
    const mount = selectionMount;
    const current = () => view === target && target.state === state && mount === selectionMount && editable && !useProseMirror;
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
    else if (command === "visual-show-source") toggleAllFolds(target);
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
    const binding = pmTarget?.editFile;
    if (!binding || binding.doc !== session?.doc || binding.fileId !== showing ||
        binding.containerId !== text.id || pmPane?.mountedFile() !== showing) return false;
    return pmPane.isReady() ? pmPane.getSource() === text.toString() : allowLoadingPane;
  }

  // Capture the target using Loro cursors. Unlike raw CodeMirror offsets, these
  // survive edits made by collaborators while an Insert dialog is open. The
  // session and file identity are retained so a late dialog result cannot
  // write into a different document.
  export function captureInsertTarget() {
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
      selectionIdentity: snapshot && { mountToken: snapshot.mountToken, surfaceToken: snapshot.surfaceToken, textBinding: snapshot.textBinding, revision: snapshot.revision, anchor: snapshot.anchor, head: snapshot.head },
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
    // The stable file ID behind each path, kept beside the target rather than
    // in the context. applyInsertResult compares against it, so a path that
    // names a different file by the time the dialog applies is refused.
    const projectFiles = projectPaths(doc, rules ?? null).files;
    target.fileIds = new Map(Object.keys(tree.texts || {}).map(filePath => {
      const file = projectFiles.get(filePath);
      return [filePath, file?.kind === "text" ? file.id : ""];
    }));
    if (path) target.fileIds.set(path, showing);
    if (target.surface === "visual") {
      target.fileSnapshots = new Map();
      for (const [filePath, fileId] of target.fileIds) {
        const containerId = getTextFromDoc(fileId)?.id;
        target.fileSnapshots.set(filePath, {
          containerId,
          revision: textRevisions.get(containerId) ?? 0,
          source: filePath === path ? source : tree.texts[filePath],
        });
      }
    }
    return {
      format: insertFormat,
      path,
      text: source,
      selection: { from: target.from, to: target.to, text: target.capturedText },
      entryText,
      entryPath,
      files: Object.entries(tree.texts || {}).map(([filePath, text]) => ({ path: filePath, text: String(text ?? "") })),
      bibliography: bibliographyEntries(),
      targetId: (() => {
        const id = `insert-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        target.snapshotText = source;
        // Targets are independent. Each UI releases its own when it inserts or
        // gives up, and the cap only bounds a UI that forgets to.
        insertTargets.set(id, target);
        while (insertTargets.size > 32) insertTargets.delete(insertTargets.keys().next().value);
        return id;
      })(),
    };
  }

  export function releaseInsertContext(context) {
    if (context?.targetId) insertTargets.delete(context.targetId);
  }

  function visualBatchContext({ allowLoadingPane = false } = {}) {
    const owner = session, doc = owner?.doc, activeFile = showing, pane = pmPane, target = pmTarget;
    if (!doc || !activeFile || !editable || !useProseMirror || !pane) return null;
    const text = getTextFromDoc(activeFile);
    if (!text || !visualInsertReady(text, allowLoadingPane)) return null;
    const mountToken = pane.mountToken();
    const isCurrent = () => owner === session && doc === session?.doc && activeFile === showing &&
      target === pmTarget && pane === pmPane && mountToken === pane.mountToken() &&
      pane.mountedFile() === activeFile && useProseMirror && editable;
    const readSnapshot = (fileId) => isCurrent()
      ? readEditSnapshot(doc, fileId, pathOfDoc(doc, fileId), fileId === activeFile ? selectionRevision
        : textRevisions.get(getTextFromDoc(fileId)?.id) ?? 0)
      : null;
    return { activeFile, pane, readSnapshot };
  }

  // The Visual pane owns its caret while mounted. Save the previous selection
  // on the shared Loro step so Source can restore it if it later undoes the edit.
  /** @template T
   * @param {typeof editHistory} history
   * @param {Parameters<typeof submitEditTransaction>[0][]} plans
   * @param {() => T} submit
   * @returns {T}
   */
  function withVisualUndoSelection(history, plans, submit) {
    const manager = history?.bindingManager();
    const selection = activeSelection();
    const text = getTextFromDoc(showing);
    if (!manager || !selection || selection.file !== showing || !text ||
        selection.textBinding !== text.id || selection.from < 0 || selection.to > text.length ||
        !plans.some(plan => plan.file.doc === activeDocument && plan.file.fileId === showing &&
          plan.file.containerId === text.id && plan.baseRevision === selection.revision &&
          plan.source !== plan.baseSource)) return submit();

    const anchor = cursorAt(text, selection.anchor, 0);
    const head = cursorAt(text, selection.head, 0);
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
    const { readSnapshot } = context;
    const history = editHistory;
    const submitted = withVisualUndoSelection(history, editPlans, () => submitEditBatch(editPlans, {
      readSnapshot, selection, history,
      anchors: session.anchors, anchorMemory: session.anchorMemory,
      tracked, me, schedulePrune: scheduleIdlePrune,
      onTextCommit: () => history?.onVimLocalEdit(),
    }));
    if (submitted.committed || (submitted.accepted && editPlans.some(plan => plan.source !== plan.baseSource))) {
      history?.visualGroups.isolateNext(history.bindingManager());
    }
    if (!submitted.accepted && submitted.committed) reconcileShown();
    return submitted;
  }

  function applyVisualExternalEdits(editsByFile, selectionBias = null, options = undefined) {
    const context = visualBatchContext(options);
    if (!context) return false;
    const { activeFile, pane, readSnapshot } = context;
    const editPlans = [];
    let selection;
    for (const [fileId, edits] of editsByFile) {
      const snapshot = readSnapshot(fileId);
      if (!snapshot || edits.some(edit => !edit || !Number.isInteger(edit.from) ||
          !Number.isInteger(edit.to) || typeof edit.insert !== "string")) return false;
      const plan = planSourceEdits(snapshot, edits.map(({ from, to, insert }) => ({
        from, to, insert: toLf(insert), expected: snapshot.source.slice(from, to),
      })));
      if (!plan) return false;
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
    if (!submitted.accepted) return false;
    if (selection) pane.selectSource(selection.anchor, selection.head, false);
    return true;
  }

  function applyVisualInsert(result, capturedContext, plans, showingKey, from, to, focus) {
    const context = visualBatchContext();
    if (!context) return false;
    const target = pmTarget;
    const { pane, readSnapshot } = context;
    let insert = toLf(result.text);
    const editPlans = [];
    let insertionStart = from;
    /** @type {{anchor: number, head: number} | undefined} */
    let firstField;
    /** @type {Transaction | undefined} */
    let snippetExpansion;
    for (const [key, { file, edits }] of plans) {
      const snapshot = readSnapshot(file);
      if (!snapshot || String(snapshot.file.containerId) !== key) return false;
      const changes = edits.map(edit => ({
        ...edit,
        insert: toLf(edit.insert),
        expected: snapshot.source.slice(edit.from, edit.to),
      }));
      if (key === showingKey) {
        for (const edit of changes) {
          if (edit.to <= from) insertionStart += edit.insert.length - (edit.to - edit.from);
        }
        if (result.snippet) {
          changes.sort((a, b) => a.from - b.from || a.to - b.to);
          const setup = planSourceEdits(snapshot, changes);
          if (!setup) return false;
          const insertionEnd = insertionStart + to - from;
          // Run CodeMirror's template expansion against the source after setup.
          const state = EditorState.create({
            doc: setup.source,
            selection: { anchor: insertionStart, head: insertionEnd },
            extensions: EditorState.allowMultipleSelections.of(true),
          });
          /** @type {Transaction[]} */
          const expansions = [];
          snippet(snippetTemplate(insert))({
            state, dispatch: transaction => expansions.push(transaction),
          }, null, insertionStart, insertionEnd);
          const expansion = expansions[0];
          if (!expansion) return false;
          snippetExpansion = expansion;
          expansion.changes.iterChanges((_from, _to, _start, _end, text) => {
            insert = text.toString();
          });
          if (expansion.changes.empty) insert = "";
          const { anchor, head } = expansion.newSelection.main;
          firstField = { anchor, head };
        }
        changes.push({ from, to, insert, expected: snapshot.source.slice(from, to) });
      }
      changes.sort((a, b) => a.from - b.from || a.to - b.to);
      const plan = planSourceEdits(snapshot, changes);
      if (!plan) return false;
      editPlans.push(plan);
    }
    const offset = (value) => insertionStart + (Number.isInteger(value)
      ? toLf(result.text.slice(0, Math.max(0, value))).length
      : insert.length);
    const selection = firstField ?? { anchor: offset(result.selection?.anchor), head: offset(result.selection?.head) };
    const submitted = submitVisualBatch(context, editPlans, selection);
    if (!submitted.accepted) {
      if (submitted.committed) releaseInsertContext(capturedContext);
      return false;
    }
    const selected = pane.selectSource(selection.anchor, selection.head, focus);
    visualSnippet = selected && snippetExpansion?.effects.length
      ? { target, source: snippetExpansion.newDoc.toString(),
          revision: selectionRevision, effects: snippetExpansion.effects }
      : null;
    releaseInsertContext(capturedContext);
    return true;
  }

  // Validate every change before touching shared text. Preamble setup and the
  // snippet share the active editor's Loro transaction and undo entry.
  export function applyInsertResult(result, capturedContext = null, { focus = true } = {}) {
    if (!result || typeof result.text !== "string" || !session || !editable) return false;
    const target = insertTargets.get(capturedContext?.targetId);
    if (!target || target.session !== session || target.doc !== session.doc || target.file !== showing || pathOfDoc(target.doc, showing) !== capturedContext.path) return false;
    const loroText = getTextFromDoc(showing);
    const doc = target.doc;
    if (!loroText) return false;
    if (target.surface === "visual" && (!useProseMirror || !visualInsertReady(loroText))) return false;
    if (target.surface === "source" && (useProseMirror || !view)) return false;
    const currentSelection = activeSelection();
    if (!currentSelection || currentSelection.mountToken !== target.selectionIdentity?.mountToken ||
        currentSelection.textBinding !== target.selectionIdentity?.textBinding) return false;
    if (target.surface === "visual" && !sameVisualSelection(currentSelection, target.selectionIdentity)) return false;
    if (target.surface === "visual" && target.visualSource !== loroText.toString()) return false;

    // Resolve cursors to current positions, updating them if Loro indicates staleness.
    let fromCursor = target.fromCursor;
    let toCursor = target.toCursor;
    let fromPos = null, toPos = null;

    try {
      const fromResult = doc.getCursorPos(fromCursor);
      if (!fromResult) return false;
      if (fromResult.update) fromCursor = fromResult.update;
      fromPos = fromResult.offset;

      const toResult = doc.getCursorPos(toCursor);
      if (!toResult) return false;
      if (toResult.update) toCursor = toResult.update;
      toPos = toResult.offset;
    } catch (e) {
      return false;
    }

    // The offsets are already UTF-16, which is what CodeMirror uses.
    const from = Math.min(fromPos, toPos);
    const to = Math.max(fromPos, toPos);

    if (loroText.toString().slice(from, to) !== target.capturedText) return false;
    // One plan per file, keyed by container id rather than by the handle.
    //
    // `session.textOf` builds a fresh JS wrapper around the same LoroText on
    // every call, so `===` between two of them is false even when they are
    // the same text. Keying on the handle filed an edit to the file on screen
    // under a second key: it was left out of the transaction the view was
    // given and written straight into the document by the loop below, which
    // is the one path here that bypasses CodeMirror. The document took the
    // change and the editor never saw it -- enabling a Quarto table of
    // contents wrote the frontmatter into the file and showed none of it --
    // and the two stayed apart until something else rebuilt the state.
    const keyOf = (text) => String(text.id);
    const showingKey = keyOf(loroText);
    const plans = new Map([[showingKey, { file: showing, text: loroText, edits: [] }]]);
    const mapOffset = (offset, snapshot, current) => {
      if (snapshot === current) return offset;
      let prefix = 0, suffix = 0;
      while (prefix < snapshot.length && prefix < current.length && snapshot[prefix] === current[prefix]) prefix++;
      while (suffix < snapshot.length - prefix && suffix < current.length - prefix && snapshot[snapshot.length - suffix - 1] === current[current.length - suffix - 1]) suffix++;
      if (offset < prefix) return offset;
      if (offset > snapshot.length - suffix) return offset + current.length - snapshot.length;
      return null;
    };
    const visualBatch = target.surface === "visual";
    for (const edit of result.additionalEdits || []) {
      if (!Number.isInteger(edit?.from) || !Number.isInteger(edit?.to) || typeof edit.insert !== "string") return false;
      const path = edit.path || capturedContext.path;
      const fileId = textIdForPath(doc, path);
      // A path can name a different file by the time the dialog applies: a
      // collaborator may have renamed the file away and created another at the
      // same path. Refuse the whole insertion rather than redirect the edit.
      if (target.fileIds.get(path) !== fileId) return false;
      const fileText = getTextFromDoc(fileId);
      const snapshot = path === capturedContext.path ? capturedContext.text : capturedContext.files?.find(file => file.path === path)?.text;
      if (!fileText || typeof snapshot !== "string" || edit.from < 0 || edit.to < edit.from || edit.to > snapshot.length) return false;
      const current = fileText.toString();
      if (visualBatch) {
        const captured = target.fileSnapshots.get(path);
        if (!captured || captured.containerId !== fileText.id || captured.source !== snapshot ||
            captured.source !== current || captured.revision !== (textRevisions.get(fileText.id) ?? 0)) return false;
      }
      const editFrom = visualBatch ? edit.from : mapOffset(edit.from, snapshot, current);
      const editTo = visualBatch ? edit.to : mapOffset(edit.to, snapshot, current);
      const key = keyOf(fileText);
      if (editFrom == null || editTo == null || (key === showingKey && editFrom < to && editTo > from)) return false;
      if (!plans.has(key)) plans.set(key, { file: fileId, text: fileText, edits: [] });
      plans.get(key).edits.push({ from: editFrom, to: editTo, insert: edit.insert });
    }
    if (visualBatch) {
      return applyVisualInsert(result, capturedContext, plans, showingKey, from, to, focus);
    }
    const changes = plans.get(showingKey).edits;
    const shift = changes.filter(edit => edit.to <= from).reduce((sum, edit) => sum + edit.insert.length - (edit.to - edit.from), 0);
    // A snippet is inserted by CodeMirror's own command once the other edits
    // are in place, because only the command knows how to select its first
    // field and let Tab move to the rest. The file on screen goes through the
    // view. The other files are written and committed one edit at a time by
    // writeText, and the undo manager merges commits made within its merge
    // interval into one undo step.
    if (!result.snippet) changes.push({ from, to, insert: result.text });
    for (const plan of plans.values()) {
      plan.edits.sort((a, b) => a.from - b.from || a.to - b.to);
      for (let i = 1; i < plan.edits.length; i++) if (plan.edits[i - 1].to > plan.edits[i].from) return false;
    }
    if (result.snippet) {
      // The snippet command stretches its range to the live selection when the
      // two start together, so the selection is put on the captured range first.
      view.dispatch({ changes, selection: { anchor: from + shift, head: to + shift } });
      snippet(snippetTemplate(result.text))(view, null, from + shift, to + shift);
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    } else {
      const selection = result.selection;
      const offset = value => from + shift + Math.max(0, Math.min(result.text.length, Number.isInteger(value) ? value : result.text.length));
      const anchor = offset(selection?.anchor), head = offset(selection?.head);
      view.dispatch({ changes, selection: { anchor, head }, effects: EditorView.scrollIntoView(head) });
    }
    // Every other file the insertion touches. The one on screen went through
    // the transaction above; writing it here as well would apply it twice.
    for (const [key, plan] of plans) if (key !== showingKey) {
      for (const edit of [...plan.edits].reverse()) writeText(plan.file, plan.text, edit.from, edit.to, edit.insert);
    }
    if (tracked) prune(doc);
    doc.commit();
    releaseInsertContext(capturedContext);
    // A picker that stays open keeps the keyboard. On a phone, focusing the editor would raise the virtual keyboard.
    if (focus) view.focus();
    return true;
  }

  function healFile(id) {
    if (editable && healLineEndings(getTextFromDoc(id))) session.doc.commit({ origin: LINE_ENDINGS_ORIGIN });
  }

  /// Builds the state for one file, bound to its own LoroText.
  function stateFor(id) {
    const text = getTextFromDoc(id);
    const path = pathOfDoc(session.doc, id);
    const bound = session.doc;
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

    const tracking = trackChanges(id, history);
    const historyManager = history.bindingManager();
    return EditorState.create({
      doc: text.toString(),
      extensions: [
        EditorView.editable.of(Boolean(editable)),
        EditorView.contentAttributes.of({ "aria-label": path ? m.editor_aria_label_of({ path }) : m.common_editor(), "aria-readonly": Boolean(editable) ? "false" : "true" }),
        spellcheckCompartment.of(proofingOn(untrack(() => proofing), untrack(() => dialect), proseFormat(id), () => text.toString())),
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
        sourceLanguage(path, format),
        completionCompartment.of(completionOn(untrack(() => completion), completionProject)),
        completionExtension({
          project: completionProject,
          sources: [bibliographyCompletion({ entries: bibliographyEntries, format: () => formatOf(pathOfDoc(session.doc, showing)) })],
        }),
        // Go to definition, hover, references and rename over the project index.
        indexEditing(indexContext),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          syncMappedCommentMarks(update.state, id);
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
        // at Prec.high from inside LoroExtensions, so ours has to outrank it
        // to be the one that runs; `undoManagerField` hands it the same
        // manager the binding was given. See lib/loro-undo.js for why.
        editHistoryField.init(() => history),
        undoManagerField.init(() => historyManager),
        Prec.highest(keymap.of([
          { key: "Mod-z", run: undoCommand, preventDefault: true },
          { key: "Mod-y", mac: "Mod-Shift-z", run: redoCommand, preventDefault: true },
          { key: "Mod-Shift-z", run: redoCommand, preventDefault: true },
        ])),
        // The shared document, and everyone else's cursors in it. The editor
        // is bound to one text at a time (the one in 'showing'), and the
        // getTextFromDoc function returns that text. Multiple editors may be
        // open on different files at once; they all share the same LoroDoc.
        // Before the binding, so the records are read before the text is written.
        tracking.before,
        LoroExtensions(bound, store && { user: { name: userName, colorClassName }, ephemeral: store }, historyManager, () => text),
        // After the binding, so the text is written when this one looks.
        tracking.after,
        // After the change plugin, so the anchors follow records already written.
        anchorsPlugin(id, tracking.created),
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
          // The formatting toolbar reads the caret's markup, so it is told after every move or edit, once per frame.
          if (update.docChanged || update.selectionSet) scheduleFormat();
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
  function syncFeatures(target, id = showing) {
    if (!target) return;
    target.dispatch({
      effects: [
        completionCompartment.reconfigure(completionOn(untrack(() => completion), completionProject)),
        bracketsCompartment.reconfigure(bracketsOn(untrack(() => brackets))),
        latexAssistCompartment.reconfigure(latexAssistOn(untrack(() => latexAssist), sourceFormat(pathOfDoc(session.doc, id), format) === "latex")),
        spellcheckCompartment.reconfigure(proofingOn(untrack(() => proofing), untrack(() => dialect), proseFormat(id), () => target.state.doc.toString())),
        checkCompartment.reconfigure(checkOn(untrack(() => check), citationKeys, indexChecks)),
      ],
    });
  }

  // Cached per-file states keep their old search marks, so each show redraws them.
  function syncSearch(target) {
    target?.dispatch({ effects: searchCompartment.reconfigure(searchMarks(untrack(() => searchQuery))) });
  }

  // Tells the formatting toolbar the formatting at the caret. Only while visual mode is on.
  function reportFormat(target, path) {
    if (!visual || !onformatstate || !target) return;
    onformatstate(formatState(target, formatOf(path ?? pathOfDoc(session.doc, showing))));
  }

  // The toolbar is told once per frame, not once per transaction. Typing used
  // to recompute the file's path, the caret's markup and the toolbar on every
  // keystroke, and the toolbar only needs the state as of the next paint. The
  // frame reads the view when it runs, so a view swapped in the meantime is
  // the one reported.
  let formatFrame = 0;
  function scheduleFormat() {
    if (formatFrame) return;
    formatFrame = requestAnimationFrame(() => {
      formatFrame = 0;
      reportFormat(view);
    });
  }

  // The prose format of a file, or empty for code and data files, which spellcheck leaves alone.
  function proseFormat(id) {
    const path = pathOfDoc(session.doc, id);
    return documentFormat(path) || (!path ? format : "");
  }

  // Get the text for a file from the room's document.
  function getTextFromDoc(id) {
    const doc = session.doc;
    const text = doc?.getMap("files")?.get(id);
    return text?.kind?.() === "Text" ? text : null;
  }

  // These ask for the paths alone, without the texts: they run on every
  // keystroke, some of them inside an open transaction, where the session's
  // tree is not cached and would read every file.
  function pathOfDoc(doc, id) {
    if (!doc || !id) return "";
    for (const [path, file] of projectPaths(doc, rules ?? null).files) {
      if (file.kind === "text" && file.id === id) return path;
    }
    return "";
  }
  function textIdForPath(doc, path) {
    if (!doc || !path) return "";
    const file = projectPaths(doc, rules ?? null).files.get(path);
    return file?.kind === "text" ? file.id : "";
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
  // The project as the Typst paper view compiles in it: the same texts and
  // asset digests the preview's tree is made of, and the figure resolver.
  function paperProject(path) {
    const tree = session.doc ? treeForDoc(session.doc) : { texts: {}, digests: {} };
    const texts = {};
    for (const [file, text] of Object.entries(tree.texts)) texts[file] = String(text ?? "");
    return { main: path, texts, assets: { ...tree.digests }, assetUrl: (file) => untrack(() => imageUrl)?.(file) ?? null, figureBytes: (digests) => untrack(() => figureBytes)?.(digests) ?? Promise.resolve({}), resultsFiles: () => untrack(() => resultsFiles)?.() ?? null, quartoResults: () => untrack(() => quartoResults)?.(path) ?? null, resultsRevision: untrack(() => resultsRevision) ?? "" };
  }
  function addTextToDoc(doc, path, body = "") {
    const files = doc.getMap("files"), paths = doc.getMap("paths");
    let id = "";
    do {
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      const random = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      id = random;
    } while (files.get(id) !== undefined || paths.get(id) !== undefined);
    const text = new LoroText();
    if (body) text.insert(0, toLf(body));
    files.setContainer(id, text);
    paths.set(id, path);
    doc.commit({ origin: DIRECTORY_ORIGIN });
    return id;
  }

  /// Shows a file, keeping the state of the one being left. The view is made
  /// once and re-stated, rather than destroyed and rebuilt, so that switching
  /// files does not flash.
  /// The one replacement that turns `old` into `next`: what lies between
  /// their common prefix and their common suffix.
  function textChange(old, next) {
    let from = 0;
    while (from < old.length && from < next.length && old.charCodeAt(from) === next.charCodeAt(from)) from++;
    let oldEnd = old.length;
    let nextEnd = next.length;
    while (oldEnd > from && nextEnd > from && old.charCodeAt(oldEnd - 1) === next.charCodeAt(nextEnd - 1)) {
      oldEnd--;
      nextEnd--;
    }
    return { from, to: oldEnd, insert: next.slice(from, nextEnd) };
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
      changes: textChange(old, next),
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
    if (text && pmTarget?.owner === activeDocument && pmTarget.id === showing &&
        pmTarget.editFile.containerId === text.id && text.toString() === source) {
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
    stateMap(activeDocument).set(showing, state);
    topMap(activeDocument).set(showing, scrollPlace());
  }

  function sourceState(id) {
    const documentStates = stateMap(activeDocument);
    const state = documentStates.get(id) ?? stateFor(id);
    const next = getTextFromDoc(id).toString();
    const previous = state.doc.toString();
    let result = previous === next ? state : state.update({
      changes: textChange(previous, next),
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
    documentStates.set(id, result);
    return result;
  }

  let stopSourceScroll = null;
  function unmountSource() {
    if (!view) return;
    stopSourceScroll?.();
    stopSourceScroll = null;
    viewCallbacks.delete(view);
    drawnEmpty = null;
    view.destroy();
    view = null;
    viewEdited = false;
    const manager = editHistory?.bindingManager();
    manager?.setOnPush(null);
    manager?.setOnPop(null);
  }

  function prepareSource(focus) {
    syncKeys(view);
    syncFeatures(view);
    syncTheme(view);
    reportFormat(view);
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
    if (view || !parent || !showing || useProseMirror || !session || !getTextFromDoc(showing)) return;
    const target = new EditorView({ state: sourceState(showing), parent });
    view = target;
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
    if (pending?.target === pmTarget && pending.target.id === showing &&
        pending.source === target.state.doc.toString()) {
      // Dispatch through the mounted binding so the undo plugin records it.
      const { anchor, head } = pending.selection;
      if (snippet?.target === pmTarget && snippet.source === pending.source &&
        pmTarget.editFile.containerId === getTextFromDoc(showing)?.id &&
        snippet.revision === selectionRevision) {
        target.dispatch({ effects: snippet.effects });
      }
      target.dispatch({ selection: EditorSelection.range(anchor, head) });
    }
  }

  let focusSource = true;
  function show(id, { focus = true, announce = true } = {}) {
    if (!id || id === showing || activeDocument !== session?.doc || !getTextFromDoc(id)) return;
    cacheSource();
    sourceSelection = null;
    visualSnippet = null;
    showing = id;
    selectionMount = Symbol();
    selectionRevision = 0;
    healFile(id);
    pmTarget = makePMTarget(activeDocument, id, pathOfDoc(activeDocument, id));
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
      activeDocument = doc;
      editHistory = createEditHistory(doc, {
        ownsVisualCaret: () => Boolean(useProseMirror && pmPane?.isReady()),
        activeTextId: () => pmTarget?.editFile.containerId,
      });
      editHistory.setVisualMode(visual);
      const first = file || textIdForPath(doc, openingFile(treeForDoc(doc).texts)) || "";
      show(first, { announce: false });
      const unsubscribeMode = onMode(() => syncTheme(view));
      startEditorType();
      const unsubscribeFont = onFont(() => {
        view?.requestMeasure();
        globalThis.document?.fonts?.ready?.then(() => view?.requestMeasure());
      });
      const unsubscribeLineHeight = onLineHeight(() => view?.requestMeasure());
      const unsubscribeBibliography = activeSession.onFiles?.(scheduleBibliography);
      const unsubscribeChanges = doc.subscribe((batch) => {
        for (const event of batch.events) {
          if (event.diff.type === "text") {
            textRevisions.set(event.target, (textRevisions.get(event.target) ?? 0) + 1);
          }
        }
        untrack(() => {
          if (session !== activeSession || activeDocument !== doc || !showing) return;
          const activeTextId = pmTarget?.editFile.containerId;
          if (!batch.events.some((event) => event.target === activeTextId && event.diff.type === "text" &&
              event.diff.diff.some((delta) => delta.insert || delta.delete))) return;
          selectionRevision++;
          indexDirty = true;
          if (useProseMirror) {
            const pane = pmPane?.mountedFile() === showing ? pmPane : null;
            const before = pane?.getSource();
            const text = getTextFromDoc(showing);
            const snippet = visualSnippet;
            visualSnippet = null;
            if (text && text.id === activeTextId) {
              const after = text.toString();
              const changes = visualChangeSet(batch.events, activeTextId, before, after);
              if (changes && snippet?.target === pmTarget && snippet.source === before &&
                  snippet.revision === selectionRevision - 1) {
                visualSnippet = { target: pmTarget, source: after, revision: selectionRevision,
                  effects: StateEffect.mapEffects(snippet.effects, changes) };
              }
              const marks = changes ?? visualChangeSet(batch.events, activeTextId, null, after);
              if (marks) syncVisualCommentMarks(showing, marks);
              pane?.syncDocument(before == null ? null : changes);
            }
            onchange?.();
          }
        });
        queueMicrotask(() => {
          if (session !== activeSession || activeDocument !== doc) return;
          if (view && batch.by === "local" && batch.origin !== ANCHORS_ORIGIN && batch.origin !== PRUNE_ORIGIN) {
            if (viewEdited) viewEdited = false;
            else reconcileShown();
          }
          scheduleDraw();
          scheduleAuthorship();
        });
      });
      refreshBibliography();
      refreshIndex();
      return () => {
        bibliographyGeneration += 1;
        clearTimeout(bibliographyTimer);
        clearTimeout(indexTimer);
        clearTimeout(authorshipTimer);
        cancelIdlePrune();
        if (typeof unsubscribeBibliography === "function") unsubscribeBibliography();
        unsubscribeChanges();
        unsubscribeMode();
        unsubscribeFont();
        unsubscribeLineHeight();
        cancelAnimationFrame(formatFrame);
        formatFrame = 0;
        unmountSource();
        // Release the manager only after its CodeMirror binding is destroyed.
        editHistory?.destroy();
        insertTargets.clear();
        textRevisions.clear();
        states = new WeakMap();
        tops = new WeakMap();
        editHistory = null;
        sourceSelection = null;
        visualSnippet = null;
        focusSource = true;
        lastSeen = null;
        pmTarget = null;
        pmPane = null;
        activeDocument = null;
        showing = "";
      };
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

  $effect.pre(() => {
    const target = pmTarget;
    const activeVisual = visual;
    const ownsVisual = useProseMirror;
    untrack(() => {
      if (editHistory?.setVisualMode(activeVisual)) selectionMount = Symbol();
      if (!target || target.owner !== session?.doc) return;
      if (ownsVisual) {
        if (view) {
          focusSource = view.hasFocus;
          cacheSource();
          unmountSource();
        }
      } else if (pmPane?.mountedFile() === target.id) {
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
    const target = pmTarget;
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
    if (view) {
      syncFeatures(view);
      untrack(() => setDiagnostics(all));
    }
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

</script>

{#if useProseMirror && pmTarget}
  {#key pmTarget}
    <ProseMirrorPane bind:this={pmPane} readSourceSelection={pmTarget.readSourceSelection} restoreSourceSelection={pmTarget.restoreSourceSelection} isActive={(paneToken) => pmPane?.mountToken() === paneToken && pmTarget?.id === showing && pmTarget?.owner === session?.doc} format={documentFormat(pmTarget.path)} spellcheck={proofing !== "off" && !usesHarper(proofing, documentFormat(pmTarget.path), () => pmTarget.getEditSnapshot()?.source ?? "")} project={() => paperProject(pmTarget.path)} subscribeProject={(refresh) => watchIncludeFiles(refresh, pmTarget.id)} sourcePath={pmTarget.path} fileId={pmTarget.id} bibliography={bibliographyEntries()} keys={keys} review={pmReview} quartoResults={(path) => quartoResults?.(path) ?? null} {resultsRevision} recoveryDraft={pmRecoveryByFile[pmTarget.id] ?? null} onRecovery={pmTarget.onRecovery} onCaret={() => oncaret?.()} getVisualHistory={pmTarget.getVisualHistory} editFile={pmTarget.editFile} getEditSnapshot={pmTarget.getEditSnapshot} submitVisualEdit={pmTarget.submitVisualEdit} activeFile={() => pmTarget?.id} onEditInSource={onEditInSource} canEditInSource={Boolean(onEditInSource) && !tracked && !suggestOnly} peers={remoteVisualPeers} onPresence={visualSelectionChanged} />
  {/key}
{/if}
<div class="editorhost" bind:this={host} style:display={useProseMirror ? "none" : undefined}></div>
{#if !useProseMirror && pmTarget && pmRecoveryByFile[pmTarget.id]}
  <details open role="alert" style="position:fixed;right:1rem;bottom:1rem;z-index:30;width:min(32rem,calc(100vw - 2rem));padding:.6rem .8rem;border:1px solid var(--color-border);border-radius:.5rem;background:var(--color-raised);color:var(--color-text);box-shadow:0 8px 24px color-mix(in srgb,var(--color-text) 16%,transparent)">
    <summary>{pmRecoveryByFile[pmTarget.id].draft != null
      ? pmRecoveryByFile[pmTarget.id].stale ? m.pm_dialog_draft_stale() : m.pm_dialog_draft_recovered()
      : pmRecoveryByFile[pmTarget.id].kind === "composition" ? m.pm_composition_conflict()
      : pmRecoveryByFile[pmTarget.id].reason === "source-changed" ? m.pm_source_outdated() : m.pm_source_invalid()}</summary>
    <textarea readonly aria-label={m.pm_source()} value={pmRecoveryByFile[pmTarget.id].draft ?? pmRecoveryByFile[pmTarget.id].source} style="display:block;width:100%;max-height:10rem;margin-top:.45rem;padding:.4rem;resize:vertical;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:.8rem/1.4 ui-monospace,monospace"></textarea>
    <button type="button" onclick={() => updatePMRecovery(pmTarget.owner, pmTarget.id, null)}>{m.pm_discard()}</button>
  </details>
{/if}

<!-- A pending change is painted by `.change-added`, `.change-removed` and
     `.change-selected` in `styles/librepaper.css`, beside the rest of the
     review. -->
