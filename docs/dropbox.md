---
title: "Dropbox sync"
---

Dropbox sync lets you manually exchange files between one LibrePaper project and a folder in your Dropbox. It is a per-project operation: LibrePaper does not watch Dropbox or synchronize changes in the background.

## Configure the Dropbox app

The deployment needs a Dropbox app key at build time. Set `VITE_DROPBOX_APP_KEY` in the environment used to build the web app. Choose **Full Dropbox** for access to existing folders. This permission covers the whole account even though LibrePaper exchanges files only in the chosen folder. Enable the `files.metadata.read`, `files.content.read`, `files.content.write` and `account_info.read` scopes, and add the exact same-origin redirect URI `https://paper.example/dropbox-callback.html` (replace the host with the deployed origin). The callback page must be served at `/dropbox-callback.html`.

The browser opens a popup for OAuth authorization code flow with PKCE. The access token is temporary and held in browser memory only; it is lost on reload and expires according to Dropbox's returned lifetime. Disconnect revokes the token. It is not stored in LibrePaper's database.

## Sync a project

Open a project and choose **Dropbox** in the sidebar. Connect, then select a Dropbox folder; nested folders are supported. The selected folder and common Dropbox file hashes are remembered in that browser's local storage for the project. The access token remains in memory only, so reloading the page requires reconnecting.

Choose **Sync** to build a preview. The preview compares the current project files with Dropbox and asks what to do for each difference: keep the local file, use the Dropbox file, or skip it. Bulk choices are available for files with differences. For Dropbox-only files, choose whether to import them; for local-only files, choose whether to upload them. Deletions are always explicit choices in the preview. Review the choices before applying them.

LibrePaper saves a project version before importing Dropbox changes. It does not automatically merge simultaneous edits: resolve each difference by choosing a side or skipping it. After applying, the panel reports imported, exported, skipped and deleted file counts and shows the last sync time. Use **Change folder** to select another Dropbox folder, or **Disconnect** to revoke access. A failed transfer can happen after some files have already transferred; run Sync again to refresh and see the resulting state. If an import is refused, its pre-import version label may remain even though no import was applied.

## Limits and care

Dropbox is an external copy, not a live mirror. Changes made after the preview are not included; run Sync again to refresh the preview before applying. Dropbox content is imported into the project, where normal project collaborators and deployment operators may be able to read it. A version is created before imports, but it does not protect Dropbox from changes made by other apps. Review deletions and file choices carefully.
