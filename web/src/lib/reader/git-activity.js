// Interpret route facts at the presentation boundary. The persisted action
// stays available on the original entry.
/** @typedef {"to-repository" | "to-project"} TransferDirection */
/** @typedef {{direction?: TransferDirection, icon: string}} ActionPresentation */
/** @type {ReadonlyMap<string, ActionPresentation>} */
const presentationByAction = new Map([
  ["to-repository", { direction: "to-repository", icon: "arrow-up" }],
  ["pull-project", { direction: "to-repository", icon: "arrow-up" }],
  ["to-project", { direction: "to-project", icon: "arrow-down" }],
  ["push-project", { direction: "to-project", icon: "arrow-down" }],
  ["sync-origin", { icon: "arrow-up-down" }],
  ["first-sync", { icon: "arrow-up-down" }],
  ["connect", { icon: "link" }],
  ["commit", { icon: "git-merge" }],
  ["abort", { icon: "git-merge" }],
]);

/**
 * @typedef {{stopped?: string, pushed?: string | {files?: number, nothing?: boolean} | null,
 * merged?: string, files?: number, nothing?: boolean, target?: string, compare_url?: string | null}} GitSummary
 * @typedef {{
 *   kind: "unchanged" | "transferred" | "conflicts" | "refused" | "failed"
 * } | {
 *   kind: "unclassified", completedAction: boolean
 * }} GitOutcome
 */

/**
 * @param {{action: string, ok?: boolean, summary?: GitSummary | null, reason?: string, status?: number}} entry
 * `reason` and HTTP `status` are available on route failures but omitted from activity history.
 */
export function presentGitActivity({ action, ok, summary, reason, status }) {
  const { direction, icon } = presentationByAction.get(action) ?? {};
  const done = summary ?? {};
  const nested = typeof done.pushed === "object" ? done.pushed : null;
  const files = done.files ?? nested?.files;
  const details = { direction, icon, done, files };
  /** @type {GitOutcome} */
  let outcome;
  if (done.stopped === "conflicts") outcome = { kind: "conflicts" };
  // A structured client rejection denotes a precondition. Remote command
  // failures also carry a reason, but use a gateway error status.
  else if (typeof status === "number" && status >= 400 && status < 500 && typeof reason === "string" && reason.trim()) outcome = { kind: "refused" };
  else if (ok === false) outcome = { kind: "failed" };
  else if (ok === true && direction) {
    const counts = [done.files, nested?.files];
    const moved = counts.some((count) => typeof count === "number" && Number.isInteger(count) && count > 0)
      || done.pushed === "pushed" || done.merged === "merged" || done.merged === "fast-forward";
    const nothing = counts.includes(0) || done.nothing === true || nested?.nothing === true;
    // One stage can be up to date while another stage of the transfer moves files.
    const upToDate = done.pushed === "up-to-date" || done.merged === "up-to-date";
    if (moved && !nothing) outcome = { kind: "transferred" };
    else if (!moved && (nothing || upToDate)) outcome = { kind: "unchanged" };
    else outcome = { kind: "unclassified", completedAction: false };
  } else {
    outcome = { kind: "unclassified", completedAction: ok === true && !!icon };
  }
  return { ...details, outcome };
}
