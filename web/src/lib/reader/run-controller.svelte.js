import { untrack } from "svelte";
import * as desktopModule from "../desktop/client.js";
import * as rendererModule from "../renderers.js";
import * as quarto from "../engines/quarto.js";
import { m } from "../paraglide/messages.js";
import { locale } from "../locale.js";
import { readAgentRun, readShareResults, writeAgentRun, writeShareResults } from "../build-preferences.js";
import { isCalepinRecord, staleChunks, usesCalepin } from "../calepin-results.js";
import { staleCells } from "../quarto-results.js";
import { figureSyntaxReady, referencedFigures } from "../figure-references.js";
import { wantedPaths } from "../run-figures.js";
import { createExplicitRun } from "./explicit-run.js";
import { createRunLifecycle, initialRunState, runStateForEntry } from "./run-lifecycle.js";
import { createRunDirectory } from "./run-directory-state.svelte.js";
import { createSharedResults, publishProblem } from "./shared-results.svelte.js";
import { savedRunResultsFor } from "./run-preview.svelte.js";

// The explicit Run of a Quarto or Typst document, the folder its code runs in,
// the results it leaves behind and the sharing and agent choices that govern
// them. The preview is redrawn only through preview().restart().
export function createRunController({
  slug, access, preview, headers, gather, heading, agentsHere, revision, usesShared, notice,
  desktopClient = desktopModule, renderers = rendererModule,
}) {
  let runState = $state.raw(initialRunState());
  const runLifecycle = createRunLifecycle((patch) => { runState = { ...runState, ...patch }; });
  let ownResults = $state.raw(null);
  let staleCount = $state(0);
  // A Run to PDF keeps no per-cell results, so its time is kept on its own.
  let lastPdfRun = $state.raw(null);
  let shareResults = $state(true);
  let agentRunAllowed = $state(false);
  // Whether each figure the document shows that is not a project file is
  // held by the Run directory; null until the app has answered.
  let runDirectoryHas = $state.raw(null);
  let hasAsked = "";
  // A Quarto or Typst document needs a folder to run its code in. Its code
  // never runs on this computer until Run is pressed and a folder is set.
  let runDirectory = $state("");
  // Run was pressed before a folder was set: choosing one carries on with it,
  // as the same kind of run (Run without cache stays one).
  /** @type {{ refreshCache: boolean } | null} */
  let pendingRun = null;
  let runDirPageOpen = $state(false);
  const scope = () => preview().scope();

  function setRunDirectory(path) {
    const next = path || "";
    if (next === runDirectory) return;
    runDirectory = next;
    if (next && pendingRun && !access().disposed) {
      const options = pendingRun;
      pendingRun = null;
      void run(options);
    }
  }
  // The Run button's menu and the Run directory dialog share this state.
  const runDir = createRunDirectory(slug, setRunDirectory);
  const sharedResults = createSharedResults(slug, () => headers());

  // The saved output as the draft shows it, with the line that says whose
  // run it is and when: this person's last run here, else a collaborator's.
  function describeRunResults(record, own) {
    if (!record) return null;
    const calepin = isCalepinRecord(record);
    // Run figures ride on both kinds of record; null when there are none.
    const files = Array.isArray(record.files) && record.files.length ? record.files : null;
    const when = new Date(record.updatedAt);
    const date = Number.isNaN(when.getTime()) ? "" : new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" }).format(when);
    return {
      cells: calepin ? null : record.cells,
      inlines: calepin ? null : record.inlines ?? null,
      files,
      calepin,
      own,
      uploaderName: own ? "" : String(record.uploaderName || ""),
      path: String(record.path || ""),
      updatedAt: String(record.updatedAt || ""),
      note: own ? m.readerd_results_note_own({ date }) : m.readerd_results_note({ name: record.uploaderName || "", date }),
    };
  }
  const savedOwnResults = $derived(describeRunResults(ownResults, true));
  const savedSharedResults = $derived(describeRunResults(sharedResults.state.record, false));
  const runResults = $derived(preview().runsExplicitly
    ? savedRunResultsFor(preview().path, preview().format === "typst", savedOwnResults, savedSharedResults)
    : null);
  const lastRunAt = $derived.by(() => {
    const saved = runResults?.own ? runResults.updatedAt : "";
    const pdf = lastPdfRun?.path === preview().path ? lastPdfRun?.time ?? "" : "";
    return saved > pdf ? saved : pdf;
  });
  const entryRun = $derived(runStateForEntry(runState, preview().runsExplicitly ? preview().path : ""));

  function keepRunResults(record, files = record.files) {
    const result = isCalepinRecord(record)
      ? { engine: "calepin", files }
      : { cells: record.cells, inlines: record.inlines, files };
    ownResults = { ...result, path: record.path, updatedAt: new Date().toISOString() };
  }
  function shareRunResults(record) {
    // Use the current sharing choice and access, including at upload time.
    if (!shareResults || !access().mayEdit) return false;
    void sharedResults.upload(record, () => !access().disposed && shareResults && access().mayEdit).catch(() => sharedResults.skip("unmatched"));
    return true;
  }

  // The preview's state as the explicit run reads it when it starts.
  function previewFacts() {
    const p = preview();
    return {
      directory: runDirectory,
      format: p.format,
      navigation: p.navigation,
      path: p.path,
      showOutput: p.runOutputRequested,
      output: p.runOutput,
      source: p.generation,
      // Only a Typst run reads this, and the preview's output is Typst's then.
      typstOutput: p.runOutput,
      buildPreferences: p.buildPreferences,
    };
  }
  function executionFacts(main, agentPath) {
    const p = preview();
    return {
      desktop: access().desktop,
      permitted: p.localOffered,
      available: runDir.usable,
      fileExists: Boolean(main && main in (p.tree().texts || {})),
      currentDirectory: runDirectory,
      currentPath: p.path,
      // Read from storage each time, so an opt-in withdrawn while the run was
      // being prepared stops it here.
      consent: agentPath === undefined || readAgentRun(scope(), slug),
    };
  }

  // Built on first use: the preview it reads from exists by then.
  let explicitRun = null;
  /** Run the document's code once on this computer. */
  function run(options) {
    explicitRun ??= createExplicitRun({
      project: slug,
      lifecycle: runLifecycle,
      disposed: () => access().disposed,
      directoryUsable: () => runDir.usable,
      requestDirectory: (requested) => {
        pendingRun = requested;
        runDirPageOpen = true;
      },
      previewFacts,
      previewTree: () => preview().tree(),
      executionFacts,
      gatherFigures: gather,
      headingOf: heading,
      renderers,
      runPreview: preview().runPage,
      repaint: () => preview().restart(),
      results: {
        get own() { return ownResults; },
        get shared() { return sharedResults.state.record; },
        keep: keepRunResults,
        share: shareRunResults,
        skip: (reason) => sharedResults.skip(reason),
        recordPageTime: (time, path) => { lastPdfRun = { time, path }; },
      },
      notice,
    });
    return explicitRun(options);
  }

  function stop() {
    // The signal also stops a run that has not started its job yet, which
    // cancelPreview alone cannot reach.
    runLifecycle.stop();
    renderers.cancelPreview({ keepWarm: true });
  }

  /** Fetch the shared results again and redraw only when the visible record changed. */
  async function refreshResults() {
    const before = savedSharedResults;
    const next = await sharedResults.refresh();
    // Deleted (from Settings or by a collaborator): the next run uploads again
    // even when its output is identical to the last one this tab sent.
    if (!next) sharedResults.reset();
    // A run on this computer draws its own output, so it never re-runs
    // because its own upload came back. A run in progress is never cut short
    // by a collaborator's results arriving.
    const p = preview();
    if (access().disposed || !p.runsExplicitly || runResults?.own || runState.phase === "running") return;
    const previous = savedRunResultsFor(p.path, p.format === "typst", null, before);
    if ((runResults?.updatedAt ?? "") === (previous?.updatedAt ?? "")) return;
    p.restart();
  }

  // The Run directory page, opened from the Run button's menu, and by Run
  // itself when no folder is set.
  function openDirPage() {
    runDirPageOpen = true;
  }
  // The Run menu's folder item: the dialog explains a missing or unset folder
  // and offers the suggestion; otherwise go straight to the system picker.
  function chooseDirectory() {
    if (!runDir.usable) openDirPage();
    else void runDir.choose();
  }
  function closeDirPage() {
    runDirPageOpen = false;
  }
  // Dismissing the dialog gives up a Run that was waiting for a folder.
  function dismissDirPage() {
    pendingRun = null;
    runDirPageOpen = false;
  }

  function setSharing(on) {
    shareResults = writeShareResults(scope(), slug, on);
  }
  function setAgents(on) {
    agentRunAllowed = writeAgentRun(scope(), slug, on);
  }
  function reloadSharing() {
    shareResults = readShareResults(scope(), slug);
  }
  function reloadAgents() {
    agentRunAllowed = readAgentRun(scope(), slug);
  }

  // The Run directory is read whenever a Quarto or Typst document's code may
  // be run here; reading it only asks the desktop app for the setting.
  function syncDirectory() {
    const p = preview();
    if (p.runsExplicitly && p.localOffered) untrack(() => runDir.load());
    else untrack(() => runDir.reset());
  }
  function closeDirPageUnlessWanted() {
    const p = preview();
    if (!(p.runsExplicitly && p.localOffered)) runDirPageOpen = false;
  }

  // Whether the Run directory should be asked which referenced figures it holds.
  function askWanted() {
    const p = preview();
    return Boolean(p.runsExplicitly && access().desktop && p.localOffered && runDir.usable && p.path);
  }
  function forgetDirectoryAnswer() {
    hasAsked = "";
    if (untrack(() => runDirectoryHas) !== null) runDirectoryHas = null;
  }
  /** The body of the directory-answer effect: ask when a folder is usable here, else forget the answer. */
  function askDirectoryIfWanted() {
    if (!askWanted()) {
      forgetDirectoryAnswer();
      return undefined;
    }
    return askDirectory();
  }
  /** Ask the desktop app about the figures the draft names, once it has settled. */
  function askDirectory() {
    let cancelled = false;
    const timer = setTimeout(async () => {
      const p = preview();
      const tree = p.tree();
      await figureSyntaxReady(tree);
      if (cancelled) return;
      const missing = wantedPaths(referencedFigures(tree), tree);
      const key = JSON.stringify([runDirectory, lastRunAt, missing]);
      if (key === hasAsked) return;
      let present = [];
      if (missing.length) {
        try {
          present = await desktopClient.runDirectoryHas(slug, missing);
        } catch {
          // An older app has no such route: the draft then names no source.
          if (!cancelled) {
            hasAsked = "";
            runDirectoryHas = null;
          }
          return;
        }
      }
      if (cancelled || access().disposed) return;
      hasAsked = key;
      const next = new Set(present);
      const before = runDirectoryHas;
      runDirectoryHas = next;
      // The draft's wording for a missing figure depends on the answer.
      const changed = !before || before.size !== next.size || present.some((path) => !before.has(path));
      if (changed && runState.phase !== "running") p.restart();
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }

  /** How many cells have changed since the last run, counted a moment after
   * typing stops so that the parse does not follow every keystroke. */
  function countStale() {
    const results = runResults;
    const main = preview().path;
    if (!results || !main) {
      staleCount = 0;
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      const texts = preview().tree().texts ?? {};
      const text = String(texts[main] ?? "");
      const count = results.calepin ? staleChunks(results.files, text, { path: main }) : await staleCells(results.cells, text, { path: main, files: texts }).catch(() => 0);
      if (!cancelled && !access().disposed) staleCount = count;
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }

  // A Quarto or Typst document with code is drawn as a draft until it has
  // been run, so the desktop app says what produces the real output.
  const needsRun = $derived.by(() => {
    const p = preview();
    if (!p.runsExplicitly || !p.localOffered || runResults || !p.path) return false;
    void revision();
    const text = String(p.tree().texts?.[p.path] ?? "");
    if (p.format === "typst") return usesCalepin({ [p.path]: text });
    return quarto.executedCells(quarto.parseQuarto(text, { path: p.path })).length > 0;
  });

  // A run whose results could not be published is named here too, so the
  // results are not lost without the user noticing. The line goes once a later
  // run publishes or sharing is turned off.
  const publishWarning = $derived(shareResults && access().mayEdit ? publishProblem(sharedResults.state.status) : null);

  const localAppDiagnostics = $derived([
    needsRun ? { severity: "info", message: m.readerb_run_quarto_hint() } : null,
    publishWarning ? { severity: "warning", message: publishWarning } : null,
    // A Typst draft has no place for the line that says whose run its
    // results are, so a collaborator's results are named here.
    preview().format === "typst" && runResults?.calepin && !runResults.own ? { severity: "info", message: runResults.note } : null,
    entryRun.phase === "failed" ? { severity: "error", message: m.readerb_run_failed() } : null,
  // An item with no message is dropped. An empty error would show as a blank
  // entry and would hide the failed render's own message.
  ].filter((item) => item?.message).map((item) => ({ ...item, source: "local-app" })).concat(entryRun.diagnostics));

  const shareProps = $derived({
    share: shareResults,
    onshare: setSharing,
    shareStatus: sharedResults.state.status,
    agents: agentRunAllowed,
    onagents: agentsHere() ? setAgents : undefined,
  });

  return {
    /** Effects of the run and results. Reader calls this once during init. */
    watch() {
      $effect(() => { syncDirectory(); });
      $effect(() => { closeDirPageUnlessWanted(); });
      $effect(() => {
        void access().userId;
        untrack(reloadSharing);
      });
      $effect(() => {
        void access().userId;
        untrack(reloadAgents);
      });
      // Another tab may change the opt-in; keep the checkbox honest.
      $effect(() => {
        window.addEventListener("storage", reloadAgents);
        return () => window.removeEventListener("storage", reloadAgents);
      });
      $effect(() => {
        if (usesShared()) untrack(() => { void refreshResults(); });
      });
      $effect(() => {
        void revision();
        void runDirectory;
        void lastRunAt;
        return askDirectoryIfWanted();
      });
      $effect(() => {
        void revision();
        return countStale();
      });
    },
    /** Stops the run in progress when the Reader is torn down. */
    dispose() {
      runLifecycle.stop();
    },
    run,
    stop,
    filesFor(main) {
      const results = runResults;
      return results && main && results.path === main ? results.files ?? null : null;
    },
    savedFor(path, calepin) {
      return savedRunResultsFor(path, calepin, savedOwnResults, savedSharedResults);
    },
    refreshResults,
    setSharing,
    setAgents,
    chooseDirectory,
    openDirPage,
    closeDirPage,
    dismissDirPage,
    countStale,
    askDirectory,
    askDirectoryIfWanted,
    get state() { return runState; },
    get entry() { return entryRun; },
    get running() { return runState.phase === "running"; },
    get stale() { return staleCount; },
    get lastRunAt() { return lastRunAt; },
    get results() { return runResults; },
    get directory() { return runDirectory; },
    get directoryHas() { return runDirectoryHas; },
    get dir() { return runDir; },
    get dirPageOpen() { return runDirPageOpen; },
    get sharing() { return shareResults; },
    get shareStatus() { return sharedResults.state.status; },
    get shareProps() { return shareProps; },
    get diagnostics() { return localAppDiagnostics; },
    get needsRun() { return needsRun; },
  };
}
