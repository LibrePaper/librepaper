// Project facts of an editor: the parsed bibliography, the citation underlines
// that depend on it, and the live index behind go to definition and references.

import { untrack } from "svelte";
import { m } from "./paraglide/messages.js";
import { createLiveIndex } from "./document-index/live.js";
import { labelList } from "./document-index/labels.js";
import { indexChanged } from "./document-index-extensions/context.js";
import { citationKeysExtension, citationsChanged } from "./citation-keys-extension.js";
import { bibliographyCache, bibliographyCacheKey, bibliographyNeedsAnalysis, selectedBibliographyFiles } from "./bibliography.js";
import { bibliographyFormat as formatOf } from "./bibliography-import.js";

/**
 * @param {{ session: any, file: string, entry: string, analyze: (request: object) => any,
 *   textOf: (id: string) => any, signal: (effect: any) => void,
 *   onbibliography: (result: any, request: object) => void, onavailable: () => void }} host
 *   getters for session, file (the open file), entry and analyze; the rest are the editor's
 */
export function createProjectFacts(host) {
  // Raw, because the result is replaced, never changed in place. As deep state
  // it would be stored as a proxy, never `===` to the cached result, so the
  // cache-hit check in refreshBibliography would always fail.
  let parsedBibliography = $state.raw(null);
  let bibliographyGeneration = 0;
  let bibliographyTimer = null;
  let indexTimer = null;
  let lastBibliographyKey = "";
  const liveIndex = createLiveIndex();
  // Set by any edit and cleared by a refresh. index() refreshes first while it
  // is set, so offsets are never those of text that has since changed.
  let indexDirty = true;

  const pathOf = (id) => (host.session?.doc ? host.session.pathOf(id) : "");
  const citationsUpdated = () => host.signal(citationsChanged.of(null));
  function bibliographyRequest() {
    const tree = host.session.doc ? host.session.tree() : { texts: {} };
    const id = host.file;
    const main = pathOf(id) || host.entry;
    return { main, format: formatOf(main), source: host.textOf(id)?.toString?.() ?? tree.texts?.[main] ?? "", texts: tree.texts || {} };
  }

  function refreshBibliography() {
    if (typeof host.analyze !== "function" || !host.session) return;
    const generation = ++bibliographyGeneration;
    const request = bibliographyRequest();
    const key = bibliographyCacheKey(request);
    if (!bibliographyNeedsAnalysis(request)) {
      const changed = parsedBibliography !== null || key !== lastBibliographyKey;
      parsedBibliography = null; lastBibliographyKey = key;
      if (changed) citationsUpdated();
      host.onbibliography({ entries: [], diagnostics: [] }, request);
      return;
    }
    if (key !== lastBibliographyKey) { parsedBibliography = null; citationsUpdated(); }
    lastBibliographyKey = key;
    bibliographyCache.get(request, host.analyze, key).then((result) => {
      if (generation !== bibliographyGeneration) return;
      const newlyAvailable = !parsedBibliography && result.entries.length > 0;
      // A cache hit returns the very result already shown, so the citation
      // underlines have nothing new to draw.
      const unchanged = result === parsedBibliography;
      parsedBibliography = result;
      if (!unchanged) citationsUpdated();
      scheduleFacts();
      host.onbibliography(result, request);
      if (newlyAvailable) host.onavailable();
    }).catch((error) => {
      if (generation !== bibliographyGeneration) return;
      parsedBibliography = null;
      citationsUpdated();
      scheduleFacts();
      host.onbibliography({ entries: [], diagnostics: [{ severity: "warning", message: m.editor_bibliography_unavailable({ reason: error?.message || m.editor_parser_not_loaded() }), file: request.main, line: 0 }] }, request);
    });
  }

  // Any edit, file switch or arriving bibliography schedules an index refresh.
  function scheduleFacts() {
    clearTimeout(indexTimer);
    indexDirty = true;
    indexTimer = setTimeout(refreshIndex, 300);
  }

  function refreshIndex() {
    clearTimeout(indexTimer);
    indexDirty = false;
    untrack(() => {
      if (!host.session?.doc) return;
      const tree = host.session.tree();
      /** @type {Record<string, string>} */
      const texts = {};
      for (const [file, text] of Object.entries(tree.texts)) texts[file] = String(text ?? "");
      const bibliography = parsedBibliography ? parsedBibliography.entries.map((entry) => entry.key) : null;
      // The signal is sent after the current task: a query can refresh the
      // index from inside a view update, where dispatching would throw.
      if (liveIndex.refresh({ texts, files: Object.keys(tree.files), bibliography })) {
        queueMicrotask(() => host.signal(indexChanged.of(null)));
      }
    });
  }

  // Unknown citations are underlined only once the bibliography is parsed, or
  // when the file names one, so a file with neither gets no underlines.
  const citationKeys = citationKeysExtension({
    entries: () => {
      if (!parsedBibliography) return null;
      const source = host.textOf(host.file)?.toString?.() ?? "";
      const format = formatOf(pathOf(host.file));
      if (!parsedBibliography.entries.length && !selectedBibliographyFiles(source, format).length) return null;
      return parsedBibliography.entries;
    },
    format: () => formatOf(pathOf(host.file)),
    // Typst's @name is a reference when a label of that name exists. This can
    // run inside a view update; index() defers its signal, so it is safe.
    labels: () => (formatOf(pathOf(host.file)) === "typst"
      ? new Set(labelList(index(), {}, { formats: new Set(["typst"]) }).map((label) => label.id))
      : new Set()),
  });

  /** The project index, refreshed first while an edit has made it stale. */
  function index() {
    if (indexDirty) refreshIndex();
    return liveIndex.project;
  }

  return {
    /** The entries of the parsed bibliography, or none until one is analysed. */
    get entries() { return parsedBibliography?.entries || []; },
    citationKeys,
    index,
    /** Marks the index stale after an edit. */
    touch() { indexDirty = true; },
    /** Re-analyses the bibliography after 120 ms and re-indexes after 300 ms. */
    schedule() {
      bibliographyGeneration += 1;
      clearTimeout(bibliographyTimer);
      bibliographyTimer = setTimeout(refreshBibliography, 120);
      scheduleFacts();
    },
    /** Analyses the bibliography and indexes the project now. */
    refresh() { refreshBibliography(); refreshIndex(); },
    /** Re-indexes the files whose path ends in `suffix`, once their syntax has loaded. */
    reindex(suffix) {
      liveIndex.invalidate((path) => path.endsWith(suffix));
      indexDirty = true;
      refreshIndex();
    },
    /** Cancels the pending refreshes, and drops any analysis still in flight. */
    stop() {
      bibliographyGeneration += 1;
      clearTimeout(bibliographyTimer);
      clearTimeout(indexTimer);
    },
  };
}
