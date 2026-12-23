// The comparison the editor area shows in place of its source: a version of
// the history. Starting one keeps the editor area as it was, so
// that ending it can put that back.
//
// The module owns which comparison is open and the view it saved. It does not
// read or write the Reader: the Reader hands in the function that reads its
// state when a comparison starts, and puts the saved view back itself when
// one ends.

/** @template {object} View @param {() => View} save */
export function createComparison(save) {
  /** @type {View | null} */
  let saved = $state.raw(null);
  return {
    get active() { return saved !== null; },
    // Moving between versions keeps the view from before the comparison.
    begin() { saved ??= save(); },
    end() {
      const view = saved;
      saved = null;
      return view;
    },
  };
}

// A sync target's incoming or outgoing file occupies the source pane.
/** @typedef {{ old?: string | null, new?: string | null, binary?: boolean, too_large?: boolean, problem?: string }} SyncFileDiff */
/** @typedef {{ path: string, says: string, oldLabel: string, newLabel: string, read: () => Promise<SyncFileDiff>, valid: () => boolean }} SyncFile */
/** @typedef {{ layout: string }} WorkspaceLayout */
export function createGitWorkspace() {
  /** @type {SyncFile | null} */
  let current = $state.raw(null);
  let splitForGit = false;

  /** @param {WorkspaceLayout} arrangement @param {boolean} compact */
  function restoreLayout(arrangement, compact) {
    if (splitForGit && !compact && arrangement.layout === "split") arrangement.layout = "document";
    splitForGit = false;
  }

  return {
    get current() { return current; },
    /** @param {SyncFile} next @param {WorkspaceLayout} arrangement @param {boolean} compact @param {() => void} closeComparison */
    open(next, arrangement, compact, closeComparison) {
      closeComparison();
      current = next;
      if (!compact && arrangement.layout === "document") {
        splitForGit = true;
        arrangement.layout = "split";
      }
    },
    /** @param {WorkspaceLayout} arrangement @param {boolean} compact */
    close(arrangement, compact) {
      if (!current) return false;
      current = null;
      restoreLayout(arrangement, compact);
      return true;
    },
  };
}
