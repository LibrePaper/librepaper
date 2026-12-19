# Visual Studio Code

The LibrePaper extension lets you edit a project in Visual Studio Code while
your collaborators work in the web or desktop app. It keeps a single project
open at a time, mirrors its files into a virtual `librepaper:` filesystem, and
uses the LibrePaper bridge for live synchronization.

## Install

Choose the VSIX for your platform from the [release assets](https://github.com/LibrePaper/librepaper/releases).
Platform packages include the LibrePaper CLI. The universal package uses an
existing installation. In VS Code, choose **Extensions → … → Install from VSIX…**
or run this example for Linux x64 from the download directory.

```sh
code --install-extension librepaper-*-linux-x64.vsix
```

To build the universal VSIX from a checkout, use Node 24.

```sh
cd editors/vscode
npm ci
npm run package
```

The VSIX is written to `editors/vscode/dist/`.

## Setup

The extension needs the LibrePaper CLI. It first looks for a bundled
`bin/librepaper`, then for `librepaper` on `PATH`. If neither is available,
install the matching desktop/CLI package for your operating system or set
**LibrePaper: Binary Path** to an absolute executable path. The setting is
machine-scoped so a workspace cannot silently replace the CLI used by the
extension.

Run **LibrePaper: Sign In** and complete the CLI device sign-in. The hosted
server is `https://app.librepaper.org` by default. Enter a different server in
that prompt for a self-hosted deployment. **LibrePaper: Open Project** accepts
a project slug or link and lists projects when no argument is supplied.

## Use

Open the **LibrePaper Files** view in the Explorer, then choose a file. The
command palette and Explorer context menu provide project switching, add,
rename and delete, preview, Run code, and Open in Web. The preview and runner
accept HTML or PDF where the document supports both. Comments are available
through VS Code's Comments view. Select text to add a comment, then reply,
resolve, or reopen the thread in the editor.

Open a Markdown or Quarto file and choose **LibrePaper: Preview** for a live
draft beside the source. Select **Run HTML** or **Run PDF** to render it.
Use **Draft** and **Output** to switch between the live text and the last render.
Use **LibrePaper: Choose Run Directory** to select a local folder for code that
reads data files.

Only one project is active. Switching preserves dirty virtual-document buffers
locally after confirmation. Save before switching. The extension opens the project's main source when the
project is opened.

## Limitations and privacy

The bridge process and its local cache run on your computer. Source text,
edits, comments and presence are sent to the selected LibrePaper server under
that server's access rules. The extension does not upload a project to a
different server without an explicit server choice. Run code requires workspace
trust and a confirmation because project code and extensions can execute
locally. Quarto uses `quarto` on `PATH`. R and Python are used by Quarto as
configured on the computer. A Run directory is optional for ordinary documents
and supplies local data and scripts for Quarto runs. Typst and `latexmk`
produce PDF output. HTML output does not run scripts. After a successful
Quarto HTML render, choose **Share cell outputs** to send results to collaborators. Virtual files are not ordinary workspace files and
are not included in unrelated editor backups or Git operations.

Offline edits can remain in the bridge's local cache and synchronize after
reconnection. A cache is not a backup: keep normal backups of important work.
