/**
 * @typedef {"toProject" | "toTarget"} SyncDirection
 * @typedef {"import" | "export" | "deleteLocal" | "deleteRemote" | "skip"} SyncAction
 * @typedef {"import" | "export" | "deletedLocal" | "deletedRemote" | "conflict" | "same" | "blocked"} SyncKind
 * @typedef {{path?: string, hash?: string, blocked?: boolean, [key: string]: any}} SyncFile
 * The adapter reports `kind`; the orchestrator alone fills in `action` and
 * `emptyTarget`. Adapters leave ignored files out.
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
 * @typedef {{path: string, action?: SyncAction | null}} SyncChoice
 * @typedef {ReadonlyMap<string, SyncAction | null> | readonly SyncChoice[]} SyncChoices
 * `transfers` is for a target that moves everything in a direction at once or
 * nothing (Git): it lists the rows of each direction.
 * @typedef {{
 *   revision: string,
 *   rows?: readonly SyncRow[],
 *   emptyTarget?: boolean,
 *   unavailable?: boolean,
 *   transfers?: {toProject?: readonly SyncRow[], toTarget?: readonly SyncRow[]},
 *   [key: string]: any,
 * }} SyncSnapshot
 * @typedef {Readonly<SyncSnapshot & {rows: readonly Readonly<SyncRow>[]}>} SyncReview
 * @typedef {{
 *   rows?: SyncChoices,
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
 * @typedef {{
 *   connect: boolean, disconnect: boolean, read: boolean, history: boolean,
 *   ignore: boolean, retry: boolean, recover: boolean, cancel: boolean,
 * }} SyncCapabilities
 * The panel reads this from status(); a target may add its own details. Every
 * field but `connected` can be left out, and so can status() itself when there
 * is nothing to connect. `pending_id` names an interrupted transfer to retry.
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
 *   connect?: (...args: any[]) => any,
 *   disconnect?: (...args: any[]) => any,
 *   status?: () => SyncStatus | Promise<SyncStatus>,
 *   snapshot: (...args: any[]) => SyncSnapshot | Promise<SyncSnapshot>,
 *   read?: (path: string, revision: string, ...args: any[]) => any,
 *   apply: (plan: SyncPlan, operation: SyncOperationContext) => any,
 *   history?: (...args: any[]) => any,
 *   recordHistory?: (plan: SyncPlan) => void | Promise<void>,
 *   retry?: (operationId: string, operation: SyncOperationContext) => any,
 *   readIgnore?: (...args: any[]) => any,
 *   saveIgnore?: (text: string, revision: string | null, ...args: any[]) => any,
 * }} SyncAdapter
 *
 * The adapter pins snapshot revisions to its target and validates them before reads
 * and writes. It checks provider preconditions at the point of mutation, including
 * on recovery. A cancelled operation settles only after any dispatched write finishes.
 */

export {};
