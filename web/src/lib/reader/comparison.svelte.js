// The comparison the editor area shows in place of its source: a version of
// the history. Starting one keeps the editor area as it was, so
// that ending it can put that back.
//
// The module owns which comparison is open and the view it saved. It does not
// read or write the Reader: the Reader hands in the function that reads its
// state when a comparison starts, and puts the saved view back itself when
// one ends.

/** @typedef {"" | "history"} ComparisonKind */

/** @returns {{ readonly kind: ComparisonKind, begin: (kind: ComparisonKind, save: () => object) => void, end: () => object | null }} */
export function createComparison() {
  /** @type {ComparisonKind} */
  let kind = $state("");
  let saved = null;
  return {
    get kind() { return kind; },
    // A comparison already open keeps the view from before it started.
    // Moving from one version to another is not a new comparison, and must
    // not save the comparison's own view as the one to return to.
    begin(next, save) {
      if (!kind) saved = save();
      kind = next;
    },
    // The saved view, once. Null when nothing was open.
    end() {
      if (!kind) return null;
      const view = saved;
      kind = "";
      saved = null;
      return view;
    },
  };
}

// Incoming/outgoing files and merge conflicts both occupy the source pane.
// A conflict can replace a read-only file, and owns the pane until resolved.
/** @typedef {{ kind: "conflict", path: string } | { kind: "file", path: string, side: "incoming" | "outgoing" }} GitWorkspace */
/** @typedef {{ layout: string }} WorkspaceLayout */
export function createGitWorkspace() {
  /** @type {GitWorkspace | null} */
  let current = $state.raw(null);
  let splitForGit = false;

  /** @param {WorkspaceLayout} arrangement @param {boolean} compact */
  function restoreLayout(arrangement, compact) {
    if (splitForGit && !compact && arrangement.layout === "split") arrangement.layout = "document";
    splitForGit = false;
  }

  return {
    get current() { return current; },
    /** @param {GitWorkspace} next @param {WorkspaceLayout} arrangement @param {boolean} compact @param {() => void} closeComparison */
    open(next, arrangement, compact, closeComparison) {
      if (current?.kind === "conflict" && next.kind === "file") return false;
      if (current?.kind === "file" && next.kind === "conflict") {
        current = null;
        restoreLayout(arrangement, compact);
      }
      closeComparison();
      current = next;
      if (!compact && arrangement.layout === "document") {
        splitForGit = true;
        arrangement.layout = "split";
      }
      return true;
    },
    /** @param {GitWorkspace["kind"]} kind @param {WorkspaceLayout} arrangement @param {boolean} compact */
    close(kind, arrangement, compact) {
      if (current?.kind !== kind) return false;
      current = null;
      restoreLayout(arrangement, compact);
      return true;
    },
  };
}
