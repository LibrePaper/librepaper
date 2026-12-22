/**
 * @typedef {"toProject" | "toTarget"} SyncDirection
 * @typedef {"import" | "export" | "deleteLocal" | "deleteRemote" | "skip"} SyncAction
 * @typedef {{path?: string, hash?: string, kind?: string, blocked?: boolean, [key: string]: any}} SyncFile
 * @typedef {{
 *   path: string,
 *   kind: string,
 *   action?: SyncAction | string | null,
 *   local?: SyncFile | boolean | null,
 *   remote?: SyncFile | boolean | null,
 *   allowedActions?: readonly SyncAction[],
 *   emptyTarget?: boolean,
 *   ignored?: boolean,
 *   choiceRevision?: string,
 *   [key: string]: any,
 * }} SyncRow
 * @typedef {{path: string, action?: string | null}} SyncChoice
 * @typedef {ReadonlyMap<string, string | null> | readonly SyncChoice[]} SyncChoices
 * @typedef {{
 *   revision: string,
 *   rows?: readonly SyncRow[],
 *   project?: readonly (SyncFile & {path: string})[],
 *   target?: readonly (SyncFile & {path: string})[],
 *   base?: Record<string, string | {hash: string}>,
 *   ignored?: Iterable<string> | ((path: string) => boolean),
 *   emptyTarget?: boolean,
 *   unavailable?: boolean,
 *   native?: boolean,
 *   nativeRows?: Partial<Record<SyncDirection, readonly SyncRow[]>>,
 *   nativeAlternatives?: Record<string, Partial<Record<SyncDirection, readonly SyncRow[]>>>,
 *   nativeDeletions?: Partial<Record<SyncDirection, readonly string[]>>,
 *   [key: string]: any,
 * }} SyncSnapshot
 * @typedef {Readonly<SyncSnapshot & {rows: readonly Readonly<SyncRow>[]}>} SyncReview
 * @typedef {{
 *   rows?: SyncChoices,
 *   reviewedDeletions?: Iterable<string>,
 *   message?: string,
 *   nativeAlternative?: string,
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
 *   connect?: boolean, disconnect?: boolean, read?: boolean, history?: boolean,
 *   ignore?: boolean, retry?: boolean, cancel?: boolean, pull?: boolean, push?: boolean,
 *   recover?: boolean, [key: string]: any,
 * }} SyncCapabilities
 * @typedef {{
 *   capabilities: () => SyncCapabilities,
 *   connect?: (...args: any[]) => any,
 *   disconnect?: (...args: any[]) => any,
 *   status?: (...args: any[]) => any,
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
