---
title: "Dropbox sync"
---

Dropbox sync lets you manually exchange files between one LibrePaper project and a folder in your Dropbox. It is a per-project operation: LibrePaper does not watch Dropbox or synchronize changes in the background.

## Configure the Dropbox app

The deployment needs a Dropbox app key at build time. Set `VITE_DROPBOX_APP_KEY` in the environment used to build the web app. Choose **Full Dropbox** for access to existing folders. This permission covers the whole account even though LibrePaper exchanges files only in the chosen folder. Enable the `files.metadata.read`, `files.content.read`, `files.content.write` and `account_info.read` scopes, and add the exact same-origin redirect URI `https://paper.example/dropbox-callback.html` (replace the host with the deployed origin). The callback page must be served at `/dropbox-callback.html`.

The browser opens a popup for OAuth authorization code flow with PKCE. The access token is temporary and held in browser memory only. It is lost on reload and expires according to Dropbox's returned lifetime. Disconnect revokes the token. It is not stored in LibrePaper's database.

## Sync a project

Open a project and open **Sync** in the sidebar. Choose **Dropbox** under **Sync with**. Connect, then select a Dropbox folder. Nested folders are supported. For later changes, click the folder name to open **Manage connection**. The menu shows your account email. Choose **Change folder…** to open the folder picker, or **Disconnect Dropbox** to open a confirmation. The selected folder and common Dropbox file hashes are remembered in that browser's local storage for the project. The access token remains in memory only, so reloading the page requires reconnecting. Opening the panel, selecting a folder or reconnecting automatically checks for changes. If the token expires while you work, **Reconnect Dropbox** appears in context.

Use **Sync** to compare and transfer files and **History** to review transfers. In **Ignore**, edit [the ignore rules](ignore.html) for this folder. **Save** writes `.librepaperignore` immediately at the top of the selected Dropbox folder. You can also edit it directly in Dropbox.

Choose **Check for changes** to refresh the lists. Select a filename or its ± icon to compare versions. The letters **A**, **M** and **D** mean added, modified and deleted. Each list starts with up to five files. **Show more** and **Show less** preserve your choices.

Under **File conflicts**, each file starts on **Skip**. Choose **LibrePaper** to send its version on the next push or **Dropbox** to use its version on the next pull. **All files** sets the entire conflict list, including hidden rows. You can then change individual choices. Skipped files stay untouched and appear again on the next check.

**Pull** brings Dropbox changes into LibrePaper. Use the arrow beside Pull to edit the version name. **Push** sends LibrePaper changes to Dropbox. Each button counts all files it will transfer, including conflict choices. Deletions require confirmation.

LibrePaper saves a project version before importing Dropbox changes. It does not merge simultaneous edits automatically. Resolve each conflict by choosing a side or skipping it. After a successful sync, the panel refreshes the remaining changes and updates the last sync time. A failed transfer may leave some files already transferred. The panel then says what failed, compares again to show what is left, and offers **Retry** when the same transfer can continue. If an import is refused, its pre-import version label may remain even though no import was applied.

## Limits and care

Dropbox is an external copy, not a live mirror. Changes made after a check are not included. Check for changes again before syncing if the files may have changed. Dropbox content is imported into the project, where normal project collaborators and deployment operators may be able to read it. A version is created before imports, but it does not protect Dropbox from changes made by other apps. Review deletions and file choices carefully.
