// Keep the last explicit Run available for replay, irrespective of which
// preview is currently displayed. Only Quarto can keep it selected on edits.
export function createRunPreview({ preference: initialPreference, schedule, coordinator, target, publish }) {
  let preference = $state(initialPreference);
  let last = $state.raw(null);
  let stale = $state(false);
  let shown = false;

  function showRun(run, path) {
    if (!run || run.path !== path) return;
    if (run.quarto) stale = run.sourceGeneration !== schedule.generation;
    const page = run.page.kind === "pdf"
      ? { ...run.page, bytes: run.page.bytes.slice() }
      : run.page;
    // A pending draft must not paint over the run. The frame can transfer
    // the PDF's buffer, so publish a fresh copy each time.
    schedule.cancel();
    coordinator.claim();
    target.bump();
    shown = true;
    publish(page, run.sourceGeneration ?? null);
  }

  function resetDraft() {
    shown = false;
    stale = false;
  }

  return {
    get stale() { return stale; },
    hasPage(path) { return Boolean(last && last.path === path); },
    active({ format, allowed, path, output }) {
      return format === "quarto" && preference === "run" && allowed
        && Boolean(last && last.path === path && last.page.kind === (output === "pdf" ? "pdf" : "html"));
    },
    select(value) {
      preference = value;
    },
    record(path, sourceGeneration, rendered, { pdf = false, digest = "", quarto = false } = {}) {
      const page = pdf
        ? { kind: "pdf", sha: digest, bytes: new Uint8Array(rendered.pdf).slice() }
        : { kind: "html", html: rendered.html };
      last = { path, sourceGeneration, page, quarto };
      if (quarto) stale = sourceGeneration !== schedule.generation;
      return last;
    },
    frameCleared() { shown = false; },
    show(path) { showRun(last, path); },
    showFresh(run, path, navigation) {
      if (navigation === target.navigation && run.sourceGeneration === schedule.generation) showRun(run, path);
    },
    hold(active, path) {
      if (!active) {
        resetDraft();
        return false;
      }
      if (last.sourceGeneration !== schedule.generation) stale = true;
      if (!shown) showRun(last, path);
      return true;
    },
  };
}
