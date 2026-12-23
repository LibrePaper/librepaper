---
title: "Git"
---

LibrePaper can keep a web project and a Git repository in step. Coauthors who prefer the browser keep writing there, and their named versions arrive in the repository as commits. Coauthors who prefer their own editor push commits, and each one appears in the project's History as a named version under their name.

Git does all the merging. When a file changed on both sides, Git's usual conflict tools take over. LibrePaper never stores a GitHub credential.

There are three ways to sync. The command line names them from the repository: `librepaper pull` brings the latest versions from the LibrePaper server into the repository, and `librepaper push` sends the repository's changes to the server. The Sync panel sits in the project, so it names them from the project: **Push** does what `librepaper pull` does, and **Pull** does what `librepaper push` does.

| Way | Best for |
| --- | --- |
| The desktop Sync panel | Syncing by hand with [Git](#sync-a-git-repository) or a [local folder](#sync-a-local-folder) |
| [The `librepaper` command](#the-command-line) | Scripts, servers, and plain folders without Git |
| [The GitHub Action](#github-action) | Syncing automatically, with nobody's laptop involved |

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

The panel lists the files that changed on each side. Nothing moves until you click a button.

- **Pull** brings the repository's changes into the project and saves one version.
- **Push** sends the project's changes to the repository as one commit.

When both sides edited different parts of a text file, the edits are combined. Otherwise the file is listed as a conflict, and you choose which side's file to keep. Conflicts start on **Skip**, which leaves both sides as they are. Deletions need your confirmation.

In a folder on your computer, commit your own changes before you push. A protected branch can refuse a push. The rules for [ignored files](ignore.html) are read from the repository's `.librepaperignore` file, so edit them there.

## The older Git panel

Earlier versions of the desktop app connected repositories in another way, which merges Git histories. A project already connected that way keeps the panel described here. To move it to the newer Git, finish any open merge, push what is waiting, click **Disconnect repository…**, and connect again. New projects cannot use the older panel.

The project behaves like a Git remote that cannot merge. Its named versions arrive on a reference called `refs/librepaper/main`, and it accepts a push as one new named version. So every merge happens in the repository, where Git can do it. Each button moves changes one way, and nothing runs the other direction behind your back. When an action cannot run yet, the panel says why, as Git would. The refusal for a project that has changed since the last push reads **Push to repository first**.

### The first sync

A new connection starts with a first sync. Right after you connect, the panel compares the repository with the project. It lists the files in groups: different on both sides, only in the repository, only in the project, and identical. Files LibrePaper cannot take, and files it leaves out, are listed too and stay in the repository.

After you connect a remote, pick the repository branch from the **Branch** list at the top of the panel. It lists origin's branches, starting at its default branch, and the comparison updates for the branch you pick. A folder syncs the branch checked out in it.

When no file differs on both sides, and a remote has only one branch to choose from, the first sync runs by itself. Otherwise the panel waits for you. Choose a branch if the remote has several, then choose what to do with the files that differ:

- **For files on both sides: keep the repository's** takes the repository's version of each.
- **For files on both sides: keep the project's** takes the project's version of each.
- **Merge line by line** keeps both sides' changes and stops on lines that conflict. See [Conflicts](#conflicts).

None is preselected. Click **Do the first sync** once you have chosen. The keep options appear only when a file differs on both sides. Nothing is deleted on either side. A file that is on one side only is copied to the other. If you merged line by line and settled conflicts, committing the merge finishes the first sync by itself. **Finish first sync** appears only when that step failed; click it to run the first sync again.

### Sync

After the first sync, **Changed in Git** and **Changed in LibrePaper** list the files ready to transfer. Click a filename to see its changes in the editor. Click the short hash beside **Changed in Git** to review incoming commits. Use **Show more** and **Show less** to expand or collapse long lists.

- **Pull** (incoming changes) brings the repository's changes into the project as one named version. For a remote, the app fetches from the host first, so origin's new commits appear in the list. The arrow beside **Pull** opens **Version name**, initially set to the commit summary or the subject of the newest incoming commit.
- **Push** (outgoing changes) sends the project's versions to the repository: for a remote, all the way to the host. The versions are listed when there is more than one. For a remote, the arrow beside the button pushes to a review branch named `librepaper/` and the project's name instead of the branch. A review push never forces anything. After it, click **Open pull request** to start the pull request on your host.

When nothing moves in either section, the Sync tab shows **Up to date** with a check mark, the line "No incoming or outgoing changes.", and both buttons disabled. The refresh button in the panel's header checks again. Its tooltip says when the repository was last checked; after a check that failed, the tooltip shows no time. The app checks the repository about every 15 minutes in the background, and every 5 minutes while the panel is open, so incoming changes appear without a click. A check only reads and never applies anything; it waits while a transfer runs or a merge is open. Until a comparison is loaded, a button stays disabled with **Check again to see what would move.** under it. If the project changed a file since your last **Push**, **Pull** refuses. The incoming section then lists the files and offers the button **Push to repository first**, which runs **Push**. A pending suggestion in a file also stops a pull or a push until you accept or reject it. The Sync icon in the rail carries a count when something waits.

With a local folder, pulling and pushing refuse while tracked files have uncommitted changes. **Pull** also refuses when the project changed a file that the repository changed too, and offers **Push to repository first**.

### Conflicts

When **Pull**, **Push** or the first sync meets a file that changed on both sides, the merge stops and the editor area opens the first conflicted file. The panel lists the files that conflict. Pulling and pushing wait until you settle it.

Remotes and local folders get the same conflict tools. Each conflicted file is one row in the panel, and clicking the row opens that file in the editor area. The two sides are the project's version and the repository's version:

- Keep one side's version of the conflicting lines, or pick lines or edit the result by hand. **Use both** keeps both sides' lines. Saving a file settles it and opens the next conflicted file, until none is left.
- For binary files, symbolic links and files too large for the editor, choose which side to keep for the whole file.
- If the file or merge changes after the conflict opens but before you save, saving is refused. Copy your edits, reopen the conflict to compare the versions, then reapply your edits.
- **Commit merge** waits until every file is settled. Then it commits the merge and finishes what stopped: it pushes to the repository, pulls from it, or finishes the first sync, and its label says which. If that step fails, the error shows in the panel and you can run it again from its button.
- **Abort merge** cancels the merge and puts the branch back to how it was before the merge. Choices you made on files are lost. It asks first.
- The folder icon in the panel's header opens the clone (or your local folder) in your file manager, if you prefer your own tools.

For a local folder, you can also settle the files in your own editor and commit the merge there, then pull or push again. The panel picks up the result either way.

### Layout

The panel has three tabs, **Sync**, **History** and **Ignore**. The header has two controls: refresh checks the repository again, and the folder icon reveals a local folder in your file manager. The panel has no menu.

The **Sync** tab starts with the repository's name and branch on one line. When something blocks the connection, a bordered card comes next with the step that fixes it: an update of the desktop app, a sign-in, a missing folder (with **Disconnect**), or an interrupted transfer (with **Retry interrupted transfer**). While the card shows, the changes are not shown below it. Otherwise the changes come next: the incoming and outgoing sections, or the conflicts while a merge is open. Under them, **Last synced** shows when the newest transfer that worked ran.

At the bottom of the Sync tab is the repository footer. It offers these actions: **Open on the host** (for a remote), **Git documentation**, and **Disconnect repository…**.

A remote syncs the branch you chose in the first sync. A local folder syncs the branch checked out there, and it must stay checked out. For a remote with multiple branches, click the branch beside the repository name to change which branch the project is compared with. Nothing is pulled or pushed until you do it.

**Disconnect repository…** asks first. For a remote, it moves LibrePaper's copy of the repository on this computer to the Trash. For a local folder, the folder is left alone, and you can tick **Also remove the link from the repository** to delete the `refs/librepaper/` references too. The repository and the project stay as they are either way. Each computer connects on its own.

Work that you have not pushed, such as a merge you resolved or edits you made in the copy itself, is only in that copy. To get it back, restore the folder with the repository's name from the Trash. Disconnecting a remote, or removing a local folder's link, is refused while a send to the project is pending.

If a transfer was interrupted, the panel offers **Retry interrupted transfer**. Pulling and pushing wait until it is settled.

In the browser, the panel shows the last change sent from a repository and asks you to open the project in the desktop app to connect it.

### Ignore

Open **Ignore** to edit [the ignore rules](ignore.html) for both directions of sync. You can also edit `.librepaperignore` directly at the repository root. In a managed clone, **Save** creates a local commit. In a local checkout, **Save** leaves the change for you to commit.

### History

The **History** tab lists every transfer kept for this connection, newest first, grouped by day. Each row has a past-tense label and the time, for example **Pushed to repository**, **Pulled 2 files**, **Initial sync**, **Connected repository** or **Push failed**. Failed entries are open. Open any other entry to see what it did, and **Technical details** under it for the Git commands it ran. The last 20 entries are kept. The last synced commit is one line at the end of the tab. **View project history** opens the project's History.

### Credentials

Git signs in to GitHub, GitLab or any other host with your own SSH key or credential helper, just as it does on the command line. If sign-in fails, the panel shows the steps for your host and system.

On GitHub, the simplest setup is the GitHub CLI, which can create and upload an SSH key for you:

```sh
gh auth login   # choose SSH when asked for the Git protocol
```

Then connect with the SSH address, such as `git@github.com:owner/repo.git`, found on GitHub under Code → SSH. An `https://` address also works once `gh auth setup-git` has set Git's credential helper. The panel's sign-in help shows that command.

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

Run `librepaper push` again. Push saves the request before it sends it, so the retry finishes the earlier send first and then sends anything new. Until it succeeds, `pull` refuses to start. In the desktop Git panel, **Retry interrupted transfer** only settles the pending send; it does not repeat the pull or push that stopped. Start that transfer again afterwards.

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
| Panel says a transfer was interrupted | Choose **Retry interrupted transfer**, then pull or push again. |
| Panel says **Push to repository first** | The project changed a file since your last **Push**. Click **Push to repository first**, resolve any conflict, then click **Pull** again. |
| Panel says the repository is linked to another project | Open that project, or click **Unlink and connect here** to move the link to this one. |
| Sign-in fails | The token expired or was revoked. Create a new one and update `LIBREPAPER_TOKEN`. |
| The Action says a send from an earlier run is still pending | Re-run the push workflow, or run `librepaper push` in a clone. |
