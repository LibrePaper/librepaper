# LibrePaper for Visual Studio Code

This directory contains the VS Code extension. The extension targets VS Code
1.96 or newer and Node 24 for its build tooling.

## Local development

Install dependencies, then build the extension from this directory:

```sh
npm ci
npm run package
```

Install the
generated VSIX in a development profile with `code --install-extension` and
reload the Extension Development Host after source changes. The extension
starts `librepaper bridge`; use the desktop application's CLI or a compatible
`librepaper` executable on `PATH` while developing. Set the machine-scoped
`librepaper.binaryPath` setting when testing another executable.

The bridge cache is kept under VS Code global storage, separate from the
Neovim cache. The extension uses virtual `librepaper:` URIs, so it does not
need a workspace folder and does not write project files into the opened
workspace.

## User flow

Sign in with **LibrePaper: Sign In**, then run **LibrePaper: Open Project**.
The default server is `https://app.librepaper.org`; enter a custom server in
Sign In for a self-hosted installation. Use the Explorer's
**LibrePaper Files** view to open and manage files. Preview, Run code, and
comments are available from the command palette and editor context menus.

The extension intentionally keeps one active project. A dirty project buffer
is preserved locally when switching only after the user confirms. The bridge
flushes pending edits when the extension is deactivated, but a local cache is
not a backup.

## Packaging

The package script creates VSIX files under `dist/`. The release workflow
attaches them to the GitHub Release. Optional marketplace publishing uses the
Actions secrets `VSCE_PAT` and `OVSX_PAT`.
