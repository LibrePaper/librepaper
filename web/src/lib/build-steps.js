// The steps of a build, as the person watching it would name them: loading an
// engine, a pass, a bibliography run, a conversion. A producer asks for a
// recorder with `startBuild`, opens a step with `begin` and closes it with
// `end`; the Diagnostics panel's Progress tab and the preview's waiting
// display read what was recorded.
//
// Labels, details and reasons are already-translated strings built by
// producers on the main thread. A worker never builds one.
//
// `liveBuild` is a Svelte-compatible store holding `{ format, steps }` for the
// build in flight, or null.

/** @typedef {"running" | "done" | "failed" | "timeout" | "skipped"} StepStatus */
/** @typedef {{ id: number, kind: string, label: string, detail: string, reason: string, status: StepStatus, startedAt: number, endedAt: number | null, log: string | null, logName: string | null }} BuildStep */

let clock = () => Date.now();

/// Replaces the clock; for tests.
export function setClock(next) {
  clock = typeof next === "function" ? next : () => Date.now();
}

let current = null;
const listeners = new Set();

/// The build in flight. Subscribers are told at once and on every change.
export const liveBuild = {
  subscribe(run) {
    run(current);
    listeners.add(run);
    return () => listeners.delete(run);
  },
};

function publish(value) {
  current = value;
  for (const run of [...listeners]) run(current);
}

/// @param {string} format
export function startBuild(format) {
  /** @type {BuildStep[]} */
  const steps = [];
  let nextId = 1;
  const copy = (step) => ({ ...step });
  publish({ format, steps: [] });
  // The store value is replaced on every change (a new array, so a consumer
  // sees it change); this build is still the live one while `latest` is it.
  let latest = current;
  const isLive = () => current === latest;
  const push = () => {
    if (!isLive()) return;
    publish({ format, steps: steps.map(copy) });
    latest = current;
  };

  return {
    begin({ kind, label, detail = "", reason = "" }) {
      /** @type {BuildStep} */
      const step = {
        id: nextId++, kind, label, detail, reason,
        status: "running", startedAt: clock(), endedAt: null, log: null, logName: null,
      };
      steps.push(step);
      push();
      return {
        update({ detail: next }) {
          if (step.status !== "running") return;
          step.detail = next ?? "";
          push();
        },
        /** @param {StepStatus} [status] @param {{ log?: string | null, logName?: string | null, reason?: string }} [options] */
        end(status = "done", { log = null, logName = null, reason: why = undefined } = {}) {
          if (step.status !== "running") return;
          step.status = status;
          step.endedAt = clock();
          if (log != null) step.log = log;
          if (logName != null) step.logName = logName;
          if (why != null) step.reason = why;
          push();
        },
      };
    },
    list() {
      return steps.map(copy);
    },
    finish() {
      if (isLive()) publish(null);
    },
  };
}
