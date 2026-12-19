// Own the explicit Run independently of draft preview work. Keep the completed
// log and diagnostics when the preview compiles again or a later run is stopped.
export function initialRunState() {
  return { phase: "idle", startedAt: 0, log: "", diagnostics: [] };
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
      publish({ phase: "running", startedAt: Date.now() });
      return {
        signal: controller.signal,
        gone,
        report(log, diagnostics) {
          if (!gone()) publish({ log, diagnostics });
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
