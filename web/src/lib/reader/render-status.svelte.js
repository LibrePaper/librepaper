// Reactive status associated with the render coordinator. FramePreview owns
// the replayable HTML/PDF payload; this controller owns the UI-facing state
// around attempts and the one-shot DOCX artifact.
export function createRenderStatus() {
  const state = $state({
    compiling: false,
    failure: false,
    failureReason: "",
    lastLatexResult: null,
    // The tool's full output for the last render that produced one, whatever
    // the format; LaTeX keeps its richer `lastLatexResult` alongside it.
    lastLog: "",
    // The steps of the last build (see build-steps.js), for every format.
    lastSteps: [],
    docxArtifact: null,
  });

  return {
    state,
    begin({ clearFailure = false } = {}) {
      state.compiling = true;
      if (clearFailure) state.failure = false;
    },
    finish() { state.compiling = false; },
    succeeded() {
      state.failure = false;
      state.failureReason = "";
    },
    failed(reason) {
      state.failure = true;
      state.failureReason = String(reason || "");
    },
    resetFailure() {
      state.failure = false;
      state.failureReason = "";
    },
    recordLatex(result) { state.lastLatexResult = result; },
    recordLog(log) { state.lastLog = log || ""; },
    recordSteps(steps) { state.lastSteps = Array.isArray(steps) ? steps : []; },
    recordDocx(value) { state.docxArtifact = value; },
    clearDocx() { state.docxArtifact = null; },
  };
}
