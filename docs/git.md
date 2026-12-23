---
title: "Git"
---

LibrePaper can keep a web project and a Git repository in step. Coauthors who prefer the browser keep writing there, and their named versions arrive in the repository as commits. Coauthors who prefer their own editor push commits, and each one appears in the project's History as a named version under their name.

The `librepaper` command and the GitHub Action let Git do the merging. When a file changed on both sides, Git's usual conflict tools take over. The desktop app's Git sync compares files and combines edits to different parts of a text file itself. See [Sync a Git repository](#sync-a-git-repository). LibrePaper never stores a GitHub credential.

There are three ways to sync. The command line names them from the repository: `librepaper pull` brings the latest versions from the LibrePaper server into the repository, and `librepaper push` sends the repository's changes to the server.

| Way | Best for |
| --- | --- |
| The desktop Sync panel | Syncing by hand with [Git](#sync-a-git-repository) or a [local folder](#sync-a-local-folder) |
| [The `librepaper` command](#the-command-line) | Scripts, servers, and plain folders without Git |
| [The GitHub Action](#github-action) | Syncing automatically, with nobody's laptop involved |

In the browser, the Sync menu lists **Git** and **Local folder**, both greyed out. They need the desktop app.

## Sync a local folder

In the desktop app, open **Sync**, select **Local folder** and click **Choose
folder**. You can reuse a folder already linked to this project by the
`librepaper` command. LibrePaper refuses folders linked to another project,
folders inside Git repositories, your home directory and filesystem roots.

Review the changes in **Sync**. For conflicts, choose which version to keep
or use the bulk **Keep** controls. Conflicts start at **Skip**. **Pull into
project** brings in the reviewed folder changes, and **Push to folder** sends
the reviewed project changes. Confirm any listed deletions before applying
the transfer.

**History** shows activity. **Ignore** edits the folder's `.librepaperignore`.
The desktop app and CLI share the folder's lock, sync state, file safety rules
and recovery. Disconnecting forgets the desktop connection and keeps the CLI
link by default. Select **Also unlink this folder from the project** to discard
the saved sync baseline and make the folder available to another project. Your
files stay in place. Finish any interrupted sync before unlinking.

If the folder was replaced or restored from a backup, the panel says it is
unavailable. Choose the folder again. LibrePaper links it again and compares
every file, so a file that differs waits for your choice and nothing is deleted
without your confirmation. **Retry** finishes an interrupted sync even while the
folder is missing.

## Sync a Git repository

In the desktop app, **Git** syncs a project with one branch of a repository. It compares files, the way **Local folder** and Dropbox do.

### Connect a repository

1. Open the project in the [desktop app](desktop-app.html), open **Sync** and choose **Git** under **Sync with**.
2. Type the repository's address into **Repository** and click **Connect**. For a repository already on your computer, click **Choose a folder on this computer…** and pick its top folder.
3. The first time a project uses a remote address, the desktop app asks you to allow it.

A remote starts on its default branch. A folder uses the branch checked out in it. Git signs in to the host with your own SSH key or credential helper. See [Credentials](#credentials).

### Pull and push files

The panel lists the files that changed on each side. Nothing moves until you click a button. It also names any file that is left out, here and in **Local folder**, because it is not UTF-8 text or its path is too long or not allowed.

While the panel is open and the window visible, it checks the repository every five minutes. After you edit the project, it checks when you come back to the panel. Choose **Check for changes** to check at any time.

- **Pull** brings the repository's changes into the project and saves one version. If it replaces edits made in LibrePaper, those are saved first, as a version named "Before sync".
- **Push** sends the project's changes to the repository as one commit.

When both sides edited different parts of a text file, the edits are combined. Otherwise the file is listed as a conflict, and you choose which side's file to keep. Conflicts start on **Skip**, which leaves both sides as they are. Deletions need your confirmation.

In a folder on your computer, commit your own changes before you push. A protected branch can refuse a push. The rules for [ignored files](ignore.html) are read from the repository's `.librepaperignore` file, so edit them there.

### If you connected a repository before v0.0.106

Earlier versions connected a repository in another way, which merged Git histories. That way is gone. Connect the repository again, as described above, and choose the same branch as before: a remote starts on its default branch. The repository and the project are unchanged.

The first check after you reconnect cannot tell which side changed a file. Every file that differs is listed as a conflict, and you choose which version to keep. A file that was deleted on one side only is listed as a new file on the other, so pulling or pushing it brings it back. Skip it, and delete it on the other side too.

For a remote, the old copy that LibrePaper kept on this computer is not deleted. Work that existed only in that copy, such as an unfinished merge, is still there. It is in the `connections` folder of LibrePaper's local state folder: `~/.local/state/connections` on Linux and macOS, unless `XDG_STATE_HOME` is set, and the same layout under your user profile on Windows. Each project has its own folder there, and its copy is in the `repo` folder inside it.

### Credentials

Git signs in to GitHub, GitLab or any other host with your own SSH key or credential helper, just as it does on the command line.

On GitHub, the simplest setup is the GitHub CLI, which can create and upload an SSH key for you:

```sh
gh auth login   # choose SSH when asked for the Git protocol
```

Then connect with the SSH address, such as `git@github.com:owner/repo.git`, found on GitHub under Code → SSH. An `https://` address also works once `gh auth setup-git` has set Git's credential helper.

## The command line

The `librepaper` command comes with the desktop app's Homebrew, Scoop, Windows installer, `.deb`, `.rpm` and Nix packages. The plain macOS `.dmg` does not add it to your PATH. On a server, [install the command alone](cli.html#install).

### Sign in

Run `librepaper login` once to sign in on this computer for 90 days. On a server or in CI, use a project token instead:

1. In the project, open the Agent panel (the robot icon).
2. Open the Connect tab, then click **New token**.
3. Choose the **Edit** permission and set **Expires** to 180 days or 1 year. Edit tokens default to one day.
4. Copy the token from "Command line and MCP configuration".

See [Agent tokens](agents.html#agent-tokens).

Pass the token with `--token`, or set it for the shell without leaving it in your history:

```sh
read -rs LIBREPAPER_TOKEN && export LIBREPAPER_TOKEN
```

A project token works only for its own project. Creating a new project with `push --title` needs `librepaper login`.

### Pull and push

The first pull takes the project's address and the branch to sync. The repository remembers both, so later commands need neither.

```sh
librepaper pull https://app.librepaper.org/docs/<slug> --branch main
```

From then on, the everyday loop is:

```sh
librepaper pull     # bring web edits into your branch
librepaper push     # send your commits to the project
```

Pull fetches each named version as a commit on `refs/librepaper/main`, which is a ref LibrePaper keeps, not a branch you check out. It adds the project's current state as one more commit if it has unnamed edits, then merges the result into your branch. If the merge conflicts, resolve it the usual Git way and commit. Pull refuses to start while tracked project files have uncommitted changes. `--no-merge` fetches without merging, and skips that check.

Before merging, LibrePaper checks that the incoming tree will not overwrite an ignored, untracked file in the repository. If one would be replaced, the pull stops and names the path; move or rename that local file before trying again. In a sparse checkout, a working-tree push leaves paths marked `skip-worktree` out of deletion detection, so directories omitted by the sparse pattern stay on the project.

Push sends every new, changed and deleted file in one request. The project accepts all of them or none. The version takes its name from your latest commit subject, followed by "and N more" if several commits went out together. It is credited to that commit's author. Generated messages are truncated to 200 characters and authors to 100. Values supplied with `--message` or `--author` must fit those limits. Push is refused if a file you changed was also changed on the web since your last pull. Pull, then push again.

A text file renamed with its text unchanged is sent as a rename, so its comments stay on it.

To create a project from an existing repository, run `librepaper push --title "Thesis draft"`. To see what a first pull would do without writing anything, add `--preview`. Preview works only before the folder is linked.

### One branch, one project

A repository syncs one branch with one project. The commands only run on that branch, and they never switch branches for you. Other branches are yours for experiments: merge them into the synced branch with Git when they are ready. A repository linked to one project cannot be pushed to another.

### Plain folders

The commands also work in a folder that is not a Git repository. Pull writes the project's files into the folder directly. Files that changed only on the web are updated, files that changed only in the folder are kept, and files deleted on the web go to the trash. When a file changed on both sides, pull lists it and leaves it alone. Run pull again with `--mine PATH` to keep your copy, or `--theirs PATH` to take the web's. In a plain folder, `push` needs `--message`.

A plain folder that was replaced or restored from a backup is refused until you say it is the right one. Run `librepaper pull --rebind`. Pull then compares every file, and lists each one that differs as a conflict to settle with `--mine` or `--theirs`. A push left pending is settled first.

### After an upgrade

Earlier versions of `librepaper` could record a file they had skipped. A recorded file is trusted again once it is seen unchanged, or, in a repository, when the last synced commit holds it. Otherwise push says the files must be compared once after the upgrade. Pull, then push.

### If a push is interrupted

Run `librepaper push` again. Push saves the request before it sends it, so the retry finishes the earlier send first and then sends anything new. Until it succeeds, `pull` refuses to start.

The saved push is the exact request first sent. A retry uses its original
operation key, so the server can return the first result instead of creating a
second version. The server retains that receipt for 24 hours. Retry within that
window; after it expires, inspect project History and the repository before
starting a new push, because a lost response may already have been applied.

### Interrupted plain-folder pull

The command line also syncs plain folders. Before replacing or deleting an
existing file, it saves a recovery copy under
`.librepaper-sync-recovery/<operation>/<path>` and records the intended step in
the folder's sync state. If the process stops, the next `pull` or `push` checks
that step. When the file matches the intended result, it records the step as
complete. If the file matches neither the before nor after version, sync marks
that path uncertain and requires a fresh comparison; it does not infer that
the path was agreed or authorize a deletion from the uncertain record.

Review the current file and its recovery copy before resolving a conflict or
choosing `--mine` or `--theirs`. Keep the recovery directory until you no
longer need those original bytes. The copies preserve each file's earlier
bytes. Earlier successful file operations can remain applied if a later
operation fails. The desktop [Local folder provider](#sync-a-local-folder) uses
the same recovery state.

## GitHub Action

The [`LibrePaper/sync-action`](https://github.com/LibrePaper/sync-action) runs pull and push on GitHub. Every push to your branch reaches the project at once. Web edits reach the repository on a schedule.

1. Create a project token, as described in [Sign in](#sign-in). Choose the **Edit** permission and a longer expiry, since Edit tokens default to one day. The Action stops when its token expires. In the repository, add the token as a secret named `LIBREPAPER_TOKEN` (Settings → Secrets and variables → Actions).
2. Save this workflow as `.github/workflows/librepaper.yml`, with your project's address:

```yaml
on:
  push:
    branches: [main]
  schedule:
    - cron: "0 * * * *"          # hourly
  workflow_dispatch:
concurrency: librepaper
jobs:
  sync:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          ref: main
          fetch-depth: 0
      - uses: LibrePaper/sync-action@v1
        with:
          project: https://app.librepaper.org/docs/<slug>
          token: ${{ secrets.LIBREPAPER_TOKEN }}
          branch: main
```

Keep `branch` equal to the `ref` that `actions/checkout` uses. The first run links the repository and the project, bringing each side's files to the other. If a file differs on both sides, that first run stops, and someone merges it once on a computer.

Hourly is a good default. A run with nothing new costs one small request. On a private repository, hourly uses about 730 of GitHub Free's 2,000 monthly minutes. Every 15 minutes would exceed them. Public repositories run free. To sync immediately, click **Run workflow** in the Actions tab. To sync only during working hours, use a cron line such as `"*/30 8-20 * * 1-5"` (times are UTC).

The Action never merges text, force-pushes your branch, or bypasses branch protection. It does force-update only its own bookkeeping refs under `refs/librepaper/*`, which keep sync state between runners. When a push is refused and a pull leaves nothing to merge, it pushes once more. When both sides changed a file, it commits the web's version to a `librepaper/sync` branch and opens a pull request titled "LibrePaper changed files you also changed". The run then fails on purpose so it shows red. Merge the pull request, and the next push sends the result to the project.

If someone advances `librepaper/sync` manually, the Action stops rather than replacing that branch. Check repository permissions and the branch. Merge any manual work into the target branch through a pull request, then retire `librepaper/sync` before running the Action again.

Anyone who can push to the repository can change the project this way. Each change is a named version under the Git author, visible and restorable in History. To stop the Action, delete its token in the Agent panel.

## What syncs

Files sync if the project accepts their extension. That covers sources such as `.tex`, `.typ`, `.qmd`, `.md`, `.bib` and `.csv`, and figures and fonts such as `.png`, `.svg`, `.pdf` and `.woff2`. Text files must be UTF-8, and line endings are kept as they are.

These stay out:

- files your `.librepaperignore` or `.gitignore` excludes, and hidden files such as `.gitignore` itself;
- files you mark with the `-librepaper` attribute in `.gitattributes`, such as `notes.tex -librepaper`;
- build outputs the project does not accept, such as `.aux` and `.log`. A rendered PDF is accepted as a figure, so add it to `.gitignore` to keep it out;
- comments, suggestions and chat, which live only in the web project. Pending suggestions are left out of pulled text.

A project holds up to 200 files. Your server may set other limits.

For a Quarto project, the repository can also be the [Run directory](notebooks/quarto.html#git) your code runs in. Scripts such as `.R` and `.py` are not accepted by the project, so they stay in the repository.

### Versions and commits

Each named version becomes one commit. The commit is authored by the person who saved the version, with an address made from their name at the site's host. It is dated when the version was saved and titled with the version's name. A `LibrePaper-Version` trailer records which version it was. Each push becomes one named version, and it is not turned back into a second commit when you pull. If the project's history was trimmed past your last pull, pull starts again from the current files as one new commit. The commits you already have stay as they are.

## Troubleshooting

| Message or symptom | What to do |
| --- | --- |
| Pull refuses: uncommitted changes | Commit, then pull again. |
| Pull refuses: a push is pending | Run `librepaper push` first. |
| Push says an earlier push was sent under a different sign-in | Sign in as the same account, then run `librepaper push` again. |
| Wrong branch, or detached HEAD | `git switch` to the synced branch. |
| No branch set | Run pull once with `--branch BRANCH`. |
| Push says "Pull first." | Someone edited the same file on the web. Pull, resolve, push. |
| Push says files must be compared once after the upgrade | Pull, then push. |
| The folder is not the one that was synced here before | Run `librepaper pull --rebind`, or choose the folder again in the desktop app. |
| Push says a suggestion is pending | Accept or reject the suggestion on the web, then push. |
| Sign-in fails | The token expired or was revoked. Create a new one and update `LIBREPAPER_TOKEN`. |
| The Action says a send from an earlier run is still pending | Re-run the push workflow, or run `librepaper push` in a clone. |
