import { runExecutionGuard } from "../agent-compile.js";
import { attachRenderFigures, capturePreviewTree } from "../render-tree.js";
import { recordOf as calepinRecordOf } from "../calepin-results.js";
import { expandedInlines } from "../engines/quarto.js";
import { figureSyntaxReady, referencedFigures } from "../figure-references.js";
import { splitResults, tagCells } from "../quarto-results.js";
import { figuresOnlyRunRecord, pdfRunRecord, runFiguresOf, wantedPaths, withRunFigures } from "../run-figures.js";

export function createExplicitRun({
  project, lifecycle, disposed, directoryUsable, requestDirectory,
  previewFacts, previewTree, executionFacts,
  gatherFigures, headingOf, renderers, runPreview, repaint,
  results, notice,
}) {
  // Run the document's code once on this computer. For Quarto the page it
  // makes is not the preview: its cell outputs are split out and spliced under
  // the draft's cells. For Typst, Calepin's stored files are kept instead, and
  // the browser's draft reads them back, so the preview stays the draft.
  return async function runCode({ refreshCache = false, output = "", tree: given = null, agentPath = undefined } = {}) {
    const none = (reason, cancelled = false, log = "") => ({ ok: false, cancelled, output: "none", diagnostics: [], log, reason, missing: [] });
    if (disposed()) return none("busy");
    if (!directoryUsable()) {
      if (lifecycle.running) return none("busy");
      requestDirectory({ refreshCache });
      return none("no_run_directory");
    }
    const run = lifecycle.start();
    if (!run) return none("busy");
    const gone = run.gone;
    /** @type {ReturnType<typeof runExecutionGuard>} */
    let guardFailure = "";
    const denyRun = (reason) => {
      run.finish();
      if (agentPath === undefined) notice("denied");
      return none(reason);
    };
    let missingFigures = [];
    try {
      const { directory: directoryAtStart, format, navigation, source, path, typstOutput, buildPreferences } = previewFacts();
      run.setPath(path || "");
      const tree = given || capturePreviewTree(previewTree());
      run.setPath(tree.main || "");
      const showFresh = (page) => {
        const live = previewFacts();
        return !disposed() && live.paintsTheFrame && live.format === format
          && page.page.kind === live.output && runPreview.showFresh(page, live.path, navigation);
      };
      const typst = format === "typst";
      // Typst keeps its own output choice; Markdown and Quarto share theirs.
      const toPdf = output ? output === "pdf" : typst ? typstOutput !== "html" : buildPreferences.output === "pdf";
      const preferences = { ...buildPreferences, backend: "local", output: toPdf ? "pdf" : "html" };
      if (Object.keys(tree.digests || {}).length) {
        const { held, missing } = await gatherFigures(tree.digests);
        if (gone()) return none("stopped", true);
        missingFigures = missing;
        attachRenderFigures(tree, held);
      }
      const heading = await headingOf(tree);
      if (gone()) return none("stopped", true);
      // Quarto HTML runs carry cell tags, so each output finds its cell even
      // when Quarto wrote no div for it. The tags are not in the stored record.
      const runTree = format === "quarto" && !toPdf ? tagCells(tree) : tree;
      // Figures the document shows that are not project files: the app reads
      // them from the Run directory after the run.
      await figureSyntaxReady(tree);
      const wanted = wantedPaths(referencedFigures(tree), tree);
      // Consent is read again just before the job goes out: it may have been
      // withdrawn while the figures and heading were gathered.
      // The desktop bridge and Run directory can also disappear while those
      // inputs are being gathered. Recheck them at the execution boundary.
      const executionFailure = () => runExecutionGuard({
        ...executionFacts(tree.main, agentPath),
        directory: directoryAtStart,
        path: agentPath,
      });
      if (gone()) return none("stopped", true);
      guardFailure = executionFailure();
      if (guardFailure) return denyRun(guardFailure);
      const rendered = await renderers.render(runTree, heading, {
        buildPreferences: preferences,
        project,
        wanted,
        exact: true,
        canExecute: () => {
          if (gone()) return false;
          guardFailure = executionFailure();
          return !guardFailure;
        },
        ...(typst ? { format: toPdf ? "pdf" : "html" } : {}),
        ...(format === "quarto" && refreshCache ? { refreshCache: true } : {}),
        signal: run.signal,
      });
      if (gone()) return none("stopped", true);
      const page = toPdf ? rendered?.pdf : rendered?.html;
      const details = {
        output: toPdf ? (rendered?.pdf?.byteLength ? "pdf" : "none") : (typeof page === "string" ? "html" : "none"),
        diagnostics: rendered?.diagnostics || [],
        log: rendered?.log || rendered?.failure?.message || "",
        missing: missingFigures,
      };
      const done = (ok) => ({ ok, cancelled: false, reason: ok ? "" : "failed", ...details });
      run.report(details.log, details.diagnostics);
      if (rendered?.ok === false || (typst || toPdf ? !page : typeof page !== "string")) {
        run.fail();
        return done(false);
      }
      if (typst) {
        const record = calepinRecordOf(rendered.results, tree.main);
        if (record) {
          // The run's own page is kept whether or not the draft shows it.
          const recordDigest = toPdf ? await renderers.snapshotDigest(tree) : "";
          if (gone()) return none("stopped", true);
          runPreview.record(tree.main, source, rendered, { pdf: toPdf, digest: recordDigest });
          // The files Calepin stored go into the browser's own draft, PDF or
          // HTML, so the preview stays the draft between runs.
          results.keep(record);
          run.finish();
          repaint();
          results.share(record);
          return done(true);
        }
        // The command stored no results (an edited command, say), so there
        // is nothing for the draft to read: show the run's own page until the
        // next edit.
        results.skip("none");
        const digest = toPdf ? await renderers.snapshotDigest(tree) : "";
        if (gone()) return none("stopped", true);
        const runPage = runPreview.record(tree.main, source, rendered, { pdf: toPdf, digest });
        run.finish();
        results.recordPageTime(new Date().toISOString(), tree.main);
        showFresh(runPage);
        return done(true);
      }
      if (toPdf) {
        // The PDF is the run's page as it came, with the code's output in it;
        // there is nothing to split. The next edit repaints the browser PDF
        // draft as usual, which is intended: the draft cannot show outputs.
        const digest = await renderers.snapshotDigest(tree);
        if (gone()) return none("stopped", true);
        const runPage = runPreview.record(tree.main, source, rendered, { pdf: true, digest, quarto: true });
        // The run's figures are published with the cell outputs of the last
        // HTML run of this file, which a PDF run cannot split out.
        const record = pdfRunRecord({ path: tree.main, own: results.own, shared: results.shared, files: runFiguresOf(rendered.results) });
        results.keep(record);
        run.finish();
        results.recordPageTime(new Date().toISOString(), tree.main);
        showFresh(runPage);
        results.share(record);
        return done(true);
      }
      // Inline values sit in the prose, which the draft can only show when
      // every one of them came back from the run. Otherwise the run's own page
      // is shown until the next edit.
      const inlineCount = expandedInlines(tree.texts[tree.main] ?? "", { path: tree.main, files: tree.texts }).length;
      // Split Quarto's page as it came: the preview copy carries the house
      // caption labels, which the draft would then add a second time.
      const split = await splitResults(rendered.exportHtml ?? rendered.html, tree.texts[tree.main] ?? "", { path: tree.main, files: tree.texts });
      if (gone()) return none("stopped", true);
      const runPage = runPreview.record(tree.main, source, rendered, { quarto: true });
      if (split.ok) {
        const held = split.record.inlines ?? [];
        const inlinesHeld = held.length === inlineCount && held.every((entry) => entry.html);
        const record = withRunFigures(split.record, runFiguresOf(rendered.results));
        results.keep(record);
        run.finish();
        // The next edit's draft carries the outputs either way (ownResults);
        // a repaint now would replace the page that shows the inline results.
        // In Quarto output mode the run's page is the preview, whatever came back.
        const useRunPage = (inlineCount > 0 && !inlinesHeld) || previewFacts().showOutput;
        if (!useRunPage || !showFresh(runPage)) repaint();
        results.share(record);
        return done(true);
      }
      run.finish();
      if (split.reason === "no-cells") {
        // Nothing to share. The cells may live in included files, whose
        // outputs cannot be paired with the main file, so the run's own page
        // is kept until the next edit rather than thrown away; a document
        // with no code at all loses nothing by showing it. Figures the run
        // made (an include: false producer cell) are still kept and shared.
        const files = runFiguresOf(rendered.results);
        const record = figuresOnlyRunRecord({
          path: tree.main, files, own: results.own, shared: results.shared,
        });
        if (record) {
          results.keep(record, files);
          const sharing = results.share(record);
          if (!sharing && !files.length) results.skip("none");
        } else results.skip("none");
        showFresh(runPage);
        return done(true);
      }
      // The output could not be matched to the cells, so it cannot be spliced
      // into the draft: show the run's own page instead.
      results.skip("unmatched");
      showFresh(runPage);
      notice("unmatched");
      return done(true);
    } catch (error) {
      // A run that threw (the desktop app went away, say) leaves its reason
      // where the failure message sends the reader, in place of an older log.
      if (gone()) return none("stopped", true);
      if (error?.name === "AbortError" || error?.name === "Canceled") {
        if (guardFailure) return denyRun(guardFailure);
        run.finish();
        return none("stopped", true);
      }
      run.fail();
      const log = error?.message || String(error);
      run.report(log, []);
      return none("failed", false, log);
    } finally {
      run.release();
    }
  };
}
