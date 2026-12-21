---
title: "Dropbox sync"
---

Dropbox sync lets you manually exchange files between one LibrePaper project and a folder in your Dropbox. It is a per-project operation: LibrePaper does not watch Dropbox or synchronize changes in the background.

## Configure the Dropbox app

The deployment needs a Dropbox app key at build time. Set `VITE_DROPBOX_APP_KEY` in the environment used to build the web app. Choose **Full Dropbox** for access to existing folders. This permission covers the whole account even though LibrePaper exchanges files only in the chosen folder. Enable the `files.metadata.read`, `files.content.read`, `files.content.write` and `account_info.read` scopes, and add the exact same-origin redirect URI `https://paper.example/dropbox-callback.html` (replace the host with the deployed origin). The callback page must be served at `/dropbox-callback.html`.

The browser opens a popup for OAuth authorization code flow with PKCE. The access token is temporary and held in browser memory only; it is lost on reload and expires according to Dropbox's returned lifetime. Disconnect revokes the token. It is not stored in LibrePaper's database.

## Sync a project

Open a project and choose **Dropbox** in the sidebar. Connect, then select a Dropbox folder; nested folders are supported. The selected folder and common Dropbox file hashes are remembered in that browser's local storage for the project. The access token remains in memory only, so reloading the page requires reconnecting. Selecting a folder or reconnecting automatically checks for changes. If the token expires while you work, **Reconnect Dropbox** appears in context.

The Dropbox panel shows pending rows after its automatic check. Choose **Check for changes** to refresh them. For a new Dropbox-only file choose **Download**, for a new local-only file choose **Upload**, and choose **Skip** to leave either one alone. For conflicting files, choose **Keep LibrePaper** or **Keep Dropbox**. Deletion requires explicit confirmation. You can bulk skip or reset choices, and use bulk actions for eligible ordinary upload or download rows. The panel's default is **Sync**; after selecting actions, choose **Sync N files** to apply them.

LibrePaper saves a project version before importing Dropbox changes. It does not automatically merge simultaneous edits: resolve each conflict by choosing a side or skipping it. After applying, the panel reports imported, exported, skipped and deleted file counts and shows the last sync time. Use **Settings** to change folders or disconnect and revoke access. A failed transfer can happen after some files have already transferred; check for changes again to refresh and see the resulting state. If an import is refused, its pre-import version label may remain even though no import was applied.

## Limits and care

Dropbox is an external copy, not a live mirror. Changes made after a check are not included; check for changes again before syncing if the files may have changed. Dropbox content is imported into the project, where normal project collaborators and deployment operators may be able to read it. A version is created before imports, but it does not protect Dropbox from changes made by other apps. Review deletions and file choices carefully.
