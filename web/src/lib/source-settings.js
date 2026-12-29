// The settings of the Source view. Each switch in the Editor settings is a
// compartment in every open state, so a change swaps one extension in place
// and keeps the caret, the scroll position and the undo history. This module
// owns those compartments, the rule that builds each extension, and the sync
// that brings a view into line with the settings.

import { Compartment, Facet, Prec } from "@codemirror/state";
import { EditorView, ViewPlugin, keymap } from "@codemirror/view";
import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { lintGutter } from "@codemirror/lint";
import { keepCompileMarks } from "./lint-marks.js";
import { loroSyncAnnotation } from "../../vendor/loro-codemirror/sync.ts";
import { mode } from "./theme.js";
import { searchMarks } from "./search-marks.js";
import { undo as undoFn, redo as redoFn } from "./loro-undo.js";
import { latexAssist as latexAssistExtensions } from "./latex-language/index.js";
import { completionWake } from "./completion/index.js";
import { sourceFormat, sourceLanguage } from "./source-language.js";
import { formatOf as documentFormat } from "./formats.js";
import { spellcheckExtension } from "./spellcheck/extension.js";
import { harperExtension } from "./harper/extension.js";
import { harperAvailable } from "./harper/client.js";
import { isEnglishDocument } from "./harper/language.js";
import { m } from "./paraglide/messages.js";

// The keys the editor answers to: Vim's, Emacs's, or nothing extra. Whichever
// is chosen, the one compartment swaps it.
const vimCompartment = new Compartment();
// CodeMirror's light or dark base styles; the colours come from the page's
// variables. One of each, made once, since every EditorView.theme() call mints
// a new class and style sheet.
const themeCompartment = new Compartment();
const darkTheme = EditorView.theme({}, { dark: true });
const lightTheme = EditorView.theme({}, { dark: false });
const themeFor = (dark) => (dark ? darkTheme : lightTheme);

// The file's own switches. A cached state keeps the switches it was last
// shown with, so each is brought into line when the state is activated.
const labelCompartment = new Compartment();
const languageCompartment = new Compartment();
const completionCompartment = new Compartment();
const bracketsCompartment = new Compartment();
const latexAssistCompartment = new Compartment();
const spellcheckCompartment = new Compartment();
const checkCompartment = new Compartment();
// The matches of the project search, marked while its panel is open.
const searchCompartment = new Compartment();

// Typing wakes completion only where a source can answer (see completionWake).
const completionOn = (on, project) => (on ? [autocompletion({ activateOnTyping: false }), completionWake(project)] : []);
const latexAssistOn = (on, isLatex) => (isLatex ? latexAssistExtensions(on) : []);
// The bracket keymap goes with auto-closing brackets: its Backspace deletes an
// empty pair even without closeBrackets, so it must switch with them.
const bracketsOn = (on) => (on ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : []);
const checkOn = (on, citations, index) => (on ? [lintGutter(), citations, index, keepCompileMarks] : []);
// Code and data files get no checker, and no browser spellcheck, where every
// identifier would be underlined. A prose file gets Harper when the setting
// says so, this deployment serves it and the text is English; any other prose
// file gets the browser's spellcheck, with its markup skipped.
export const usesHarper = (proofing, prose, text) =>
  proofing === "harper" && harperAvailable() && isEnglishDocument(text(), prose);
const proofingOn = (proofing, dialect, prose, text) => {
  if (!prose || proofing === "off") return EditorView.contentAttributes.of({ spellcheck: "false" });
  if (usesHarper(proofing, prose, text)) return harperExtension(prose, dialect);
  return spellcheckExtension(prose);
};

// What a view's keys read from its state: the edit history, which Vim's undo
// boundaries use, and the Save and Quit callbacks that the Ex commands run.
export const keysHost = Facet.define({ combine: (values) => values[0] ?? {} });

// inputEvent fires before Vim acts, while vim-keypress would see the new
// mode after keys such as `i` or the motion ending `ciw`.
const vimUndoBoundaryPlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.cm = view.cm;
    this.history = view.state.facet(keysHost).history;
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
const vimUndoBoundaries = Prec.lowest(vimUndoBoundaryPlugin);

// Each package is fetched once, when a browser first asks for its keys, and
// every editor shares the download. Once resolved, a later switch reconfigures
// the compartment straight away.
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

// Emacs undoes with C-/ (and C-_ and C-x u) through the Loro undo manager, so
// an undo stays this collaborator's, as Vim's `u` is.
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

function resolvedKeys(want) {
  return want === "vim" ? resolvedVim : want === "emacs" ? resolvedEmacs : [];
}

// `Vim` is a module-wide singleton, so the Ex commands are defined once, however
// many editors mount.
let exCommandsDefined = false;

// Vim's `u` puts the cursor at the start of what came back, and the undo
// plugin then restores the change's selection in a timeout. A range restored
// from outside reads to Vim as visual mode, so once it has landed it is
// collapsed, which also takes Vim out of visual mode.
function settleAfterHistory(view) {
  setTimeout(() => {
    const range = view.state.selection.main;
    if (!range.empty) view.dispatch({ selection: { anchor: range.from } });
  }, 0);
}

function defineExCommands(Vim) {
  if (exCommandsDefined) return;
  exCommandsDefined = true;
  const save = (cm) => cm.cm6.state.facet(keysHost).onsave?.();
  const quit = (cm) => cm.cm6.state.facet(keysHost).onquit?.();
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

function sourceLabel(path) {
  return EditorView.contentAttributes.of({ "aria-label": path ? m.editor_aria_label_of({ path }) : m.common_editor() });
}

/**
 * The settings of one Source view.
 *
 * `read()` returns the settings of the file on screen: `{ path, format, keys,
 * completion, brackets, latexAssist, proofing, dialect, check, searchQuery }`.
 * `project`, `citations` and `index` feed the completion and the checks.
 * `isShown(view)` tells whether a view is still on screen.
 *
 * @param {{ read: () => any, project: () => any, citations: any, index: any, isShown: (view: any) => boolean }} options
 */
export function createSourceSettings({ read, project, citations, index, isShown }) {
  const proseFormat = (s) => documentFormat(s.path) || (!s.path ? s.format : "");

  // The seven features a file's settings switch on: each one's compartment,
  // and the rule that builds it from the settings and the file's text. The
  // extensions and the sync both come from this table.
  const features = {
    label: { compartment: labelCompartment, build: (s) => sourceLabel(s.path) },
    language: { compartment: languageCompartment, build: (s) => sourceLanguage(s.path, s.format) },
    completion: { compartment: completionCompartment, build: (s) => completionOn(s.completion, project) },
    brackets: { compartment: bracketsCompartment, build: (s) => bracketsOn(s.brackets) },
    latexAssist: { compartment: latexAssistCompartment, build: (s) => latexAssistOn(s.latexAssist, sourceFormat(s.path, s.format) === "latex") },
    proofing: { compartment: spellcheckCompartment, build: (s, text) => proofingOn(s.proofing, s.dialect, proseFormat(s), text) },
    check: { compartment: checkCompartment, build: (s) => checkOn(s.check, citations, index) },
  };

  /**
   * The named extension pieces for a new state. `text` is a getter for its text.
   * @param {() => string} text
   * @returns {Record<keyof typeof features | "keys" | "theme" | "search", import("@codemirror/state").Extension>}
   */
  function extensions(text) {
    const s = read();
    const pieces = /** @type {Record<keyof typeof features, import("@codemirror/state").Extension>} */ (Object.fromEntries(
      Object.entries(features).map(([name, { compartment, build }]) => [name, compartment.of(build(s, text))])));
    return {
      ...pieces,
      keys: vimCompartment.of(resolvedKeys(s.keys) || []),
      theme: themeCompartment.of(themeFor(mode() === "dark")),
      search: searchCompartment.of(searchMarks(s.searchQuery)),
    };
  }

  /** Reconfigures the view's keys to match the setting; a download that lands late is applied only if still wanted. */
  function syncKeys(target) {
    if (!target) return;
    const want = read().keys;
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
      if (isShown(target) && read().keys === want) {
        target.dispatch({ effects: vimCompartment.reconfigure(extension) });
      }
    });
  }

  /** Reconfigures the file's switches in one transaction. */
  function syncFeatures(target) {
    if (!target) return;
    const s = read();
    const text = () => target.state.doc.toString();
    target.dispatch({
      effects: Object.values(features).map(({ compartment, build }) => compartment.reconfigure(build(s, text))),
    });
  }

  function syncTheme(target) {
    target?.dispatch({ effects: themeCompartment.reconfigure(themeFor(mode() === "dark")) });
  }

  function syncSearch(target) {
    target?.dispatch({ effects: searchCompartment.reconfigure(searchMarks(read().searchQuery)) });
  }

  /** Brings a view, new or cached, into line with every setting. */
  function sync(target) {
    syncKeys(target);
    syncFeatures(target);
    syncTheme(target);
    syncSearch(target);
  }

  return { extensions, sync, syncKeys, syncFeatures, syncTheme, syncSearch };
}
