// Own the explicit Run independently of draft preview work. Keep the completed
// log and diagnostics when the preview compiles again or a later run is stopped.
export function initialRunState() {
  return { phase: "idle", path: "", startedAt: 0, reportPath: "", log: "", diagnostics: [] };
}

export function runStateForEntry(state, path) {
  const sameRun = Boolean(path) && state.path === path;
  const sameReport = Boolean(path) && state.reportPath === path;
  return {
    phase: sameRun ? state.phase : "idle",
    startedAt: sameRun ? state.startedAt : 0,
    log: sameReport ? state.log : "",
    diagnostics: sameReport ? state.diagnostics : [],
  };
}

export function createRunLifecycle(publish) {
  let active = null;

  function stop() {
    const previous = active;
    active = null;
    previous?.abort();
    publish({ phase: "idle" });
  }

  return {
    get running() { return active !== null; },
    start() {
      if (active) return null;
      const controller = new AbortController();
      active = controller;
      const gone = () => active !== controller;
      let path = "";
      publish({ phase: "running", path, startedAt: Date.now() });
      return {
        signal: controller.signal,
        gone,
        setPath(entry) {
          if (gone()) return;
          path = entry;
          publish({ path });
        },
        report(log, diagnostics) {
          if (!gone()) publish({ reportPath: path, log, diagnostics });
        },
        finish() {
          if (!gone()) publish({ phase: "idle" });
        },
        fail() {
          if (!gone()) publish({ phase: "failed" });
        },
        release() {
          if (!gone()) active = null;
        },
      };
    },
    stop,
  };
}
