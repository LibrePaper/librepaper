/**
 * @typedef {"toProject" | "toTarget"} SyncDirection
 * @typedef {"import" | "export" | "deleteLocal" | "deleteRemote" | "combined" | "skip"} SyncAction
 * @typedef {"import" | "export" | "deletedLocal" | "deletedRemote" | "conflict" | "combined" | "same" | "blocked"} SyncKind
 * @typedef {{path?: string, hash?: string, blocked?: boolean, [key: string]: any}} SyncFile
 * The adapter reports `kind`; the orchestrator alone fills in `action` and
 * `emptyTarget`. Adapters leave ignored files out. A `combined` row is a file
 * both sides changed in different places: it moves in either direction, with
 * no choice and no deletion.
 * @typedef {{
 *   path: string,
 *   kind: SyncKind,
 *   action?: SyncAction | null,
 *   local?: SyncFile | boolean | null,
 *   remote?: SyncFile | boolean | null,
 *   emptyTarget?: boolean,
 *   choiceRevision?: string,
 *   [key: string]: any,
 * }} SyncRow
 * @typedef {ReadonlyMap<string, SyncAction | null>} SyncChoices
 * `transfers` is for a target that moves everything in a direction at once or
 * nothing (Git): it lists the rows of each direction. `uncommitted` lists the files
 * the target cannot compare until the person commits them.
 * @typedef {{
 *   revision: string,
 *   rows?: readonly SyncRow[],
 *   emptyTarget?: boolean,
 *   unavailable?: boolean,
 *   transfers?: {toProject?: readonly SyncRow[], toTarget?: readonly SyncRow[]},
 *   uncommitted?: readonly string[],
 *   [key: string]: any,
 * }} SyncSnapshot
 * @typedef {Readonly<SyncSnapshot & {rows: readonly Readonly<SyncRow>[]}>} SyncReview
 * @typedef {{
 *   reviewedDeletions?: Iterable<string>,
 *   message?: string,
 *   [key: string]: any,
 * }} SyncPlanOptions
 * @typedef {Readonly<{
 *   operationId: string,
 *   direction: SyncDirection,
 *   revision: string,
 *   message: string,
 *   rows: readonly Readonly<SyncRow>[],
 *   deletions: readonly string[],
 *   options: Readonly<Record<string, any>>,
 *   snapshot: SyncReview,
 * }>} SyncPlan
 * @typedef {{
 *   operationId: string,
 *   completed: number,
 *   total: number,
 *   failedPath?: string | null,
 *   phase: "applying" | "retrying" | "complete" | "stopped" | "failed" | "cancelled",
 * }} SyncProgress
 * @typedef {{onProgress?: (progress: SyncProgress) => void}} SyncOperationOptions
 * @typedef {{
 *   signal: AbortSignal,
 *   onProgress: (progress: Partial<Pick<SyncProgress, "completed" | "total" | "failedPath">>) => void,
 *   plan?: SyncPlan,
 * }} SyncOperationContext
 * The panel reads this from status(); a target may add its own details. Every
 * field but `connected` can be left out. `pending_id` names an interrupted
 * transfer to retry.
 * @typedef {{
 *   connected: boolean, root?: string | null, signed_in?: boolean,
 *   missing?: boolean, pending_id?: string, [key: string]: any,
 * }} SyncStatus
 * `recover: true` means the target remembers an interrupted transfer itself, so
 * retry() takes the pending id its status reports, also after a reload.
 * `cancel: false` means a dispatched transfer cannot be stopped (default true).
 * @typedef {{
 *   recover?: boolean,
 *   cancel?: boolean,
 *   connect: (...args: any[]) => any,
 *   disconnect: (...args: any[]) => any,
 *   status: () => SyncStatus | Promise<SyncStatus>,
 *   snapshot: (...args: any[]) => SyncSnapshot | Promise<SyncSnapshot>,
 *   read: (path: string, revision: string, ...args: any[]) => any,
 *   apply: (plan: SyncPlan, operation: SyncOperationContext) => any,
 *   history: (...args: any[]) => any,
 *   recordHistory?: (plan: SyncPlan) => void | Promise<void>,
 *   retry: (operationId: string, operation: SyncOperationContext) => any,
 *   readIgnore?: (...args: any[]) => any,
 *   saveIgnore?: (text: string, revision: string | null, ...args: any[]) => any,
 * }} SyncAdapter
 * A target that keeps its ignore rules elsewhere leaves out the last two.
 *
 * The adapter pins snapshot revisions to its target and validates them before reads
 * and writes. It checks provider preconditions at the point of mutation, including
 * on recovery. A cancelled operation settles only after any dispatched write finishes.
 */

export {};
