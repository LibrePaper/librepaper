# One sync workflow for Dropbox, Git and folders

The original design was agreed on 2026-12-21 against `dev` at `f7993e68b`
and PR #168. Related issues are #68, #104 and #170.

Sections 5 and 8 describe the development implementation. Section 7 records
the shared requirements, implemented safeguards and remaining recovery gaps.
The rest of this document retains the agreed product design and rollout plan,
including proposed behavior and experiments marked **To verify**.

## Contents

1. [Summary](#1-summary)
2. [Decisions](#2-decisions)
3. [Goals and non-goals](#3-goals-and-non-goals)
4. [Terms and directions](#4-terms-and-directions)
5. [What exists today](#5-what-exists-today)
6. [The Sync panel](#6-the-sync-panel)
7. [The shared change model](#7-the-shared-change-model)
8. [Web architecture](#8-web-architecture)
9. [Dropbox](#9-dropbox)
10. [Server changes](#10-server-changes)
11. [Git](#11-git)
12. [Folder on this computer](#12-folder-on-this-computer)
13. [Desktop protocol](#13-desktop-protocol)
14. [The shared conflict list and uploads](#14-the-shared-conflict-list-and-uploads)
15. [Permissions, security and privacy](#15-permissions-security-and-privacy)
16. [Refusals and errors](#16-refusals-and-errors)
17. [Interface text](#17-interface-text)
18. [Work plan](#18-work-plan)
19. [Tests](#19-tests)
20. [Compatibility and rollback](#20-compatibility-and-rollback)
21. [Risks](#21-risks)
22. [Open questions](#22-open-questions)

## 1. Summary

A project has one **Sync** panel. The person picks where to sync from a
dropdown, sees what differs, and moves changes one way at a time:

- **Pull to LibrePaper** brings the target's changes into the project.
- **Push to Dropbox**, **Push N files to Git** or **Push to folder** sends the
  project's changes to the target.
- A file changed on both sides is settled per file, with a diff. Whole-file conflicts default to
  **Skip**. Git merges still require explicit resolution.

The product design names four targets. The implementation groups the two Git
targets under one adapter and registry entry, alongside Dropbox and Local
folder. See section 8.3 for current availability and defaults. Transfers are
manual.

## 2. Decisions

### Agreed

| # | Decision |
| --- | --- |
| A1 | One workflow and one panel for all four targets. |
| A2 | The actions are **Pull to LibrePaper** and **Push to [target]**. Git names the branch. |
| A3 | Conflicts are resolved per file, with a diff where the file is text. |
| A4 | Target names and order: Dropbox, Git on a server, Git on this computer, Folder on this computer. |
| A5 | On the website the last three are greyed out. The dropdown ends with "Git and folder sync need the desktop app.", where "desktop app" is a link. |
| A6 | A transfer moves everything in its list. Skipped conflicts belong to neither list. Only file types LibrePaper supports are synced. |
| A7 | A transfer that deletes files asks first and names them, for all four targets. |
| A8 | One active target per project on each computer. Switching does not disconnect the other one, except as noted in 11.1. |
| A9 | Skipped whole-file conflicts do not block Pull or Push. An open Git merge still needs resolution. Publishing to a separate new Git branch is a reviewed exception; it does not change the normal baseline or selection. |
| A10 | For signed-in people, the server stores Dropbox sync history: folder path, file paths, fingerprints and dates. Never file contents or a Dropbox credential. |
| A11 | A `.librepaperignore` file at the top of a target, with `.gitignore` syntax, keeps files out. The shared Ignore tab edits it for all targets. See [7.5](#75-ignored-files). |
| A12 | Push never waits for pending suggestions. It sends the accepted text. Pull waits only when it would change a file that has them. |
| A13 | Dropbox asks for access to the whole account, because an app folder cannot sync a folder that already exists or is shared with a coauthor. |
| A14 | #168 is not merged as a separate panel. Its code may be reused or rewritten, whichever is simpler for each part. |
| A15 | This spec replaces #68, which is closed. Automatic sync is not planned. |

| # | Decision | Why |
| --- | --- | --- |
| P1 | Conflicts have their own section, **File conflicts**. Choosing a side updates the relevant button count in place. | A conflict belongs to neither direction until a side is chosen. |

## 3. Goals and non-goals

**Goals**

- A person who has never used Git can bring in a file from Dropbox and settle a
  conflict without documentation.
- Learning one target teaches the others.
- A new target fits the existing panel and shared workflow through an adapter
  and registration. Every adapter must pass every shared contract case.
- No transfer silently overwrites or deletes work on either side.
- Authors can publish project edits on a new branch without first merging
  upstream changes, then reconcile in Git and pull the merged result.
- Everything Git can do today still works: branches, review branches, the
  line-level conflict editor, first sync, activity history.

**Non-goals**

- Automatic or continuous sync. Issue #68 asked for it. This manual workflow
  replaces that request.
- Merging lines for Dropbox and folders. A conflict there is settled by whole
  file.
- Native adapters for additional providers in this rollout. Google Drive and
  WebDAV are future examples. A folder kept by OneDrive, Google Drive, iCloud,
  Nextcloud or Syncthing can use Folder on this computer.
- Server-held provider credentials.
- Changing the `librepaper pull` and `librepaper push` commands, except that they
  obey `.librepaperignore`.
- Changing the GitHub Action.

## 4. Terms and directions

| Term | Meaning |
| --- | --- |
| **Project** | The LibrePaper project, shown to people as "LibrePaper". |
| **Target** | The Dropbox folder, Git repository or local folder it syncs with. |
| **Baseline** | What each side held for each file when the two last agreed. |
| **Check** | A comparison of project, target and baseline. It changes no files on either side. |
| **Pull** | Target to project. |
| **Push** | Project to target. |

**The Rust sync crate and command line use the opposite words**, because they
speak from the folder's point of view. This is the easiest mistake to make when
implementing the spec.

| Panel action | Desktop route today | `librepaper-sync` function | Command line |
| --- | --- | --- | --- |
| Pull to LibrePaper | `connections/to-project` | `push` | `librepaper push` |
| Push to Git or folder | `connections/to-repository` | `pull` | `librepaper pull` |

New web and desktop code names directions `to-project` and `to-target`, never
bare `pull` or `push`. Existing names stay where a wire format or a released
command depends on them.

## 5. What exists today

| Piece | Where | State |
| --- | --- | --- |
| Shared Sync panel | `web/src/components/reader/Git.svelte`, `git/*` | Sync, History and Ignore tabs, registry-driven target selection and reviewed transfers |
| Git controller | `web/src/lib/reader/web-connection.svelte.js` | Check, transfers, conflicts, sign-in, retry |
| Last push received | `web/src/lib/reader/web-git.svelte.js` | Works on the website, including for the GitHub Action |
| Conflict editor | `git/GitConflictWorkspace.svelte` | Line-level, for merges Git has stopped |
| Diff viewer | `git/GitFileWorkspace.svelte`, `MergeEditor.svelte` | Read-only comparison in the editor area |
| Dropbox client | `web/src/lib/dropbox/api.js` | OAuth with PKCE, list, download, upload, delete, all checked by revision |
| Dropbox comparison | `web/src/lib/dropbox/plan.js` | Three-way comparison, with Dropbox identity and revision checks in transfer.js |
| Dropbox transfer | `web/src/lib/dropbox/transfer.js` | Separate reviewed pulls and pushes, revision checks, progress on partial writes |
| Desktop connections | `crates/librepaper-companion/src/local/service/` | Managed Git clones, chosen Git repositories and plain folders |
| Sync engine | `crates/librepaper-sync` | Shared Git and plain-folder engine for the desktop and CLI |
| Checked project writes | `POST /api/documents/{slug}/source-change` | All or nothing, refuses stale files |

### Dropbox rollout context and remaining work

1. **#168 used a popup.** The desktop window handler sends external addresses
   to the system browser. The desktop panel uses a one-time authorization code
   from that browser. See [9.3](#93-sign-in-in-the-desktop-app).
2. **Dropbox is currently configured when the web app is built** (`VITE_DROPBOX_APP_KEY`).
   Self-hosters use a published image and cannot set it. See
   [9.1](#91-configuration).
3. **#168 downloads every project asset on each check** in order to compute
   Dropbox's hash. See [9.6](#96-check).
4. **Dropbox baselines are local to each browser.** The browser records both
   the canonical text hash and the original Dropbox hash, ID and revision.
   Another browser needs its own comparison. See §10.

## 6. The Sync panel

### 6.1 Place and access

- The rail entry `git` becomes `sync`, labelled **Sync**, with a two-arrow icon.
- It keeps the Git panel's audience: people who may edit, not suggesters,
  commenters or readers. It stays off in the demo.
- A saved panel choice of `git` opens `sync`.
- The rail badge counts the active target's incoming files, outgoing files and
  conflicts. It shows nothing when the target is not connected or the last check
  failed.

### 6.2 Choosing a target

The following picker describes the original design. Current registration and
selection behavior is in section 8.3. The proposed website picker is:

```
Sync with
  Dropbox
  Git on a server               (greyed out)
  Git on this computer          (greyed out)
  Folder on this computer       (greyed out)
  ──────────────────────────────────────────
  Git and folder sync need the desktop app.
                               ‾‾‾‾‾‾‾‾‾‾‾ link
```

- The link goes to the desktop app download page and opens in a new tab.
- The note is text inside the popup, not a menu option. Its link must be
  reachable with the keyboard. **To verify** with the existing Skeleton menu: if
  a listbox cannot hold a link, use a popover with a radio group.
- Greyed-out options stay readable by screen readers and are marked
  `aria-disabled`. The note describes them through `aria-describedby`.
- In the desktop app all four are enabled and the note is absent.
- If the desktop app is too old for folders, only that option is greyed out and
  the note says to update the app.
- If the server has no Dropbox key, Dropbox is not listed.
- With no active target, the field reads **Choose where to sync**. Nothing is
  preselected, except where stored Dropbox history already names a folder.

Choosing a target changes the view and stores the choice in this browser, keyed
by server, account and project. It does not disconnect the previous target.
Each target compares against its own baseline, so moving between them is safe.
Only the active target is checked in the background.

While a transfer runs, the dropdown is disabled. While a Git merge is open, the
person may switch away. The merge waits, and the panel shows it on return.

For **Git on a server**, show a **Branch** selector above the comparison.
Switching branches clears the old preview and choices, then checks the selected
branch without transferring anything. **Git on this computer** displays the
linked, checked-out branch as read-only. It has no branch menu.

### 6.3 Connected layout

```
Sync with  [ Dropbox                v ]  [refresh]
/Papers/thesis ▾

File conflicts
Keep:                       LibrePaper   Dropbox   Skip
All files                        ○          ○        ●
paper.qmd ±                      ○          ○        ●

Changed in Dropbox                                    2
  references.bib                                      M
  old-figure.png                                      D
                      [ Pull 2 files to LibrePaper | v ]

Changed in LibrePaper                                 1
  intro.qmd                                           M
                             [ Push 1 file to Dropbox ]

3 files left out                                  Show
Last synced yesterday at 16:20
Nothing moves until you click Pull or Push.
```

The order is fixed: conflicts, then target changes, then project changes, then
files left out. Conflicts come first because they are the only part that needs
thought. An empty section is hidden. When all are empty, the panel says
**Up to date** and hides both action buttons.

**Files left out** lists supported files that could not be synced, each with its
reason. Files of other types and ignored files are not listed.

| Target | Identity line | Section titles | Push button |
| --- | --- | --- | --- |
| Dropbox | Folder path | Changed in Dropbox | Push N files to Dropbox |
| Git on a server | `owner/repo`, branch selector | Changed in Git | Push N files to Git |
| Git on this computer | Folder name, checked-out branch (read-only) | Changed in Git | Push N files to Git |
| Folder on this computer | Folder name | Changed in folder | Push to folder |

The project's section is always **Changed in LibrePaper**, and the pull button
is always **Pull N files to LibrePaper**. Use the singular for one file.

### 6.4 The target menu

Click the Dropbox folder name to open its connection menu. The account email appears only in that menu.

| Target | Entries |
| --- | --- |
| Dropbox | Change folder, Open in Dropbox, Disconnect Dropbox |
| Git on a server | Open on the host, Git documentation, Disconnect |
| Git on this computer | Show folder, Git documentation, Disconnect |
| Folder on this computer | Show folder, Change folder, Disconnect |

For **Git on a server**, the primary actions use the selected branch.

```
Repository   owner/paper   [ main ▾ ]
             [ Pull 2 files to LibrePaper ]
             [ Push 1 file to Git  ▾ ]
               Push to another branch…
               Push to a new branch…
```

Both alternatives show their own preview and ask for confirmation. Neither
changes the selected branch or its sync history. Only **Push to a new branch**
can bypass unresolved upstream differences. See [11.6](#116-comparing-and-reconciling-git).

### 6.5 Rows

Each row has an icon, the path, a colored status letter, and a click target that opens
the diff. Dropbox opens a comparison dialog. Git uses the editor area.

- Use green A for added, amber M for modified, red D for deleted and muted R for renamed. Include the full word for tooltips and screen readers.
- Long paths shorten in the middle, keep the file name, and show the full path
  in a tooltip.
- Show five rows per list, then **Show N more**. Expanded lists offer **Show less**.
- Use plain section headings without arrows. The short hash beside **Changed in Git** expands incoming commits.
- A binary file opens a view with both sizes, and both images when the browser
  can draw them. It has no text diff.

### 6.6 Settling a conflict

For Dropbox and folders, keep the rows in place. The filename and adjacent ±
icon open **View diff**. Under **Keep**, each row has three radio buttons.

- **LibrePaper** includes the file in Push. The target includes it in Pull.
- **Skip** is the default. It leaves both copies and their baseline untouched.
- **All files** applies to every conflict, including collapsed rows. Individual
  choices override it. Mixed choices leave the bulk row unselected.
- Show only the transfer totals on the buttons. Choosing a side writes nothing.
  A transfer leaves skipped files and choices for the opposite direction alone.
- Preserve choices for the same pair of versions. Reset changed pairs to **Skip**.

When one side deleted the file, the row says so:

| Situation | Text | Choices |
| --- | --- | --- |
| Edited here, deleted there | Edited in LibrePaper, deleted in Dropbox | LibrePaper, Dropbox, Skip |
| Deleted here, edited there | Deleted in LibrePaper, edited in Dropbox | LibrePaper, Dropbox, Skip |

Git merges lines itself and finds its
conflicts during the transfer. See [11.3](#113-conflicts).

### 6.7 Confirming deletions

An ordinary transfer without deletions runs on one click. Any transfer that
deletes files asks first and names the files:

```
Pull 3 changes to LibrePaper?

This deletes 1 file from LibrePaper:
  old-figure.png

                               [ Cancel ]  [ Pull ]
```

The list scrolls past eight files. For large deletions the sentence gives the
proportion: "This deletes 18 of the 20 files in LibrePaper".

The preview is pinned to the exact project and target revisions reviewed,
including deletions. If either side changes before confirmation, discard the
preview, refresh it, and require review of the changed plan. Apply the same rule
when publishing to another or new Git branch.

**The empty target check.** If the baseline has files and the target now has
none, Pull is disabled:

> Dropbox shows no files in this folder. Check that it is the right folder.

The concrete case is an unmounted drive or a sync client that has not finished
downloading. The mount point exists but is empty, so every project file would
look deleted. It takes one comparison to catch. Someone who really wants an
empty project can delete the files in LibrePaper.

### 6.8 Version names

Every Pull is recorded as one named version in the project's History. The chevron beside Pull reveals the name field. Its default depends on the target:

- Git: the commit summary, as today.
- Dropbox: "Pulled from Dropbox".
- Folder: "Pulled from [folder name]".

An empty field disables Pull. The server limit is 200 characters.

### 6.9 Ignoring files

Git, Dropbox and local folders share one strip with **Sync**, **History** and **Ignore**.
**Sync** opens by default. **Ignore** shows a plain text editor for the active
target's root `.librepaperignore` and links to [syntax and examples](docs/ignore.md).
Users can also edit that file directly. **Revert** discards unsaved edits.
**Save** checks the revision, writes the rules and refreshes the comparison.
Dropbox writes immediately. A managed Git clone creates a local commit.
A local Git checkout leaves the edit for the user to commit.
Folder can offer a checked file or folder rule from the row menu.

### 6.10 Freshness

- A check runs when the panel opens on a connected target, after a target is
  chosen, after every transfer, and on **Refresh**.
- While the panel is open and the window is visible, it repeats every five
  minutes. Git keeps its existing background schedule.
- Editing the project after a check marks the result as out of date. The panel
  runs a new check after the edits are saved and five quiet seconds have passed.
- A transfer always re-reads both sides and refuses if a file moved since the
  check. An old list can cause a refusal, never an overwrite.
- While a check runs, the old list stays visible and the buttons are disabled.

### 6.11 States

| State | The panel shows |
| --- | --- |
| No target | The dropdown and one sentence on what sync does |
| Not connected | The target's connect form |
| Connecting | Progress and Cancel where possible |
| First check | "Checking for changes..." |
| Up to date | A check mark and the last sync time |
| Changes | The layout in 6.3 |
| Conflicts | Skip by default for whole files. Git merges require resolution |
| Suggestions in the way of a Pull | The files named, with a link to Changes. Pull disabled, Push available |
| Transferring | The active button shows progress, everything else is disabled |
| Signed out or expired | One card with **Reconnect**, lists hidden |
| Target missing | One card with **Change folder** or **Disconnect** |
| Interrupted | One card with **Finish the interrupted transfer** |
| Partial Push | "Pushed 4 of 7 files", the file that failed, and a fresh list |
| Offline | "You are offline." Buttons disabled |

### 6.12 The website with a Git project

A project may be synced by the GitHub Action or by somebody's desktop app. The
website keeps today's **last change received from Git** line below the dropdown,
whatever target is active, with its link to History.

### 6.13 History tab

The History tab shows the active target's transfers, newest first, in today's
Git format. Git and folders use the desktop activity log. Dropbox keeps the
last 20 entries in the browser. It is a convenience: the authoritative record
of a Pull is the project's History.

### 6.14 Accessibility and small screens

- Every action works from the keyboard, and changing a radio choice keeps focus in that group.
- Status changes use a polite live region. Failures use `role="alert"`.
- Colour is never the only signal: conflicts, deletions and failures also have
  an icon and a word.
- On a phone, touch targets are at least 2.75rem high and each row's choices
  move below its path.

## 7. The shared change model

### Shared executable cases and safety rules

`tests/sync-contract.json` is the cross-language classification fixture. Each
case supplies a common text `base`, current `project` and `target` values
(`null` means absent), and the expected outcome: `same`, `toProject`,
`toTarget`, `deleteProject`, `deleteTarget`, or `conflict`. The fixture covers
first sync, equal and divergent edits, and deletion combinations. Implementors
should exercise the same rows in every planner; these simple values describe
content equality, not provider-specific fingerprints.

**Normative requirements:** a side is absent only after a successful
authoritative listing proves the path is missing. Excluded, unreadable,
unsupported and unavailable paths are unknown and must be left out; none may
be converted into a deletion. A review binds the path or move pair, stable
identity where the target provides one, last agreed versions, both versions
observed, the chosen direction, and the intended effect. Before mutation,
invalidate the review if any bound identity, version, eligibility or target
scope changed. Keep last observed state distinct from last agreed state; a
skip, exclusion or failed read never advances agreement. On interruption,
retain the prior agreement and enough progress to report completed and pending
operations. A replay must be bound to the same reviewed request and must not
silently accept a different payload. Renames preserve identity when supported.
When destinations collide, vacate them as a group and verify the final
path-to-identity mapping before commit.

Rollback guarantees depend on the adapter. A local filesystem adapter should
stage bytes, revalidate immediately before each replacement, and preserve
displaced bytes for recovery. A transactional project import should commit all
text and asset names together or none. Dropbox writes may partially succeed;
report each completed write and resume only unfinished writes after a fresh
version check. Git keeps its commit/lease checks and must bind approval to the
tree that will be transferred. These are requirements for a safe implementation.
Adapter rollback support varies; shipped behavior and known gaps are documented
in the following section.

### Implemented safeguards and recovery evidence

This section describes the implementation on the development branch.
The requirements above describe the complete contract; this list does not
claim that every target has transactional rollback.

- **Plain folders:** a desktop Push to folder or CLI pull stages project bytes
  before changing the folder.
  Immediately before each replacement or deletion it checks that the local
  bytes still match the scan. Before changing an existing file it publishes a
  recovery copy at `.librepaper-sync-recovery/<operation>/<path>`, then saves a
  one-file intent in sync state. When sync next recovers the pending intent, a matching
  after-version completes that intent. If the file matches neither its saved
  before nor after version, the path is marked uncertain. Uncertain paths
  require comparison and cannot serve as an agreed baseline for deletion or
  overwrite. Earlier completed files can remain changed if a later operation
  fails; copies are evidence for recovery, not an automatic whole-folder
  rollback. The desktop and CLI share this recovery state.
- **CLI and Git push replay:** the sender persists the complete request before
  sending. Retry uses the saved request and operation key. The server stores a
  bounded receipt for 24 hours, scoped to the actor and request key, and binds
  it to the request digest. Within retention, an identical retry returns the
  recorded outcome; a different payload cannot reuse the key. After retention,
  inspect History and the target before starting a new request because the
  first request may have committed before its response was lost.
- **Dropbox baseline storage:** the browser stores each baseline in
  `localStorage`, keyed by Dropbox account, project and folder. Entries keep
  the canonical project hash, remote content hash, Dropbox file ID and remote
  revision. The baseline is browser-local and is not stored in PostgreSQL.
  Transfers re-read the reviewed revisions and update the baseline only as
  writes are confirmed. A partial push reports progress and needs a fresh
  comparison before retry.
- **Git desktop status:** connection status reports `features: 3`. During an
  open merge it also reports a top-level `merge_review_token`, calculated from
  `HEAD`, `MERGE_HEAD` and the index entries. Abort and commit send that token;
  the companion recomputes it while holding the connection lock and refuses a
  stale action. Conflict resolution and staging change the token, so the UI
  must read the latest status before abort or commit.

#### Contract regression map

| Safety rule | Regression coverage | Focused command |
| --- | --- | --- |
| Registered adapters obey the common contract | `web/tests/unit/sync-adapters.mjs` | `cd web && node --experimental-transform-types --test tests/unit/sync-adapters.mjs` |
| A fourth adapter uses the common panel | `web/tests/browser/sync-provider-browser.mjs` | `cd web && node tests/browser/sync-provider-browser.mjs` |
| Shared classification cases | `shared_sync_contract_matches_folder_reconciliation` in `crates/librepaper-sync/src/pull.rs`; “Dropbox planner follows the shared sync contract” in `web/tests/unit/dropbox-plan.mjs` | `cargo nextest run -p librepaper-sync`; `cd web && node --test tests/unit/dropbox-plan.mjs` |
| Excluded paths stay out of folder writes and agreement | `a_folder_pull_never_writes_or_records_an_excluded_path` and `a_folder_file_the_scan_skips_is_not_written_over_by_the_web` in `crates/librepaper-sync/src/pull.rs` | `cargo nextest run -p librepaper-sync` |
| Changed Git tips and unconfirmed deletions stop the transfer | `a_reviewed_origin_transfer_refuses_a_new_tip_and_accepts_the_compared_tip` and `a_local_project_deletion_requires_confirmation_before_merging` | `cargo nextest run -p librepaper-companion` |
| Dropbox restores, empty targets, CRLF and stable-ID moves | `web/tests/unit/dropbox-transfer.mjs` | `cd web && node --experimental-transform-types --test tests/unit/dropbox-transfer.mjs` |
| Merge actions reject changed index state and accept refreshed status tokens | `commit_requires_the_current_reviewed_merge_index` and `abort_requires_the_current_reviewed_merge_index` in companion connection tests | `cargo nextest run -p librepaper-companion` |
| Replay receipt survives history trim and expired keys require new evidence | `a_replayed_dropbox_import_returns_both_labels_after_history_trim` and `a_source_change_does_not_admit_an_expired_operation_without_evidence` in `crates/librepaper-server/src/server/source_change_tests.rs` | `tools/dev/db test` |

These tests describe behavior on the `dev` branch. They are not a claim that
the current released desktop or website includes every change. Run the
crate-specific checks and clippy commands from `AGENTS.md` when changing Rust
implementation. Documentation changes alone require no checks.

### 7.1 Shape

All four targets produce the same object. The panel reads nothing else about
files.

```js
/** @typedef {"added" | "modified" | "deleted" | "renamed"} Change */

/** @typedef {{ kind: "text" | "asset", version: string }} Side
 * `version` is opaque. It names the exact content the check saw. */

/** @typedef {{
 *   path: string,
 *   change: Change,
 *   project: Side | null,
 *   target: Side | null,
 *   choice?: "project" | "target",
 * }} SyncRow */

/** @typedef {{
 *   known: boolean,
 *   checkedAt: number,
 *   toProject: SyncRow[],
 *   toTarget: SyncRow[],
 *   conflicts: SyncRow[],
 *   leftOut: { path: string, reason: string }[],
 *   targetEmpty: boolean,
 *   // Files in toProject, choices applied, that have pending suggestions.
 *   blockedBySuggestions: string[],
 * }} SyncChanges */
```

### 7.2 Baseline

For each path the baseline records **what each side held**, separately:

```json
{
  "paper.qmd": { "p": "<sha256 of the LF text>", "t": "<target's own hash>", "eol": "crlf" }
}
```

- `p` is the digest the server already gives for the file.
- `t` is the target's own fingerprint. For Dropbox it is `content_hash`.
- `eol` is present only for a text file whose target copy uses CRLF. Push then
  writes CRLF back instead of changing every line.

Two values are needed because the sides hash differently and may store different
line endings for the same text. With them, "changed" means "differs from what
this side held last time", and no file has to be downloaded to answer that.

Folders and Git use the state `librepaper-sync` already keeps. It normalises line
endings before hashing, so it needs only one value.

### 7.3 Classification

`P` and `T` are the current project and target versions. `p` and `t` are the
baseline. "Same" means equal to its own side's baseline value.

| Baseline | Project | Target | Result |
| --- | --- | --- | --- |
| yes | same | same | Nothing |
| yes | changed | same | To target, `modified` |
| yes | same | changed | To project, `modified` |
| yes | changed | changed, equal content | Nothing, baseline updated |
| yes | changed | changed | Conflict |
| yes | gone | same | To target, `deleted` |
| yes | same | gone | To project, `deleted` |
| yes | gone | changed | Conflict |
| yes | changed | gone | Conflict |
| yes | gone | gone | Nothing, baseline entry removed |
| no | present | absent | To target, `added` |
| no | absent | present | To project, `added` |
| no | present | present, equal content | Nothing, baseline added |
| no | present | present, different | Conflict |

Further rules:

- **The first sync needs no special flow** for Dropbox and folders. With an
  empty baseline the table never produces a deletion.
- Two paths that differ only by letter case are left out with that reason, since
  Dropbox and many disks treat them as one file.
- A path the server's rules refuse is left out with the rule's reason. It is
  never treated as deleted.
- Only the text and asset types in `/api/config` take part. Any other type is
  never copied, changed or deleted on either side.
- An ignored path takes no part either. See [7.5](#75-ignored-files).
- A conflicted copy made by Dropbox or another sync client, such as
  `paper (Ana's conflicted copy 2026-12-21).qmd`, is an ordinary file and syncs
  like any other. It may hold someone's only copy of an edit.
- A path that is present but cannot be read is left out, never deleted.
- Rename detection is only for display and for keeping comments attached. A
  target that cannot detect one shows a deletion and an addition.

### 7.4 Updating the baseline

A path's baseline changes only when both sides are known to agree on it: after
the check found them equal, or after its transfer was confirmed. Settling a
conflict in the panel does not change it.

If saving the baseline fails, show what transferred and warn that sync history
was not saved. Require a fresh check and review before another transfer. Equal
copies still establish agreement. An intervening edit can change the meaning
of the next comparison.

For example, both sides start at A. LibrePaper pushes B, but the baseline stays
at A. A coauthor reverts the target to A before the next check. The old baseline
makes B look like a pending LibrePaper edit. Automatically retrying that push
would undo the coauthor’s revert.

### 7.5 Ignored files

`.librepaperignore` sits at the top of the Dropbox folder, repository
or local folder and uses `.gitignore` syntax:

```
build/
articles/*.pdf
!figures/*.pdf
```

- An ignored path is never copied, changed or deleted, on either side. A path
  that was synced before and becomes ignored leaves the sync. It is not deleted.
- The file applies to all four targets, in addition to `.gitignore`, which
  folders and Git already obey. For Dropbox, only `.librepaperignore` is read.
- Only the file at the top is read, not one in a subfolder.
- The file itself is not synced, because LibrePaper projects hold no hidden files.
- If Dropbox has the file but it cannot be read, the check fails. It does not
  continue as if nothing were ignored.
- Dropbox matches rules in the browser. Test the same cases as the Rust matcher.
- All targets use the [Ignore tab](#69-ignoring-files). Saving changes
  only the root rules file and leaves matching files untouched.

## 8. Web architecture

### 8.1 Adapter boundary

The browser contract lives in `web/src/lib/sync/contract.js`. Each
`SyncAdapter` provides `snapshot()` and `apply(plan, operation)`. A snapshot has
a revision and one row per path. The adapter says what happened to each path
(`kind`) and which sides hold it. The orchestrator decides what follows from
that. An adapter that holds both file lists and a baseline gets its rows from
`compare()` in `plan.js`, as Dropbox does. A target that moves everything in a
direction at once, like Git, lists the rows of each direction in `transfers`,
and a plan then takes all of them. Git's branch, commit and merge operations
stay with its existing connection implementation.

Adapters may expose connection and status, revision-bound file reads, history,
retry and revision-bound ignore editing. The panel offers what the adapter
implements. Two flags say what methods cannot: `recover` for a target that
remembers an interrupted transfer itself and retries it by its `pending_id`,
and `cancel: false` for one whose transfer cannot be stopped. The adapter owns the target's
transport, authentication, identity, version preconditions and recovery. It
checks provider preconditions where reads and writes actually happen, including
on retry. Cancellation uses the operation's abort signal and waits for any
dispatched write to settle.

### 8.2 Shared orchestration

`createSync(adapter)` in `web/src/lib/sync/orchestrator.js` normalizes a
snapshot into a current review that holds only the paths that differ. It
discards superseded refreshes, rejects expired or unavailable reviews, gives
each row its default action, and turns what an empty target seems to have
deleted into conflicts. `plan.js` holds the shared classification and conflict
selection. `plan(direction, options)` binds the chosen rows,
direction, revision and exact reviewed deletions. The orchestrator only accepts
plans it issued for the current review. It consumes the plan on apply and
invalidates the review when a transfer starts.

The same orchestration handles the busy state, progress reporting,
cancellation, and operation IDs for retry. Successful operations can record
history through the adapter. The surrounding UI supplies any editor flush and
refreshes the comparison after a transfer. The adapter enforces the reviewed
preconditions at the target even if its state changes after planning.

### 8.3 Panel and registration

`web/src/components/reader/Git.svelte` hosts the Sync panel. The definitions
in `web/src/lib/sync/providers.js` provide each target's ID, name and adapter
factory. They can specify when a target is available or preferred. The three
registered adapters cover four target kinds. Git covers a server repository
and a local repository under the single Git entry. Local folder appears in
desktop contexts. Dropbox appears when the client build includes a Dropbox
key. On the website the picker initially prefers Dropbox when available. On
desktop it initially selects Git. Selection lives in the panel instance and
the selector appears when more than one entry is available.
Every target but Git uses one panel, `SyncProvider.svelte`: status, comparison,
diffs, deletion confirmation, progress, retry, history and ignore rules.
`sync-provider-ui.js` holds what a target adds to it, each with a default: a
`connection` component for its onboarding and menu, `explain()` to read its
failures, and its labels. Dropbox and Local folder add all three. The panel
does not switch on provider names.

To add a target, implement the adapter, register its definition in
`providers.js`, and add a transport fixture to the shared contract suite.
Use localized messages for production labels. A target with provider-specific
onboarding can supply its own `connection` component.

**Acceptance criterion.** A fourth adapter works by adding an adapter and
registration, without modifying the common panel, planner, or orchestrator.
It passes every case in `web/tests/unit/sync-adapters.mjs`.
Add its fixture in `web/tests/helpers/sync-transports.mjs`. The unit suite
matches fixture IDs against the registry and creates each adapter through
`createProviderSync(definition, context)`. Run it from the repository root
with `cd web && node --experimental-transform-types --test tests/unit/sync-adapters.mjs`.

The browser
fixture `web/tests/browser/sync-provider-browser.mjs` adds a fourth adapter for an in-memory
target through the panel's `providers` input. It exercises connection,
comparison, revision-bound file reads, confirmed deletion, history and ignore
editing using the default controls. Run it with Chromium available:

```sh
cd web
node tests/browser/sync-provider-browser.mjs
```

## 9. Dropbox

### 9.1 Configuration

The app key moves from build time to run time:

```toml
[dropbox]
app_key = "..."
```

`/api/config` returns `"dropbox": {"app_key": "..."}` when it is set. The key is
public by design in a PKCE flow. There is no app secret, and the server must
refuse to start if one is configured, so nobody pastes a secret that is then
served to every browser.

The Dropbox app needs the scopes `files.metadata.read`, `files.content.read`,
`files.content.write` and `account_info.read`, and the redirect address
`https://<host>/dropbox-callback.html`.

### 9.2 Sign-in on the website

#168's flow stays: a popup opens on the click, PKCE protects the code, and the
callback page returns it over a `BroadcastChannel` named with the random state.
The channel is needed because the shell's `Cross-Origin-Opener-Policy` cuts the
link between the page and the popup.

The access token lives in memory only and is lost on reload. The panel then
shows **Reconnect Dropbox** with the remembered folder. Reconnecting should be
quick, since Dropbox normally remembers the approval.

Changes to #168: closing the popup must end the wait promptly instead of after
five minutes. The page cannot observe the popup reliably across
`Cross-Origin-Opener-Policy`, so the waiting state gets a **Cancel** button.

### 9.3 Sign-in in the desktop app

When Dropbox is configured, the desktop app opens Dropbox authorization in the
system browser and uses PKCE without a redirect URI. The page keeps the PKCE
verifier in memory. After approving access, the person copies the one-time code
shown by Dropbox, pastes it into the Sync panel and submits it. The page
exchanges the code with the verifier.

### 9.4 Choosing a folder

- The picker from #168 stays, with **New folder** added.
- The top level of the Dropbox account cannot be chosen. Pulling it would offer
  the person's whole Dropbox to the project.
- The folder is remembered by Dropbox's folder `id` as well as its path, so
  renaming the folder in Dropbox does not lose the history.
- If the folder is gone, the panel says so and offers **Change folder**. A
  missing folder is never read as "every file was deleted".

### 9.5 Reading the project

The project side is `GET /api/documents/{slug}/project?unsuggested=1`, which is
the accepted text without pending suggestions. So Push never waits for
suggestions. The file goes with its accepted text, and once a suggestion is
accepted the file shows as changed again.

Pull waits when its list includes a file with pending suggestions, because the
change would overwrite text they are attached to. The whole Pull waits, not only
that file. This is how Git sync behaves today.

### 9.6 Check

1. Read the project snapshot, the Dropbox listing and the baseline in parallel.
   The listing is metadata only. Read `.librepaperignore` if the listing has it,
   and drop ignored paths from all three.
2. Classify each path with the table in 7.3, using the digests both sides
   already provide.
3. Only when both sides have a path and it has no baseline, or both changed,
   compare content. Hash the project's text with Dropbox's algorithm, once with
   LF and once with CRLF. If either matches, the sides agree. Assets are
   downloaded from the project only here.
4. Record newly discovered agreement in the baseline.

This removes #168's download of every asset on every check.

### 9.7 Pull to LibrePaper

1. Refuse if the check is out of date, a file in the list
   has pending suggestions, the version name is empty, or the empty target check
   applies.
2. Read both sides again and compare with the checked versions. Any difference
   for a file in the list ends with outcome `stale`.
3. Download each file at its checked revision.
4. Text must be valid UTF-8. A file that is not is left out with that reason,
   and the rest continue.
5. Upload new assets to the project store.
6. Send **one** `source-change` with every edit, addition and deletion. Each
   existing file carries the digest it must still have.
7. On success, update the baseline for those paths.

The project changes completely or not at all. Text edits are sent as small
patches, so comments and cursors elsewhere in the file stay attached.

### 9.8 Push to Dropbox

1. Refuse if the check is out of date. Otherwise read both
   sides again as in Pull.
2. Upload new and changed files one at a time. A new file uses mode `add`. An
   existing file uses `update` with its checked revision, so a file changed in
   the meantime is refused, not overwritten.
3. Delete last, with `parent_rev`.
4. Update the baseline after each confirmed file, in batches of at most 20 files
   or two seconds.

If baseline persistence fails, show a visible warning and keep the transfer
result. Do not report the baseline as saved. Recheck before retrying; if another
edit intervened, report the resulting differences for review.

Saving the Ignore tab writes only the selected folder's `.librepaperignore`.
Use the revision read by the editor for updates and create without overwriting
when the file was absent. Refuse a stale edit and keep the draft.

Dropbox has no transaction across files, so a Push can stop part way. The panel
reports what was sent, names the file that failed and runs a new check. Files
already sent compare as equal if neither copy changed again. Deleting last means an interrupted Push
leaves extra files, not missing ones.

A `429` or `503` waits for `Retry-After`, up to three times per file.

## 10. Server changes

### 10.1 Source change receipts

Migration `0025_source_change_outcomes.sql` permits `source_change` in the
existing `operation_outcomes` table. It does not add Dropbox baseline rows.
The receipt stores a bounded result for the source-change operation key and
actor, with an expiry. The request digest binds retries to the original body.
Sync operation receipts are retained for 24 hours. Dropbox baselines remain in
browser `localStorage`, keyed by account, project and folder as described in
§9.6. Their entries retain canonical and remote hashes plus Dropbox IDs and
revisions.

### 10.2 Planned server-persisted Dropbox baselines

The following table and routes are a future design only. The current Dropbox
baseline remains browser-local. Any server migration number for this proposal
is still to be assigned.

The proposed table would hold what one Dropbox folder and project last agreed
on, keyed by project, account and folder. It would store fingerprints and
metadata, never credentials or file contents:

```sql
CREATE TABLE sync_baselines (
    document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('dropbox')),
    target_key text NOT NULL,
    target_label text NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
    entries jsonb NOT NULL DEFAULT '{}'::jsonb,
    last_pull_at timestamptz,
    last_push_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_id, account_id, provider, target_key)
);
```

The proposed `target_key` is the SHA-256 of provider, Dropbox account ID and
folder ID. The account ID itself is not stored. `target_label` holds the folder
path for display. Each account has independent baselines, so coauthors can
connect separate folders.

| Proposed route | Planned behavior |
| --- | --- |
| `GET /api/documents/{slug}/sync-baselines/dropbox` | List the caller's rows without `entries` |
| `GET .../dropbox/{target_key}` | Read one baseline with `entries` and `revision` |
| `PUT .../dropbox/{target_key}` | Apply `{revision, set, remove, label, pulled, pushed}` |
| `DELETE .../dropbox/{target_key}` | Forget one baseline |

The proposal requires edit access and a signed-in account, and limits rows to
the caller. `PUT` changes named paths only. A stale revision returns 409 with
the current row, and the browser rereads both sides before retrying. Paths
follow project path rules. Per-project file limits and a limit of eight folders
per account are planned. An older folder baseline would be removed when that
limit is reached. People editing through a link without an account would keep
their browser-local baseline.

### 10.3 Source changes

`source-change` accepts `provider: "dropbox"` beside `"cli"`. The provider is
recorded on the version, so History can say where it came from.

Keep the "Before Dropbox import" backup before each import until Phase 0 proves
that History restores the exact prior state, including unnamed edits, deleted
files and assets. Only after that proof may the backup be omitted.

## 11. Git

### 11.1 What changes

For a managed clone, fetch the selected remote branch for comparison.
For Git on this computer, checking only reads
the local repository: it must not fetch, checkout, merge, or change the index or
working tree. Pull and Push use the exact refs captured by the comparison. The
active branch is preserved. Local-repository Pull never changes the person's
working folder. Older companions that do not support these comparison and
transfer fields must refuse the new operation as unsupported, without falling
back to an unpinned transfer.

| Shared model | From the `connections/check` answer |
| --- | --- |
| `toProject` | `branch.files` joined with `origin.incoming_files` |
| `toTarget` | `project.files` joined with `origin.outgoing_files` |
| `conflicts` | `status.merging.conflicts` |
| `leftOut` | `first_sync.preview.blocked` and `excluded`, before the first sync |

`gitMoves` already does the first two and moves into the adapter.

"Git on a server" and "Git on this computer" both use the current connection
code. The dropdown decides which form is shown: an address field, or a folder
chooser. Today's single field that accepts both is split.

The desktop app keeps one connection per project. Choosing the other kind of Git,
or a folder, while one is connected therefore asks first and disconnects it with
the existing safeguards, which keep a clone holding unpublished work. This is the
one exception to A8's "switching does not disconnect".

### 11.2 Files changed on both sides

Git may merge such a file cleanly, so the panel does not call it a conflict in
advance. It appears in both lists with the note "Changed on both sides. Git will
try to combine the changes."

### 11.3 Conflicts

When a Pull or Push stops at conflicts, **Needs your decision** appears:

```
Needs your decision (2)
Git could not combine these files. Settle them to finish pushing.

  paper.qmd     2 places      Edit lines
                ( Use LibrePaper for conflicting lines | Use Git for conflicting lines )
  refs.bib      1 place       Edit lines
                ( Use LibrePaper for conflicting lines | Use Git for conflicting lines )

[ Cancel ]                              [ Finish push ]
```

During a Git merge, nothing moves until every file is settled. These parts
differ, because Git is in the middle of a merge:

- The Pull and Push buttons are replaced by **Finish push** or **Finish pull**.
- **Use LibrePaper for conflicting lines** and **Use Git for conflicting lines**
  settle only the lines that conflict. Changes Git already combined are retained.
- **Edit lines** opens today's conflict editor.
- **Cancel** aborts the merge, after the existing confirmation.
- **Finish push** or **Finish pull** completes the merge and compares the result
  with the reviewed plan before transferring. Show any changed plan for approval,
  including the final list of deletions. If the destination moved, refresh first.
- To publish separately during a stopped merge, cancel the merge first.

Implementation notes for `connections/resolve`:

- Send `keep: "incoming"` or `"current"`, chosen from `merging.side`. The older
  `"project"` and `"repository"` values commit the merge as soon as the last file
  is settled, which would skip the Finish button.
- Read `connections/conflict/read` first and send its `revision`. Local
  repositories require it, and it protects edits made in another program.

### 11.4 First sync

Git keeps its first-sync step, because two unrelated histories must be joined
once. It is restyled to match: files that exist on one side are listed under the
two Changed headings, and files that differ appear under Needs your decision,
with **Combine line by line** as a third choice for the whole set.

### 11.5 Refusals

| Reason | What the panel says and offers |
| --- | --- |
| `dirty` | Names the uncommitted files. "Commit them in Git first." |
| `changed` | "LibrePaper changed these files too." **Push to Git first** |
| `suggestion` | Pull only. Names the file with pending suggestions and links to Changes |
| `pending` | **Finish the interrupted transfer** |
| `review-moved` | As today |

"Push to Git first" applies only to a repository on this computer, because a Pull
must not change the person's own working folder. For Git on a server the app
merges in its own copy.

### 11.6 Comparing and reconciling Git

Show the selected remote and branch and compare against that exact remote
branch. Comparison is read-only. Pull and Push act on the pinned refs shown by
that comparison; they do not silently retarget after a fetch or merge. Include
deletions in both directions, including deletions introduced by a completed
merge. Refuse a stale comparison and require a new comparison before transfer.

For example, Ana edits a chapter in LibrePaper after syncing commit A on
`main`. Ben edits the same paragraph on `main` in commit B. Ana can publish
her edits on top of A to `ana-revisions`, open a pull request into `main`,
resolve the conflict in Git and pull the merged result into LibrePaper.

Push to another existing branch requires a fresh comparison against that
destination and confirmation. Never force-push. If the destination has advanced,
show its changes and require another fresh comparison and confirmation.

When the upstream has diverged or conflicts prevent a merge, offer Push to a new
branch, suggested as `librepaper/<slug>`. Build it from the last shared Git
commit, applying only LibrePaper project edits. Do not include newer upstream
edits or overwrite the latest main snapshot. If there is no shared commit, refuse
and explain that a new branch cannot be based safely. Confirm the name is unused
before creation; if it is taken, suggest another name and repeat comparison and
confirmation. After the branch is pushed, offer **Open pull request**. Leave the
normal baseline and project untouched. If a merge is already in progress, require
the person to cancel it before creating or publishing a branch.

## 12. Folder on this computer

### 12.1 Connecting

Select **Local folder** and click **Choose folder** to open the native chooser.
The desktop app requires a readable, writable directory. It refuses the home
directory, a filesystem root, a folder in a Git repository and a folder linked to
another project. An existing link to the same project can be used directly.

The desktop app and the CLI share the folder lock, the on-disk sync state,
file safety rules, ignore rules and recovery. Each desktop installation
remembers its own project-to-folder binding. Disconnecting forgets that
binding and leaves the folder and shared sync state intact.

### 12.2 Reviewing and transferring changes

The panel has **Sync**, **History** and **Ignore** tabs. As with Dropbox, a
check previews changes in both directions. **Pull into project** takes changes
from the folder. **Push to folder** sends changes from the project. For
conflicts, choose which version to keep per path or use the bulk **Keep**
controls. **Skip** is the default. Each transfer applies only the exact
reviewed paths for that direction, including confirmed deletions. A changed
preview requires a fresh check.

History shows the desktop activity log. Ignore reads and saves the root
`.librepaperignore` with the same rules used by the CLI. Transfers use the
folder engine's existing safety and recovery behavior, including safe file
replacement, trash for deletions and no traversal through symbolic links.

## 13. Desktop protocol

Version `3.6.0` introduces reviewed Git transfers. Version `3.7.0` introduces
the native folder routes. Gate each call on the version that introduced it,
except the Git panel, which needs `3.7.0` as a whole: no earlier app can review a
transfer.
Older pages retain the existing routes.

| Route | Purpose |
| --- | --- |
| `folders/status` | Read the project's desktop folder binding |
| `folders/choose` | Choose and bind a validated local folder |
| `folders/check` | Compare the project and folder without transferring files |
| `folders/apply` | Apply one direction of the reviewed transfer, checking paths and deletions against the preview |
| `folders/file` | Read file versions for a comparison |
| `folders/disconnect` | Forget the desktop binding and optionally clear the confirmed folder’s shared CLI link and baseline |
| `folders/retry` | Retry a pending operation through the shared recovery path |
| `folders/ignore/read` | Read the root ignore file |
| `folders/ignore/save` | Save reviewed rules to the root ignore file |
| Git compare and transfer routes | Return the visible remote and branch and pinned refs. Reject stale refs. Push names the compared destination. A new-branch preview identifies the shared commit and project revision, which the companion verifies before creating the branch. |

A folder check can persist agreements for paths whose current versions match
on both sides. Differing paths keep their existing baseline until resolved.

A folder apply request includes the transfer direction, the exact reviewed
paths to apply, the paths to leave alone, the exact confirmed deletion paths
and the preview token returned by the check. Apply requires a token for the
current preview and rejects stale versions, paths or deletion sets. Conflicts
left alone include skipped paths and paths resolved for the other direction.

Git destination changes require a fresh comparison. Pushes to an alternate branch
require confirmation. New-branch push never force-pushes and refuses when there
is no shared commit. Publishing is refused during an in-progress merge. The UI
owns the Git conflict-choice labels and applies choices only to conflicting lines.

The CLI and agent tools keep their existing contracts.

## 14. The shared conflict list and uploads

### 14.1 The component

`ConflictList.svelte` shows files and a choice for each. It knows nothing about
sync or uploads.

```js
let {
  rows,          // [{ path, note, canDiff }]
  options,       // [{ value, label, tooltip }]
  choices,       // Map<path, value>
  bulk = true,   // show "all" buttons when there are two or more rows
  disabled = false,
  onchoose,      // (path, value)
  onchooseall,   // (value)
  ondiff = null, // (path)
} = $props();
```

### 14.2 Uploads (#170)

Uploads find every conflict before writing anything, then ask once:

```
3 files already exist

[ Replace all ]  [ Skip all ]

_quarto.yml                          ( Replace | Skip )
paper.qmd                            ( Replace | Skip )
references.bib                       ( Replace | Skip )

                             [ Cancel ]  [ Upload ]
```

- One conflict keeps today's simple dialog.
- No answer is preselected, and **Upload** waits until every row has one.
- Files without a conflict upload along with the chosen ones.
- **Cancel** uploads nothing, including files without a conflict.
- A file that changed while the dialog was open is refused by the existing check
  and reported by name.
- Two chosen files with the same destination path are reported before the dialog
  opens. Neither is uploaded.

A skipped upload is finished. A skipped sync conflict returns at the next check.

View diff is left out of the first version of the upload dialog.

## 15. Permissions, security and privacy

- **Who can sync.** Anyone who may edit the project. The server checks the role
  on every write, and access withdrawn during a transfer refuses it.
- **What leaves the project.** Push sends project files to a place its owner may
  not control. Editors can already download the project, so this grants nothing
  new.
- **Dropbox token.** In the page's memory only. It is never sent to LibrePaper,
  logged, or stored. Disconnect revokes it.
- **Dropbox scope.** The app can technically reach the whole account, because
  syncing an existing folder needs that permission. The connect screen says so
  plainly.
- **Content security policy.** The page calls `api.dropboxapi.com` and
  `content.dropboxapi.com` directly. The shell policy names no `connect-src`
  today. If one is added, it must include these when Dropbox is configured.
- **Desktop app.** A page may only connect folders for projects on its own site,
  and every folder is confirmed in a native dialog. The absolute path of a
  folder is shown in the panel and never sent to the server.
- **Untrusted names.** Paths from Dropbox and folders pass the project's path
  rules before use. A name can never lead outside the chosen folder.
- **Logs.** Neither side logs paths, folder names, codes or tokens.

Update `docs/privacy.md` with Phase 4
and check it against the finished feature. It says what is stored for Dropbox: the folder path, file
paths, fingerprints and sync dates, deleted with the project, the account, or
Disconnect with the option below. It also says that files travel between the browser and Dropbox
under Dropbox's terms.

**Disconnect Dropbox** revokes the token and keeps the history, so reconnecting
continues where it stopped. A checkbox, **Also forget the sync history**, deletes
the row.

## 16. Refusals and errors

Each message says what happened, whether anything moved, and what to do.

| Case | Message | Action |
| --- | --- | --- |
| Sync history write failed | "Your files changed, but we couldn’t save the sync history." | Check again and review the differences |
| File moved since the check | "paper.qmd changed since the last check. Nothing was moved." | New check runs by itself |
| Dropbox session expired | "Your Dropbox connection expired." | Reconnect Dropbox |
| Sign-in window blocked | "Your browser blocked the Dropbox window. Allow popups for this site." | Try again |
| Missing permission | "Dropbox did not grant the permission to write files." | Reconnect Dropbox |
| Folder gone | "The folder /Papers/thesis is no longer in Dropbox." | Change folder |
| Dropbox full | "Your Dropbox is full. 4 of 7 files were pushed." | Check again |
| Target empty | See [6.7](#67-confirming-deletions) | Change folder |
| Open Git merge | "Settle these files to pull or push." | The choices in the list |
| Pending suggestions, Pull only | "To pull, first accept or reject the suggestions in paper.qmd." | Open Changes |
| Not valid text | "notes.txt is not UTF-8 text." | Listed under left out |
| Too many files | "This project can hold 200 files. Pulling would make 320." | None. Uses the server's own limit |
| Access withdrawn | "You can no longer edit this project." | Panel closes |
| Interrupted send | "The last transfer was interrupted." | Finish the interrupted transfer |

"Nothing was moved" is used only where it is certain. After a partial Push the
message gives the count.

## 17. Interface text

All text goes through `web/messages/`, in the seven languages, following each
glossary. Keys start with `sync_`. Search `en.json` first and reuse existing
strings where the meaning is the same.

| Key | English |
| --- | --- |
| `panels_sync` | Sync |
| `sync_with` | Sync with |
| `sync_choose_target` | Choose where to sync |
| `sync_target_dropbox` | Dropbox |
| `sync_target_git_server` | Git on a server |
| `sync_target_git_local` | Git on this computer |
| `sync_target_folder` | Folder on this computer |
| `sync_needs_desktop` | Git and folder sync need the {link}. |
| `sync_manual_note` | Nothing moves until you click Pull or Push. |
| `sync_conflicts` | File conflicts |
| `sync_settle_first` | Settle these files to pull or push. (plural) |
| `sync_changed_librepaper` | Changed in LibrePaper |
| `sync_changed_dropbox` | Changed in Dropbox |
| `sync_changed_git` | Changed in Git |
| `sync_changed_folder` | Changed in folder |
| `sync_pull_count` | Pull {count} files to LibrePaper (plural) |
| `sync_push_dropbox` | Push {count} files to Dropbox (plural) |
| `sync_branch` | Branch |
| `sync_push_git` | Push {count} files to Git (plural) |
| `sync_push_another_branch` | Push to another branch… |
| `sync_push_folder` | Push to folder |
| `sync_keep_librepaper` | Keep LibrePaper file |
| `sync_use_librepaper` | Use LibrePaper for conflicting lines |
| `sync_keep_dropbox` | Keep Dropbox file |
| `sync_use_git` | Use Git for conflicting lines |
| `sync_keep_folder` | Keep folder file |
| `sync_push_new_branch` | Push to a new branch |
| `sync_ignore_folder` | Ignore this folder |
| `sync_ignore_file` | Ignore this file |
| `sync_left_out` | {count} files left out (plural) |

Each target has its own full message. Do not insert a translated target name into
a shared sentence, since gender and case differ between languages. The desktop
note is one message with a marked link, not two joined pieces. **To verify**: how
the catalogue marks a link inside a sentence elsewhere, and follow that.

"Pull" and "Push" need a glossary entry per language. The Git panel already
translates both, and the same words should be used.

## 18. Work plan

This is the original rollout plan with the adapter acceptance criteria added
in Phase 5. Use sections 5, 7 and 8 to identify current behavior.

### Phase 0: settle the unknowns

- A clickable mockup of the panel with sample data. Two or three people, at least
  one of whom does not use Git, bring in a Dropbox change and settle a conflict.
  Then they keep a folder of articles out of the project.
- Pull over unnamed edits, replace an asset and delete a file. Try to restore
  the entire pre-Pull state from History without a backup version. Keep the
  backup unless every file and edit is recoverable.
- The desktop Dropbox sign-in spike on all three systems.

**Done when** nobody needed help to finish the task, the History recovery check
is complete, and the desktop sign-in method is chosen.

### Phase 1: shared model and transfer guarantees

The shared conflict model and cross-language JSON fixtures cover classification.
The shared adapter suite exercises the orchestration contract through the
supported adapters and checks the one-way guarantees in section 19.2.

**Independent upload work.** The shared conflict list and batch upload dialog
in section 14 can ship separately. Verify mixed choices in a single dialog.
No sync phase depends on the upload dialog.

### Phase 2: the Sync panel with Git

The adapter contract, orchestrator, registry, shared sections and Git adapter.
The rail entry becomes Sync. Show the remote branch selector and the read-only
local branch name. Add Git ignore rules and the 3.6.0 protocol changes. Default Pull and Push pin the reviewed commit. Confirm deletions,
including after merge. Push to another branch performs a fresh comparison and
requires confirmation. Preserve selection and baseline, support PR creation,
and require an app update for pinned Git transfers older apps cannot guarantee.

**Done when** every flow in `git-panel-browser.mjs` passes through the new panel,
and the website shows the note and last change received from Git.

### Phase 3: folders, including UI

Add folder comparison, checked transfers, desktop routes, the folder form and
ignore controls. Run section 19.4 on Linux, macOS and Windows.

### Phase 4: Dropbox

Runtime configuration, both sign-in flows, two-value baseline, server table and
routes, one-way transfers, ignore controls, setup documentation and privacy page. #168 is closed
in favour of this work.

**Done when** the scenarios in [19.3](#193-dropbox-scenarios) pass and a person
can delete a file in one browser and see it as a deletion in another.

### Phase 5: adapter acceptance and cleanup

Keep the browser fixture for a fourth adapter and run the shared contract suite for
each registered adapter. Treat an adapter that needs new provider branches in
the common workflow, or fails a contract case, as incomplete.

Remove replaced Git components and unused messages. Rewrite `docs/git.md`, add
`docs/sync.md`, and explain the opposite direction words of the command line in
one place that both pages link to.

Phases 1 and 2 can run in parallel after the mockup. Folder work can proceed
independently of Dropbox.

## 19. Tests

### 19.1 Unit

- **Adapter acceptance.** Run the shared adapter suite for each provider and the
  browser fixture for a fourth adapter in section 8.3 when changing the extension
  boundary. Provider-specific transport and recovery checks still apply.
- **Classification.** Every row of the table in 7.3, as one table-driven test.
- **Shared fixture.** The same cases as JSON, read by the JavaScript classifier
  and by the Rust folder comparison, so the two cannot drift apart.
- **Choices.** Moving a conflict each way, undo, and dropping a choice when a
  version changes.
- **Baseline.** Test CRLF, a 409, and a failed baseline write after pushing B
  over A. Warn immediately. Test both outcomes from section 7.4, equal copies
  and a target reverted to A before the next check. Never retry automatically.
- **Paths.** Letter case, Unicode normalisation, names the server refuses, and
  attempts to leave the folder.
- **Ignore rules.** One JSON fixture of patterns and paths, read by the browser
  matcher and the Rust code. On Dropbox and Git, load, revert and save rules
  in the Ignore tab and refuse a stale edit. Verify only
  the target's root ignore file changed and the comparison refreshed.

### 19.2 One-way guarantee

The most important property, tested for all four targets:

- After Pull, the target is byte for byte what it was, and no commit or file
  modification time changed there. Git on a server is checked at the remote.
- After Push, the project's text and version list are unchanged.
- A check changes neither.

### 19.3 Dropbox scenarios

Run against a mock Dropbox server that enforces revisions:

1. First sync into an empty folder, and from a folder into an empty project.
2. First sync with equal, different and one-sided files.
3. Edits on each side, then on both.
4. A deletion on each side, confirmed and cancelled.
5. Edited here and deleted there, with both answers.
6. A file changes between check and transfer, on each side.
7. Push fails at the fourth of seven files, then finishes.
8. The token expires before and during a transfer.
9. The folder is renamed, deleted, or emptied.
10. A second browser with server history, and a guest without an account.
11. Pending suggestions: Push sends the accepted text. Pull waits when it would
    change that file, and goes ahead when it would not.
12. Select all six conflicts, expand, override the sixth row, then collapse and expand again.
    Pull, then Push. Skipped conflicts remain and neither operation changes them.
13. An ignored file on each side, a synced file that becomes ignored, and an
    ignore file that cannot be read.
14. A Dropbox conflicted copy is pulled as a new file. Deleting it in LibrePaper
    and pushing deletes it in Dropbox.

### 19.4 Folder scenarios

The same list where it applies, and also: an unmounted folder, a read-only file, a
full disk, a symbolic link out of the folder, an ignored file, a folder inside a
repository, and a folder already used by the command line.

### 19.5 Git regression

- Switch remote branches and verify the old preview disappears. Local branch
  names are read-only. Moving a reviewed ref invalidates the transfer.
- Introduce a deletion during a merge. Require confirmation of the final list
  before either direction transfers. Cancel and verify the destination.
- Push to another existing branch only after reviewing that branch. Refuse a
  moved destination. Verify the original selection and baseline remain intact.
- Reproduce Ana and Ben’s conflicting edits in 11.6. Verify the new branch
  descends from A, contains Ana’s edits and leaves B untouched. Open the pull
  request, reconcile externally and pull the result. Cover a taken name, a
  missing base, a stopped merge and an older companion.

`git-panel-browser.mjs`, `git-file-workspace-browser.mjs`,
`connections-browser.mjs`, `git-reader-browser.mjs` and `sync-cli.mjs` must pass.
Tests that check wording change with it. Tests that check behaviour do not.

### 19.6 Server

Access rules for each baseline route, one person unable to read another's rows,
revision conflicts, size limits, and removal with the project and the account.

### 19.7 Interface

Keyboard use of the dropdown and its link, screen reader names, a 320-pixel
panel, all seven languages, and an old desktop app with a new page and the
reverse.

## 20. Compatibility and rollback

| Combination | Result |
| --- | --- |
| New page, old desktop app | Git works except pinned transfers, which require an update. Folder is greyed out with an update note. Configured Dropbox sign-in uses a one-time code |
| Old page, new desktop app | The old Git panel works. A folder connection shows as a missing repository |
| Server rolled back after Phase 4 | The extra table is ignored. Dropbox is unavailable. No project data is affected |
| Desktop app rolled back after Phase 3 | Folder connections show as missing and return after updating |
| Old command line or GitHub Action, new `.librepaperignore` | The older tool does not know the file and syncs those paths. Update it, or use `.gitignore` in a repository |
| Existing Git connections | Kept as they are. The panel opens with the right Git target active |

No stored document format changes. Dropbox history starts empty, since #168 was
never released.

Dropbox can be turned off by removing the key from the configuration, without a
release.

## 21. Risks

| Risk | Likelihood | Effect | Response |
| --- | --- | --- | --- |
| People expect Dropbox to sync by itself | High | Stale copies, confusion | The permanent note, the badge and "Last checked". Watch for it in the mockup test |
| Pull and Push are confused | Medium | Changes go the wrong way | Full labels name the destination, deletions ask, and a Pull can be restored from History |
| Confusion about what a choice replaces | Medium | Surprise | Label whole files and conflicting lines explicitly |
| Desktop Dropbox sign-in is unreliable | Medium | No Dropbox in the app | Spike in Phase 0, copied code as fallback |
| Article PDFs fill the project | Medium | File limit reached | Offer file and folder ignore actions in the panel |
| One hard conflict holds up every file | Medium | Delay | Observe blocked transfers in the mockup test and revisit deferral |
| Large folders are slow or hit Dropbox limits | Medium | Slow checks | Metadata-only checks, `Retry-After`, and a measurement with 1,000 files |
| Rebuilding the Git panel breaks a working feature | Medium | Loss of trust | Adapter over existing code, and the existing browser tests as the gate |
| Dropbox changes made by several people at once | Low | Refused transfers | Revisions on every write |

## 22. Open questions

1. **Can History restore the exact state before a Pull?** See the Phase 0
   experiment and the backup rule in section 10.3.
2. **Is P1 clear?** Test whether people understand where choices move and
   which action actually writes the file.
3. **Should Dropbox and folders offer Decide later?** Keep the all-conflicts
   rule for ordinary transfers in v1. If testing shows frequent delays, consider
   leaving deferred paths and their baselines untouched while other files move.
4. **Does the desktop Dropbox sign-in work on all three systems?** The spike in
   Phase 0 decides between the browser flow and a copied code.
