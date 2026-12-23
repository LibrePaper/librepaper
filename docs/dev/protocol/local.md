# Local helper protocol

The local helper (`librepaper local start`) and the desktop app agree on a
wire version. It is separate from the release version people install.

The wire version uses [semantic versioning](https://semver.org/),
`MAJOR.MINOR.PATCH`.

- A major goes up on a breaking change, such as a removed or renamed field
  or route. The helper keeps older majors working through migrations.
- A minor goes up on an addition, such as a new optional field or route. It
  goes back to 0 when the major goes up.
- A patch goes up on a fix that a page must rely on and that changes no
  shape. It goes back to 0 when the major or minor goes up.

The helper answers every major whose successor came out less than six months
ago. An older major stops being answered after that.

| Version | Release | Date | Changes |
| --- | --- | --- | --- |
| `3.0.0` | `0.0.52 or later` | 2026-10-25 | Render pipeline replaces typed builders; shapes changed after this without a bump |
| `3.1.0` | `0.0.66` | 2026-11-04 | Version published in the page global; lenient decoding of non-confirmed request bodies |
| `3.2.0` | `0.0.72` | 2026-11-11 | Run directory routes; `notices` on the job status |
| `3.3.0` | `0.0.80` | 2026-11-16 | `run-directory/has`; `wanted` on job requests; `options.refresh_cache` on Quarto jobs; Typst jobs run through Calepin and return `results`. Shipped in 0.0.75 and 0.0.78 without a bump |
| `3.4.0` | `0.0.97` | 2026-12-10 | `connections/...` routes for the Git panel: `check`, `first-sync`, `project/pull`, `project/push`, `origin/sync`, `abort`, `commit`, `retry`, `activity`, `conflict/read`, `conflict/save`, `reveal`; `resolve` takes `incoming` and `current` and keeps one side's conflicting hunks only; `unlink` on connect, connect-local and disconnect; new status fields |
| `3.5.0` | `0.0.98` | 2026-12-12 | `connections/to-repository` and `connections/to-project` (end-to-end transfers, `target` and `message`); `connections/file`; `connections/branch`; `origin.incoming_files` and `origin.outgoing_files` and a top-level `branches` in the `connections/check` answer |
| `3.6.0` | Unreleased | — | `connections/ignore/read` and `connections/ignore/save` for the linked repository’s root `.librepaperignore` |
| `3.7.0` | Unreleased | — | `folders/...` routes to connect, compare, and sync a plain local folder; every Git transfer and file read needs the `review_token` of a check; `pending_id` in the status |
| `3.8.0` | Unreleased | — | Experiment: `branch/...` routes to sync a branch of a remote repository or a folder on this computer as a set of files |

## Git connection routes (3.4.0)

Each route takes `project` (the page address). The panel needs `3.7.0`: an older app has no
review tokens, so the page shows the connection and asks for a newer app. `check` answers a
`review_token`, which `first-sync`, `to-project`, `to-repository` and `file` require. A missing
token is refused with 409 `review-required`, a token that no longer matches with `review-stale`.

A page from before `3.7.0` can connect and check, but its transfers and file reads send no token.
Their `review-required` answer says the page is too old and to reload it, and such a page shows
those words. A newer page does not check or transfer on an app older than `3.7.0`: it asks for a
desktop app update first.

The token covers the root `.librepaperignore`, `.gitignore` and `.gitattributes` when they are
regular files. A link is not followed. A file over 4 MiB fails the check with 413.

`connections/pull`, `connections/push`, `connections/project/pull`, `connections/project/push`
and `connections/origin/sync` belong to pages that send no token. They answer 409
`review-required` and do nothing else. They stay in the wire because removing a route needs a
new major version.

- `connections/check` `{branch?}`: fetches without merging. Before a URL connection's first sync, `branch` switches the clone to that branch first. Answers `status`, `first_sync` (preview,
  `branches`, `branch`), `project` (new versions and files), `branch` (what a push would
  send), `origin` (incoming and outgoing commits) and `steps`. When some files cannot be sent
  until they are compared with the project, `branch.files` is empty and `branch.uncompared`
  lists those paths. The answer still has a `review_token`: `to-repository` merges the project
  into the branch, which compares them, and the page offers no `to-project` until then. After the first sync, an origin that
  cannot be fetched does not fail the check: `origin` is `{error}`, the failure's JSON body
  (with its `reason` and `message`), and the other sides are still answered. Before the first
  sync it fails the check. `origin` also carries `incoming_files` and `outgoing_files`, lists of
  `{path, change}` from the diffs against `@{upstream}` (with no upstream, every file of the
  branch is outgoing). The answer's top-level `branches` lists origin's branches, `[]` for a
  local connection.
- `connections/first-sync` `{keep: "repository" | "project" | "merge", branch?}`: merges the
  project into the repository, sends the result to the project, then to origin. Nothing is
  deleted. Conflicts answer `stopped: "conflicts"`; call it again with `keep: "merge"` to finish.
- `connections/abort` and `connections/commit` work with local folders and managed clones.
  `commit` answers 409 `conflicts` with `paths` while any are left.
- `connections/retry` `{pending_id}`: settles only the identified send to the project that
  was interrupted. Status includes `pending_id` while a send is pending. A retry for a
  replaced or settled send returns 409 `pending-stale`. Older Git clients may omit the ID.
  Start the original transfer again after the pending send settles.
- `connections/activity`: the newest 20 entries of the connection's log, newest first.
- `connections/conflict/read` `{path}` and `connections/conflict/save` `{path, text, revision}`
  work with local folders and managed clones. `read` returns a revision bound to the merge
  commits and current file bytes. `save` requires that revision and refuses conflict markers
  (`markers`) or a stale revision (`stale-conflict`). After a stale refusal, read again and
  reapply edits. For a whole-file choice, the `binary`, `not-text` and `too-large` errors
  include a `revision`. Send it with `keep` to `connections/resolve`.
- `connections/reveal`: opens the repository folder in the file manager.

Since 3.6.0, POST `connections/ignore/read` with `{project}` to get
`{text, revision}`. A missing file reads as empty. POST `connections/ignore/save`
with `{project, text, revision}` for the updated pair. A changed file or branch
returns 409 `stale-ignore`. Saving leaves a local folder edit unstaged and
commits only this file in a managed clone, without pushing.

Routes added in 3.5.0:

- `connections/to-repository` and `connections/to-project`: end-to-end transfers, taking
  `target` and `message`.
- `connections/file` `{project, path, side}`, `side` `"incoming"` or `"outgoing"`: reads both
  sides of one file for a diff and changes nothing. Answers `{path, side, old, new, binary,
  too_large}`, where `old` and `new` are the file's text or `null` when absent on that side.
  A side over 1 MiB answers `too_large: true` with both texts `null`; a side with a NUL in its
  first 8000 bytes, or that is not UTF-8, answers `binary: true` with both texts `null`. A `path`
  that is empty, absolute, has a `..` part or a NUL is refused with 400 and reason `path`.
- `connections/branch` `{project, branch}`: URL connections only, after the first sync. Fetches
  origin and switches the clone to `branch`, so the next check compares it. Answers
  `{status}`. A local connection is refused with 409 `local`, a branch origin does not have with
  400 `branch`.

Changed routes:

- `connections/resolve` also accepts `keep: "incoming"` and `"current"` for conflicting
  hunks. Pass the `revision` from `connections/conflict/read` with the choice. Local folders
  require it. Legacy `project` and `repository` choices commit the last resolution automatically.
- `connections` (connect), `connections/local` and `connections/disconnect` accept `unlink`.
  Connecting a repository linked to another project answers 409 `linked` with `linked_to`
  unless `unlink` is true. Disconnect ignores it for URL connections, whose clone it
  moves to the system trash. A pending send refuses it with 409 `pending`.
- The `merging` status gains `ready` (no conflicts left) and `hunks` (conflict blocks per file).
  The status also gains `remote_web`, `review_branch` and `clone_path`.

Allowing a new remote through the desktop shell: the shell adds `X-LibrePaper-Shell-Ask: 1` to
every request it forwards to the helper, which means it can show an Allow and Cancel dialog. When
a connect needs the person's permission for a remote the project holds no grant for, the helper
answers 403 with `{"reason": "ask", "ask": "<id>", "question": "...", "error": "..."}` and keeps
`<id>` as a pending ask for five minutes. The shell shows the question and, on Allow, sends the
same request again with `X-LibrePaper-Shell-Answer: <id>`; the helper then keeps the grant. A
request without the ask header gets the folder chooser instead, as before. Only the shell can add
these headers, so the page never sees the `ask` body and cannot answer for the person.

## Local folder sync (3.7.0)

Call these authenticated POST routes with `since: "3.7.0"`. Each body carries
`project`, a project URL on the requesting origin.

| Route | Additional body fields | Reply |
| --- | --- | --- |
| `folders/status` | | `{connected, root, pending, signed_in}`, with `pending_id` during an interrupted send, `unlink_token` when the selected folder can be unlinked, and `missing` and `reason` if the selection needs attention |
| `folders/choose` | | Opens the native picker and returns status. Cancelling returns the prior status. |
| `folders/disconnect` | Optional `unlink_token` from the confirmed status | Forgets the selected folder and returns status. With the token, also clears the CLI link and baseline after revalidating the locked folder and checking for unfinished recovery. Project and local files stay in place. |
| `folders/check` | | `{review_token, rows, empty_target}` |
| `folders/apply` | `review_token`, `paths`, `direction` (`toProject` or `toTarget`), `reviewed_deletions`, `leave`, optional `message` | Status after transferring selected paths |
| `folders/file` | `review_token`, `path` | `{oldText, newText}` with the project first, or `{binary: true}` or `{tooLarge: true}` |
| `folders/ignore/read` | | `{text, revision}` for the root `.librepaperignore` |
| `folders/ignore/save` | `text`, `revision` | The updated `{text, revision}`, or 409 `stale-ignore` |
| `folders/retry` | `pending_id` | Status after settling the identified push, or 409 `pending-stale` if it was replaced or settled |

Checking records equal eligible files in the CLI baseline and returns an
opaque token for the reviewed project revision and folder contents. Each row
has a `path`, a `kind` of `import`, `export`, `deletedLocal`, `deletedRemote`,
`conflict`, or `blocked`, and booleans `local` (project copy) and `remote`
(folder copy). Include conflicts skipped or decided for the other direction in
`leave`. Applying a stale review returns 409 `review-stale`. An empty folder
can receive project files, and sending from it is refused.

Choosing, checking, and applying use the canonical folder and the CLI's
folder lock. A previous send awaiting confirmation stops a comparison,
transfer, or change of folder until the saved request settles.

### Branch routes (experiment)

An experiment, not part of the stable protocol: a project syncs with one branch
of a Git repository as a set of files, beside `connections/*`. The repository is a
remote or a folder on this computer; the status of a folder has `local: true`. All
are authenticated POST routes whose body carries `project`.

| Route | Additional body fields | Reply |
| --- | --- | --- |
| `branch/status` | | `{connected, signed_in, pending}`, with `url` (no credentials, or the folder's path), `branch`, `pending_id`, `local` for a folder, and `missing` when the local copy or the folder is gone |
| `branch/connect` | `url` or `folder: true`, optional `branch` | Status. `url` connects a remote, as before; `folder: true` opens the folder chooser and choosing a folder is the permission. Without `branch`, a remote's default branch (or `main` for an empty repository), or a folder's checked out branch. Neither: the connected repository again, to switch branch or restore a lost copy (409 `not-connected` when there is none). A cancelled chooser answers the status. 400 when both are given, 400 `not-repository` for a folder that is not the top of a Git working tree, 409 `detached` when no branch is checked out. May answer 403 `ask` like `connections/connect`. 409 `branch-missing` when the repository has branches but not this one. |
| `branch/branches` | | `{branches, default}` of the connected remote |
| `branch/disconnect` | | Status. Refused with 409 `pending` while a send is pending. |
| `branch/check` | | `{review_token, rows, empty_target}`, after fetching. A row `combined` is a file both sides changed in different places. For a folder with the connected branch checked out, `uncommitted: [paths]` lists tracked files with edits in no commit; it is left out otherwise. |
| `branch/file` | `path`, `review_token` | `{oldText, newText, mergedText, conflicts, binary, tooLarge}`, from the last check |
| `branch/apply` | `review_token`, `paths`, `direction`, `reviewed_deletions`, `leave`, optional `message` | Status. A push answers 409 `changed` when someone else pushed since the check, and 409 `push-refused` with the remote's words when it refused. A push to a folder answers 409 `dirty` with `paths` when a tracked file has edits in no commit, 409 `detached` when no branch is checked out, and 409 `worktree-refused` with Git's words in `error` when Git would not update the folder. A pull is not affected by uncommitted edits. |
| `branch/retry` | `pending_id` | Status after settling the identified push |

## Run directory (3.2.0)

Pressing "Run code" on a Quarto document runs its code with a folder of the person's own as
its working directory, so `read.csv("data/x.csv")` and `source("R/helpers.R")`
work as they do in RStudio. The companion keeps one such folder, the Run
directory, per origin and project. It is stored on the computer only and never
uploaded. Before each Quarto render the companion links the folder's entries
into the project's hidden workspace (the project's own files win on a clash)
and runs Quarto with `--execute-dir <run directory>`. A Quarto render with no
Run directory is refused, and the page asks the person to choose one.
When the job's `options.refresh_cache` is true, Quarto also gets `--cache-refresh`. A page sends it with `since: "3.3.0"`.

The routes authenticate like the `connections` routes: the bearer credential
and the `X-LibrePaper-Origin` header. A page calls them with `since: "3.2.0"`.
`run-directory/has` came in 3.3.0 and is called with `since: "3.3.0"`.
Each takes a project slug and answers a status, or a refusal as
`{"error": "..."}`.

| Route | Body | Does |
| --- | --- | --- |
| `GET run-directory?project=<slug>` | none | Answers the status. |
| `POST run-directory/choose` | `{"project"}` | Opens the native folder chooser titled "Choose the folder your code runs in", stores the folder and answers the status. Cancelling answers the current status. A chooser already open answers 409. |
| `POST run-directory/default` | `{"project"}` | Creates `<home>/LibrePaper/<project>`, stores it and answers the status. |
| `POST run-directory/open` | `{"project"}` | Opens the stored folder in the system file manager and answers the status. Answers 404 when none is set or it no longer exists. |

A missing project is a 400. The status is:

```json
{"project": "paper-abc", "path": "/home/me/Dropbox/research", "exists": true, "suggested": "/home/me/LibrePaper/paper-abc"}
```

`path` is `null` when none is set. `exists` is `false` when a path is stored
but is no longer a folder. `suggested` is always the default location, and is
not created by asking for it.

### Notices on the job status

A job status may carry `notices`, a list of `{"kind", "path"}`. The field is
left out when empty. `path` is relative to the workspace, with forward slashes.

- `clash`: the path is both a project file and an entry of the Run directory.
  The project's copy is the one in the workspace.
- `not-linked`: an entry of the Run directory could not be made available, for
  example on a Windows network drive.
