export function savedRunResultsFor(path, calepin, own, shared) {
  if (!path) return null;
  const matches = (result) => result?.path === path && result.calepin === calepin;
  if (matches(own)) return own;
  return matches(shared) ? shared : null;
}

// Keep the last explicit Run available for replay, irrespective of which
// preview is currently displayed. Only Quarto can keep it selected on edits.
export function createRunPreview({ preference: initialPreference, schedule, coordinator, target, publish }) {
  let preference = $state(initialPreference);
  let last = $state.raw(null);
  // The accepted output can be shown again when its path and mode return.
  let displayed = $state.raw(null);
  let stale = $state(false);
  let shown = false;

  const matches = (run, path, output) => run && run.path === path
    && (!output || run.page.kind === (output === "pdf" ? "pdf" : "html"));

  function showRun(run, path) {
    if (!matches(run, path)) return false;
    stale = run.quarto && run.sourceGeneration !== schedule.generation;
    const page = run.page.kind === "pdf"
      ? { ...run.page, bytes: run.page.bytes.slice() }
      : run.page;
    // A pending draft must not paint over the run. The frame can transfer
    // the PDF's buffer, so publish a fresh copy each time.
    schedule.cancel();
    coordinator.claim();
    target.bump();
    displayed = run;
    shown = true;
    publish(page, run.sourceGeneration ?? null);
    return true;
  }

  function resetDraft() {
    shown = false;
    stale = false;
  }

  return {
    get stale() { return stale; },
    get prefersOutput() { return preference === "run"; },
    hasPage(path, output) { return Boolean(matches(last, path, output)); },
    active({ format, allowed, path, output }) {
      return format === "quarto" && preference === "run" && allowed
        && Boolean(matches(displayed, path, output));
    },
    select(value) {
      preference = value;
    },
    record(path, sourceGeneration, rendered, { pdf = false, digest = "", quarto = false } = {}) {
      const page = pdf
        ? { kind: "pdf", sha: digest, bytes: new Uint8Array(rendered.pdf).slice() }
        : { kind: "html", html: rendered.html };
      last = { path, sourceGeneration, page, quarto };
      return last;
    },
    frameCleared() { shown = false; },
    show(path, output) { return Boolean(matches(last, path, output) && showRun(last, path)); },
    showFresh(run, path, navigation) {
      return navigation === target.navigation && run.sourceGeneration === schedule.generation && showRun(run, path);
    },
    hold(active, path, output) {
      // A repaint may replay an output already chosen for this frame. A run
      // kept only in last still needs a fresh completion or an explicit choice.
      if (!active || !matches(displayed, path, output)) {
        resetDraft();
        return false;
      }
      stale = displayed.sourceGeneration !== schedule.generation;
      if (!shown) showRun(displayed, path);
      return true;
    },
  };
}
