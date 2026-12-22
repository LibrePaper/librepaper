// The Git panel's connection of a web project to a git repository, in the
// desktop app. The desktop app keeps a clone of the
// repository on this computer, or works in a repository folder the person
// chose. Push to repository, pull from repository and sync with origin each move
// changes one way between the project and the repository. This module decides nothing about files: it asks the
// desktop app, and says what the answer means.
//
// This module owns that state; the panel only reads it and calls the actions.
// A local repository is picked in two steps: `choose` asks the desktop app's
// folder chooser for a path and changes nothing else, then `connectLocal` with
// that path connects it. `connectLocal` with no path lets the desktop app open
// its own chooser.
//
// Signing in is two calls to the desktop app with the page between them. When the page has a session on the server, `approve`
// approves the code there, and this happens without the person's help: when the
// desktop app reports itself signed out, or refuses a transfer with a 401, the
// page signs it in quietly before the next step. The Sign in button is the
// fallback when the page has no session or the quiet sign-in fails. Otherwise
// the page opens the server's approval page in a new tab and asks the second
// call every few seconds until the code is approved.
import * as routes from "../desktop/connections.js";
import { LOGIN_PENDING } from "../desktop/connections.js";
import { m } from "../paraglide/messages.js";
import { createGitAdapter, GIT_PENDING_SEND, gitPendingId, gitReviewRequired, isGitSendPending, legacyGitReview } from "../sync/git.js";
import { createSync } from "../sync/orchestrator.js";

// How often the second call is repeated while the desktop app has not yet seen
// the approval, and how long to wait between.
const COMPLETE_ATTEMPTS = 5;
const COMPLETE_DELAY_MS = 800;

// The same call while the person approves the code in another tab: how often
// it is asked, and how many times before the sign-in is given up on.
const APPROVAL_POLL_MS = 3000;
const APPROVAL_ATTEMPTS = 200;

const INTERRUPTED = m.web_connection_interrupted_default();
const MERGED = m.web_connection_merged();

const realWait = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const realOpen = (/** @type {string} */ url) => { globalThis.open?.(url, "_blank", "noopener"); };

/// Whether the desktop app refused `login/complete` only because the code has
/// not been approved yet.
const isStaleReview = (/** @type {any} */ error) => error?.status === 409 && ["review-stale", "review-required"].includes(error.body?.reason);

const isPending = (/** @type {any} */ error) => error?.status === 400 && error?.body?.error === LOGIN_PENDING;

const paths = (/** @type {unknown} */ value) => (Array.isArray(value) ? value.map(String) : []);

/** The result of the most recent transfer in this session, for the panel's summary line. */
/** @typedef {{ action: "get" | "send" | "retry" | "merge" | "to-repository" | "to-project" | "first-sync" | "abort", ok: boolean, files: number, nothing: boolean, branch: string, at: number, detail: string }} LastOperation */

/** @typedef {{ command: string, ok: boolean, detail?: string }} Step */

/** One entry of the connection's activity log, as the desktop app keeps it.
 * Older entries keep their old action names: the log is read as it was written.
 * @typedef {{ action: "to-repository" | "to-project" | "pull-project" | "push-project" | "sync-origin" | "first-sync" | "abort" | "commit" | "connect", ok: boolean, at: string, summary: Record<string, any>, error?: string, steps: Step[] }} ActivityEntry */

/** `check` is the last `connections/check` answer and `steps` the commands the last transfer ran, failed or not.
 * `linkedTo` is the other project a refused Connect found the repository linked to, and `compareUrl` the page that opens a pull request after a review push.
 * `stopped` is set when a transfer stopped at conflicts: when (`at`, a timestamp, new for each stop) and which paths conflicted. `resume` names
 * that transfer, which `commitMerge` runs again once the merge is committed; a first sync still pending is finished with "merge" instead.
 * `stopped` is cleared by a commit, `resume` by an abort or a commit; both by a new connection.
 * @typedef {{ loaded: boolean, status: any, check: any, checkedAt: number, steps: Step[], linkedTo: string, compareUrl: string, activity: ActivityEntry[], busy: "" | "connect" | "connect-local" | "choose" | "check" | "to-repository" | "to-project" | "branch" | "first-sync" | "abort" | "commit" | "conflict" | "reveal" | "retry" | "resolve" | "login" | "disconnect", result: string | null, last: LastOperation | null, refusal: { reason: "changed" | "review-stale" | "review-required", paths: string[] } | { reason: "suggestion", path: string, action: "pull" | "push" } | { reason: "first-sync" } | { reason: "dirty", paths: string[] } | { reason: "review-moved" } | null, problem: string, signInHelp: { remote: string, detail: string } | null, interrupted: string, stopped: { at: number, paths: string[] } | null, resume: "to-repository" | "to-project" | "first-sync" | null }} WebConnectionState */

/** `flush` settles the editor's own edits on the server before a transfer reads
 * the project. `signedIn` is asked each time Sign in is pressed and each time a
 * quiet sign-in is considered: whether this page has a session on the server,
 * so the code can be approved here. `open`
 * shows a page in a new tab, and `origin` is the server the approval page is
 * found under when the desktop app does not name it.
 * @param {{ api?: typeof routes, project: string, flush?: () => Promise<void>, signedIn?: () => boolean | Promise<boolean>, approve?: (userCode: string) => Promise<void>, open?: (url: string) => void, origin?: string, wait?: (ms: number) => Promise<void> }} options */
export function createWebConnection({ api = routes, project, flush = async () => {}, signedIn = () => true, approve = async () => {}, open = realOpen, origin = globalThis.location?.origin ?? "", wait = realWait }) {
  const adapter = createGitAdapter({ api, project, flush });
  const sync = createSync(adapter);
  let reviewed = /** @type {ReturnType<typeof sync.review> | null} */ (null);
  /** @type {WebConnectionState} */
  let current = $state.raw({ loaded: false, status: null, check: null, checkedAt: 0, steps: [], linkedTo: "", compareUrl: "", activity: [], busy: "", result: null, last: null, refusal: null, problem: "", signInHelp: null, interrupted: "", stopped: null, resume: null });
  let generation = 0;
  let closed = false;
  let checkProblem = false;
  let pendingId = "";
  // The address last typed into Connect, which names the remote until the
  // status knows it.
  let address = "";
  // Repeats the last action, for Try again.
  let again = /** @type {(() => Promise<void>) | null} */ (null);
  // Repeats the transfer that stopped at conflicts, with the same arguments,
  // once the merge is committed. It is the closure behind `state.resume`.
  let repeat = /** @type {(() => Promise<void>) | null} */ (null);
  // Whether the quiet sign-in was tried on this connection and has not yet
  // succeeded, so it is not tried again.
  let quietTried = false;

  const set = (/** @type {Partial<WebConnectionState>} */ patch) => {
    if (!closed) current = { ...current, ...patch };
  };

  function invalidateCheck() {
    reviewed = null;
    sync.invalidate();
  }

  function recoverableSend(/** @type {any} */ status, authoritative = false) {
    const id = gitPendingId(status);
    if (id) {
      if (!current.interrupted || pendingId !== id) set({ interrupted: INTERRUPTED });
      pendingId = id;
    } else if (status && (authoritative || adapter.pendingIdSupported())) {
      pendingId = "";
      if (current.interrupted) set({ interrupted: "" });
    }
  }

  /// Reads where the project stands. An answer that arrives after a newer
  /// request was made is dropped, and so is one that overlaps an action, whose
  /// own answer is newer. No read starts while an action runs.
  async function refresh() {
    if (current.busy) return;
    const request = ++generation;
    try {
      const status = await sync.status();
      if (request === generation) {
        const previous = current.status;
        const targetChanged = previous && (previous.branch !== status?.branch || previous.path !== status?.path
          || previous.url !== status?.url || previous.clone_path !== status?.clone_path || Boolean(previous.merging) !== Boolean(status?.merging));
        if (targetChanged) invalidateCheck();
        set(targetChanged ? { loaded: true, status, check: null, checkedAt: 0 } : { loaded: true, status });
        recoverableSend(status, Boolean(targetChanged));
      }
      // A signed-out desktop app is signed in again in the background, when
      // the page has a session. Nothing waits for it.
      // It is not an action of the person's, so Try again keeps its target.
      if (request === generation && status?.signed_in === false) {
        const kept = again;
        void run("login", async () => { await quietSignIn(); }).finally(() => { again = kept; });
      }
    } catch (error) {
      if (request === generation) set({ loaded: true, problem: error?.message || m.web_connection_desktop_read_failed() });
    }
  }

  /// Runs one action while the panel is busy. A 401 means the sign-in is gone:
  /// when the page has a session, the desktop app is signed in again quietly
  /// and the action runs once more. Otherwise the panel asks for the sign-in
  /// again. A git failure to sign in fills `signInHelp`; any other failure is
  /// said as the desktop app said it. An action that moves files also gives
  /// its `last` label, so its failure is kept for the summary line.
  async function run(/** @type {WebConnectionState["busy"]} */ name, /** @type {() => Promise<void>} */ work, /** @type {LastOperation["action"] | null} */ action = null) {
    if (current.busy || closed) return;
    again = () => run(name, work, action);
    generation += 1;
    checkProblem = false;
    set({ busy: name, problem: "", signInHelp: null });
    try {
      try {
        await work();
      } catch (error) {
        if (error?.status !== 401) throw error;
        // The 401 is the desktop app's word that its sign-in is gone, whatever
        // the last status said.
        set({ status: { ...current.status, signed_in: false } });
        if (!(await quietSignIn())) throw error;
        // Signed in again: the action runs once. A second 401 is not retried.
        await work();
      }
    } catch (error) {
      keepSteps(error);
      let detail = "";
      if (error?.status === 401) {
        detail = m.web_connection_sign_in_again();
        set({ problem: detail, status: { ...current.status, signed_in: false } });
      } else if (error?.body?.reason === "auth") {
        detail = String(error.body.detail ?? "");
        set({ signInHelp: { remote: current.status?.url || address, detail } });
      } else {
        detail = error?.message || m.common_desktop_app_failed();
        set({ problem: detail });
      }
      if (action) set({ last: failure(action, detail) });
    } finally {
      set({ busy: "" });
    }
  }

  /// The summary of a transfer that did not finish, on the branch the panel
  /// knows.
  const failure = (/** @type {LastOperation["action"]} */ action, /** @type {string} */ detail) => /** @type {LastOperation} */ ({ action, ok: false, files: 0, nothing: false, branch: current.status?.branch || "", at: Date.now(), detail });

  /// A transfer that fails keeps the commands it ran, for the Commands section.
  function keepSteps(/** @type {any} */ error) {
    if (Array.isArray(error?.body?.steps)) set({ steps: error.body.steps });
  }

  /// A transfer that the repository's state refuses (a file the project
  /// changed, a suggestion still waiting, a first sync not done, uncommitted
  /// files, a review branch that moved) is an answer for the panel to show,
  /// not a failure. Returns whether the error was one of those.
  function refused(/** @type {any} */ error, /** @type {"pull" | "push"} */ action) {
    if (error?.status !== 409) return false;
    const reason = error.body?.reason;
    if (reason === "changed" || isStaleReview(error)) set({ refusal: { reason, paths: paths(error.body.paths) } });
    else if (reason === "dirty") set({ refusal: { reason, paths: paths(error.body.paths) } });
    else if (reason === "suggestion") set({ refusal: { reason, path: String(error.body.path ?? ""), action } });
    else if (reason === "first-sync" || reason === "review-moved") set({ refusal: { reason } });
    else return false;
    keepSteps(error);
    return true;
  }

  /// A pull or a push that an interrupted send to the project stops. The
  /// project holds a request that was posted and not confirmed, and every
  /// transfer is refused until it is settled, so the panel offers to retry just
  /// that. Returns whether the error was this one.
  function interruptedSend(/** @type {any} */ error, retryId = "") {
    if (!isGitSendPending(error)) return false;
    pendingId = gitPendingId(error.body) || retryId;
    set({ interrupted: String(error.body.error || error.message || INTERRUPTED) });
    return true;
  }

  /// The status an answer carries. Every route answers with it, but a status
  /// that is missing keeps the one the panel has.
  const statusOf = (/** @type {any} */ answer) => answer?.status ?? current.status;

  /// Names the repository branch an answer is about, when the status knows it.
  const branchOf = (/** @type {any} */ answer) => statusOf(answer)?.branch || "";

  /// How many files a send to the project carried.
  const filesOf = (/** @type {any} */ answer) => Number(answer.pushed?.files) || 0;

  /// The summary of a transfer that finished, from its answer.
  const finished = (/** @type {LastOperation["action"]} */ action, /** @type {any} */ answer, /** @type {number} */ files, /** @type {boolean} */ nothing) =>
    /** @type {LastOperation} */ ({ action, ok: true, files, nothing, branch: branchOf(answer), at: Date.now(), detail: "" });

  /// A Connect refused because the repository is linked to another project
  /// shows that project and offers to unlink. Returns whether the error was this.
  function linkedElsewhere(/** @type {any} */ error) {
    if (error?.status !== 409 || error.body?.reason !== "linked" || !error.body.linked_to) return false;
    set({ linkedTo: String(error.body.linked_to) });
    return true;
  }

  /// What a new connection or a disconnect leaves behind: no summary, no
  /// refusal, nothing fetched, no stopped transfer to resume.
  const fresh = (/** @type {any} */ status) => {
    repeat = null;
    checkProblem = false;
    pendingId = "";
    invalidateCheck();
    set({ status, result: null, last: null, refusal: null, check: null, checkedAt: 0, steps: [], linkedTo: "", compareUrl: "", activity: [], interrupted: "", stopped: null, resume: null });
    recoverableSend(status);
  };

  /// Reads the activity log. It is not an action: it runs while another one is
  /// busy, and a failure leaves the list as it was.
  async function loadActivity() {
    if (closed) return;
    try {
      const entries = await sync.history();
      if (Array.isArray(entries)) set({ activity: entries });
    } catch {
      // The log is a convenience; the panel works without it.
    }
  }

  /// Runs `work`, then reads the activity log whether it finished or failed,
  /// since the desktop app logs both.
  const logged = (/** @type {() => Promise<void>} */ work) => async () => {
    try {
      await work();
    } finally {
      await loadActivity();
    }
  };

  /// Connects the project to a repository the desktop app clones. With
  /// `unlink`, a link to another project is dropped first.
  const connect = async (/** @type {string} */ url, { unlink = false } = {}) => {
    address = url.trim();
    await run("connect", logged(async () => {
      set({ linkedTo: "" });
      if (current.status?.signed_in === false) await quietSignIn();
      try {
        fresh(await sync.connect(address, { unlink }));
      } catch (error) {
        if (!linkedElsewhere(error)) throw error;
      }
    }));
    await checkUsable();
  };

  /// Connects the project to a git repository on this computer, at the folder
  /// `choose` picked, or in the desktop app's own folder dialog when no path is
  /// given. A cancelled dialog answers the status as it was, so the panel stays
  /// as it was.
  const connectLocal = async (/** @type {string} */ path = "", { unlink = false } = {}) => {
    address = path;
    await run("connect-local", logged(async () => {
      set({ linkedTo: "" });
      if (current.status?.signed_in === false) await quietSignIn();
      try {
        fresh(await sync.connect(path, { local: true, unlink }));
      } catch (error) {
        if (!linkedElsewhere(error)) throw error;
      }
    }));
    await checkUsable();
  };

  /// Reads the comparison once a connection that can be used is made. The
  /// panel's own check waits for the page's first read to arrive, and by then
  /// the connect is still busy, so that check would be a no-op and no comparison
  /// would ever be read for a new connection.
  async function checkUsable() {
    const status = current.status;
    if (status?.connected && status?.signed_in !== false && !current.problem && !current.linkedTo) await check();
  }

  /// Asks the desktop app's folder chooser for a repository folder and resolves
  /// to the path picked, or "" when the chooser was cancelled or failed. A
  /// choice changes neither the status, the result nor the refusal.
  const choose = async () => {
    let chosen = "";
    await run("choose", async () => {
      const answer = /** @type {any} */ (await api.chooseLocalRepository(project));
      chosen = answer?.cancelled ? "" : String(answer?.path ?? "");
    });
    return chosen;
  };

  /// Fetches what the repository and the project hold, without changing the
  /// branch. Every transfer's list is built from it. With `branch`, a
  /// clone that waits for its first sync is switched to it first.
  /// With `quiet`, a background check: it is a no-op while another action is
  /// busy, and a failure is kept visible without keeping a stale comparison.
  const check = async (/** @type {string} */ branch = "", { quiet = false } = {}) => {
    if (!quiet) return run("check", () => loadCheck(branch));
    if (current.busy || closed) return;
    set({ busy: "check" });
    try {
      await loadCheck(branch);
    } catch {
      // loadCheck clears the old comparison and keeps the failure visible.
    } finally {
      set({ busy: "" });
    }
  };

  /// Reads the check and keeps the status it carries.
  async function loadCheck(/** @type {string} */ branch = "") {
    if (closed) return;
    let answer;
    try {
      reviewed = await sync.refresh(branch);
      answer = adapter.lastCheck;
    } catch (error) {
      invalidateCheck();
      checkProblem = true;
      set({ check: null, checkedAt: 0, problem: error?.message || m.common_desktop_app_failed() });
      throw error;
    }
    // When the comparison arrived, for Last checked: a tab that mounts later
    // must not stamp an older comparison as new.
    const checkedAt = Date.now();
    const patch = answer?.status
      ? { check: answer, status: answer.status, checkedAt }
      : { check: answer, checkedAt };
    if (checkProblem) {
      checkProblem = false;
      set({ ...patch, problem: "" });
    } else {
      set(patch);
    }
    recoverableSend(answer?.status);
  }

  /// Runs one transfer. The ones that read the project settle the editor's own
  /// edits first. The commands it ran are kept, and the check is read again
  /// after it finishes. A conflict stop is an answer carrying the merge status:
  /// it sets `stopped` with the conflicted paths, and keeps `resumeWith`, this
  /// same transfer with the same arguments, to run once the merge is committed.
  /// `say` turns the answer into the summary line and `last`.
  function transfer(/** @type {WebConnectionState["busy"]} */ name, /** @type {LastOperation["action"]} */ action, /** @type {"pull" | "push"} */ side, /** @type {Parameters<typeof sync.plan>[1]} */ options, /** @type {(answer: any) => { result: string, last: LastOperation }} */ say, /** @type {() => Promise<void>} */ resumeWith) {
    const review = reviewed;
    const check = current.check;
    return run(name, logged(async () => {
      set({ refusal: null, result: null, interrupted: "", steps: [], compareUrl: "" });
      let answer = /** @type {any} */ (null);
      try {
        if (check !== current.check || (!review && current.status?.features === 3)) throw gitReviewRequired();
        // Authentication can explicitly refuse the same transfer before any
        // writes. The retry runs with the original reviewed branch and files.
        sync.review(review ?? legacyGitReview());
        const plan = sync.plan(side === "push" ? "toProject" : "toTarget", { ...options, native: true });
        answer = await sync.apply(plan);
      } catch (error) {
        if (error?.stale || error?.code === "deletions") error = gitReviewRequired();
        const interrupted = interruptedSend(error);
        if (refused(error, side) || interrupted) {
          set({ last: null });
          if (interrupted && !pendingId && adapter.pendingIdSupported()) {
            try {
              recoverableSend(await sync.status(), true);
            } catch {
              // Keep the notice while the operation identity is unavailable.
            }
          }
          if ((current.refusal?.reason === "changed" || isStaleReview(error))) {
            // What the project holds moved, so the cached check is stale and is
            // cleared rather than shown.
            set({ check: null });
            try {
              await loadCheck();
            } catch {
              // The next check shows it.
            }
          }
          return;
        }
        throw error;
      }
      set({ steps: Array.isArray(answer.steps) ? answer.steps : [] });
      if (answer.stopped) {
        const stoppedStatus = statusOf(answer);
        const canResume = !current.check?.review_token && stoppedStatus?.features !== 3;
        repeat = canResume ? resumeWith : null;
        set({ status: stoppedStatus, result: null, last: null,
          stopped: { at: Date.now(), paths: paths(stoppedStatus?.merging?.conflicts) },
          resume: canResume ? /** @type {WebConnectionState["resume"]} */ (name) : null });
        return;
      }
      const { result, last } = say(answer);
      set({ status: statusOf(answer), result, last, compareUrl: answer.compare_url ? String(answer.compare_url) : "" });
      try {
        await loadCheck();
      } catch {
        // The transfer is done; the next check shows what it left.
      }
    }), action);
  }

  /// Push to repository: merges the project's versions into the branch and,
  /// for a remote, merges origin and pushes the branch to origin, or to the
  /// review branch with `target` "review". A stop at conflicts is settled one
  /// file at a time, then resumed with the same target.
  const pushRepository = (/** @type {"branch" | "review"} */ target = "branch", /** @type {string[]} */ reviewedDeletions = []) => {
    return transfer("to-repository", "to-repository", "pull", { target, reviewedDeletions }, (answer) => {
    const pushed = answer.pushed === "pushed";
    const moved = answer.merged === "merged" || answer.merged === "fast-forward";
    const result = pushed ? (target === "review" ? m.web_connection_origin_review_pushed() : m.web_connection_origin_pushed())
      : answer.merged === "merged" ? m.web_connection_pulled_project_merged()
      : answer.merged === "fast-forward" ? m.web_connection_pulled_project_fast_forward()
      : m.web_connection_repository_up_to_date();
    return { result, last: finished("to-repository", answer, 0, !pushed && !moved) };
    }, () => pushRepository(target));
  };

  /// Pull from repository: sends the branch's changes to the project as one
  /// version, after merging origin for a remote. `message` names the version;
  /// without it the commit summary does.
  const pullRepository = (/** @type {string} */ message = "", /** @type {string[]} */ reviewedDeletions = []) => {
    return transfer("to-project", "to-project", "push", { message, reviewedDeletions }, (answer) => {
    const files = Number(answer.pushed?.files) || 0;
    return { result: files ? m.web_connection_pushed_project_files({ count: files }) : m.web_connection_pushed_project_nothing(), last: finished("to-project", answer, files, files === 0) };
    }, () => pullRepository(message));
  };

  /// Reads one file of a move for the file view. It is not an action: it runs
  /// while a check is busy and does not set busy. Resolves to the answer, or to
  /// `{ problem }` when the call failed.
  const readFile = async (/** @type {string} */ path, /** @type {"incoming" | "outgoing"} */ side, reviewToken = "") => {
    try {
      // Older connections could open a file without a checked revision. The
      // current Git panel supplies the signed review from the file list.
      if (!reviewToken && !reviewed && current.status?.features !== 3) return await adapter.read(path, legacyGitReview().revision, side);
      if (reviewToken && reviewToken !== reviewed?.revision) throw gitReviewRequired();
      return await sync.read(path, reviewToken || reviewed?.revision, side);
    } catch (error) {
      return { problem: isStaleReview(error) || error?.stale ? m.gitsync_review_changed() : error?.message || m.common_desktop_app_failed() };
    }
  };

  /// Switches the repository to `branch`, then reads the check again. The
  /// status comes from the answer; the check, the refusal and the compare link
  /// of the old branch are dropped.
  const switchBranch = (/** @type {string} */ branch) => run("branch", async () => {
    const answer = await adapter.switchBranch(branch);
    invalidateCheck();
    set({ status: statusOf(answer), check: null, refusal: null, compareUrl: "", result: m.web_connection_branch_switched({ branch }) });
    try {
      await loadCheck();
    } catch {
      // The switch is done; the next check shows the branch.
    }
  });

  /// Does the first sync, keeping the repository's files, the project's, or
  /// merging line by line. After conflicts are settled it is called again with
  /// "merge" to finish.
  const firstSync = (/** @type {"repository" | "project" | "merge"} */ keep, /** @type {string} */ branch = "") => {
    const nativeAlternative = reviewed?.nativeAlternatives ? keep : undefined;
    return transfer("first-sync", "first-sync", "push", { firstSync: { keep, branch }, nativeAlternative }, (answer) => {
    const files = Number(answer.pushed?.files) || 0;
    return { result: files ? m.web_connection_first_sync_files({ count: files }) : m.web_connection_first_sync_done(), last: finished("first-sync", answer, files, files === 0) };
    }, () => firstSync("merge"));
  };

  /// Abandons the merge that stopped at conflicts, and the transfer it was
  /// going to resume.
  const abortMerge = (reviewToken = current.status?.merge_review_token) => run("abort", logged(async () => {
    repeat = null;
    set({ refusal: null, result: null, stopped: null, resume: null });
    const status = await adapter.abortMerge(reviewToken);
    set({ status, result: m.web_connection_aborted(), last: finished("abort", { status }, 0, false) });
    try {
      await loadCheck();
    } catch {
      // The merge is gone; the next check shows the rest.
    }
  }), "abort");

  /// Commits the merge once every conflict is settled. The desktop app refuses
  /// while a conflict is left, and answers a hook or signing failure as it
  /// came; the merge stays open then, so this can be pressed again. A commit
  /// that worked then finishes what stopped: a first sync that is still
  /// pending is finished with "merge", otherwise the kept transfer runs again.
  /// Both run after the commit's own action is over, since `run` is not
  /// re-entrant. A failed commit or a merge still open keeps the resume.
  const commitMerge = async (reviewToken = current.status?.merge_review_token) => {
    /** @type {any} */
    let after = null;
    await run("commit", logged(async () => {
      set({ refusal: null, result: null });
      const status = await adapter.commitMerge(reviewToken);
      after = status;
      set({ status, result: MERGED, last: finished("merge", { status }, 0, false), stopped: null });
      try {
        await loadCheck();
      } catch {
        // The merge is committed; the next check shows the rest.
      }
    }), "merge");
    if (!after || after.merging || closed || after.features === 3 || current.check?.review_token) return;
    const next = repeat;
    repeat = null;
    if (after.first_sync === true) {
      set({ resume: null });
      await firstSync("merge");
    } else if (next) {
      set({ resume: null });
      await next();
    }
  };

  /// Settles the interrupted send to the project and nothing else. It does not
  /// restart the pull or push that was stopped, because that one is refused
  /// until this settles. The person starts it again afterwards, and the line
  /// says so.
  const retryTransfer = () => {
    const id = pendingId;
    return run("retry", async () => {
      set({ refusal: null, result: null });
      if (!id && adapter.pendingIdSupported()) {
        recoverableSend(await sync.status(), true);
        throw gitReviewRequired();
      }
      let answer = /** @type {any} */ (null);
      try {
        answer = await sync.retry(id || GIT_PENDING_SEND);
      } catch (error) {
        if (error?.status === 409 && error.body?.reason === "pending-stale") {
          pendingId = "";
          try { recoverableSend(await sync.status(), true); } catch { /* a fresh status can recover the identity */ }
        } else {
          interruptedSend(error, id);
        }
        if (refused(error, "push")) {
          set({ last: null });
          return;
        }
        throw error;
      }
      const files = filesOf(answer);
      pendingId = "";
      set({ status: statusOf(answer), interrupted: "", result: files ? m.web_connection_retry_files({ count: files }) : m.web_connection_retry_nothing(), last: finished("retry", answer, files, files === 0) });
      try {
        await loadCheck();
      } catch {
        // The interrupted send is settled and the failure belongs to the new check.
      }
    }, "retry");
  };

  /// The status after a file of a merge is settled. The merge is committed
  /// by `commitMerge`, not here.
  const settled = (/** @type {any} */ status) => set({ status, result: null });

  /// Keeps one side of the lines that conflict in a file during a merge:
  /// `incoming` is the side being merged in, `current` is the branch.
  const resolve = async (/** @type {string} */ path, /** @type {"incoming" | "current"} */ keep, /** @type {string} */ revision) => {
    let resolved = false;
    await run("resolve", async () => {
      settled(await adapter.resolveConflict(path, keep, revision));
      resolved = true;
    }, "merge");
    return resolved;
  };

  /// Reads a conflicted file for the editor. Some unreadable files can still
  /// be settled as a whole when the refusal includes its current revision.
  const readConflict = async (/** @type {string} */ path) => {
    let answer = /** @type {any} */ (null);
    await run("conflict", async () => {
      try {
        answer = await adapter.readConflict(path);
      } catch (error) {
        const reason = error?.body?.reason;
        const revision = error?.body?.revision;
        if (["binary", "too-large", "not-text"].includes(reason) && typeof revision === "string" && revision) {
          answer = {
            path,
            revision,
            wholeFile: true,
            explanation: reason === "too-large" ? m.gitfileworkspace_too_large() : m.gitfileworkspace_binary(),
          };
          return;
        }
        throw error;
      }
    });
    return answer;
  };

  /// Saves a conflicted file as edited. Resolves to whether it was saved.
  const saveConflict = async (/** @type {string} */ path, /** @type {string} */ text, /** @type {string} */ revision) => {
    let saved = false;
    await run("conflict", async () => {
      if (!revision) throw new Error(m.desktopmismatch_feature_outdated());
      settled(await adapter.saveConflict(path, text, revision));
      saved = true;
    });
    return saved;
  };

  /// Opens the repository folder in the system file manager.
  const reveal = () => run("reveal", async () => {
    await api.revealConnection(project);
  });

  /// Finishes the sign-in with the page's session: asks the desktop app for a
  /// device code, approves it here, and completes it. Resolves to the new
  /// status. It does not touch the busy state; the caller does.
  async function handshake() {
    const started = await api.loginConnection(project);
    await approve(started.user_code);
    return complete(started.authorization_id);
  }

  /// Signs the desktop app in without the person's help, when the page has a
  /// session on the server. It does nothing unless the status says signed out,
  /// the connection is open and the page has a session. It tries once per
  /// connection until a sign-in succeeds. Resolves to whether it signed in; a
  /// failure is swallowed, and the panel's Sign in button stays as the fallback.
  async function quietSignIn() {
    if (current.status?.signed_in !== false || closed || quietTried) return false;
    try {
      if (!(await signedIn())) return false;
      quietTried = true;
      const status = await handshake();
      quietTried = false;
      generation += 1;
      set({ status, problem: "" });
      return true;
    } catch {
      return false;
    }
  }

  /// Finishes the sign-in. The page approves the code itself when it has a
  /// session on the server; otherwise it waits for the approval in another tab.
  const login = () => run("login", async () => {
    if (await signedIn()) {
      const status = await handshake();
      quietTried = false;
      generation += 1;
      set({ status });
      return;
    }
    // No session here to approve with, so the server's own page does it.
    const started = await api.loginConnection(project);
    open(started.verification_url || verificationUrl(started.user_code));
    const status = await awaitApproval(started.authorization_id);
    if (status) {
      quietTried = false;
      generation += 1;
      set({ status });
    }
  });

  /// Asks the desktop app to finish the sign-in. It refuses while the approval
  /// has not reached it yet, so that refusal is tried again a few times.
  async function complete(/** @type {string} */ authorizationId) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await api.loginConnectionComplete(project, authorizationId);
      } catch (error) {
        if (!isPending(error) || closed || attempt === COMPLETE_ATTEMPTS) throw error;
        await wait(COMPLETE_DELAY_MS);
      }
    }
  }

  /// Asks the desktop app to finish the sign-in every few seconds while the
  /// person approves the code in another tab. Answers null when the panel is
  /// gone, and throws when the code is not approved within the limit.
  async function awaitApproval(/** @type {string} */ authorizationId) {
    for (let attempt = 1; attempt <= APPROVAL_ATTEMPTS; attempt += 1) {
      await wait(APPROVAL_POLL_MS);
      if (closed) return null;
      try {
        return await api.loginConnectionComplete(project, authorizationId);
      } catch (error) {
        if (!isPending(error)) throw error;
      }
    }
    throw new Error(m.web_connection_code_not_approved());
  }

  /// Where the server asks the person to approve a code, when the desktop app
  /// did not say.
  const verificationUrl = (/** @type {string} */ userCode) => `${origin.replace(/\/+$/, "")}/auth/device?code=${encodeURIComponent(userCode)}`;

  /// Forgets the link. The copy on this computer, a local folder included, and
  /// the project stay as they are. With `unlink`, a local folder also loses
  /// the refs the link left in it.
  const disconnect = ({ unlink = false } = {}) => run("disconnect", async () => {
    fresh(await sync.disconnect({ unlink }));
  });

  /// Repeats the action that failed, after the sign-in help has been read.
  const retry = () => again?.();

  const dismiss = () => set({ signInHelp: null });

  function dispose() {
    closed = true;
    generation += 1;
    invalidateCheck();
  }

  return {
    get state() { return current; },
    get review() { return reviewed; },
    refresh,
    connect,
    connectLocal,
    choose,
    check,
    loadActivity,
    readIgnore: sync.readIgnore,
    saveIgnore: (/** @type {string} */ text, /** @type {string} */ revision) => sync.saveIgnore(text, revision),
    pushRepository,
    pullRepository,
    readFile,
    switchBranch,
    /** Whether the desktop app has the panel's routes; the panel is shown only then. */
    get supported() { return api.panelSupported ? api.panelSupported() : true; },
    firstSync,
    abortMerge,
    commitMerge,
    retryTransfer,
    resolve,
    readConflict,
    saveConflict,
    reveal,
    login,
    disconnect,
    retry,
    dismiss,
    dispose,
  };
}
