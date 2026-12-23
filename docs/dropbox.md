---
title: "Dropbox sync"
---

Dropbox sync lets you exchange files between one LibrePaper project and a folder in your Dropbox. It is a per-project operation, and no file moves until you click **Pull** or **Push**.

## Set up the Dropbox app

This is for whoever runs the server. Without it, Dropbox is not offered.

1. In the [Dropbox App Console](https://www.dropbox.com/developers/apps), create an app with **Scoped access** and **Full Dropbox** access. Full Dropbox is what lets people pick a folder they already have. It covers the whole account, even though LibrePaper exchanges files only in the chosen folder.
2. On the **Permissions** tab, enable `files.metadata.read`, `files.content.read`, `files.content.write` and `account_info.read`, then submit.
3. On the **Settings** tab, add the redirect URI `https://paper.example/dropbox-callback.html`, with your app origin in place of the host.
4. On the same tab, set **Allow public clients (Implicit Grant & PKCE)** to **Allow**.
5. Copy the **App key** into `librepaper.toml`, restart the server (`./manage apply` with the Compose kit), and reload the page.

```toml
[dropbox]
app_key = "your-app-key"
```

The key is public: the server sends it to every browser. LibrePaper never uses the **App secret**, and the server refuses to start if one is set under `[dropbox]`. Like other settings, the key may come from `{ env = "NAME" }` or `{ file = "/path" }`.

A new Dropbox app is in development status, and only your own Dropbox account can connect. To let other people connect, click **Enable additional users** on the **Settings** tab. Once 50 accounts have connected, you have two weeks to get production status, or no new accounts can connect. You can apply earlier, but Dropbox reviews the request only once 50 accounts have connected.

The browser opens a popup for OAuth authorization code flow with PKCE. While it waits, **Cancel** ends the attempt, for instance after closing the popup. In the desktop app, Dropbox opens in the system browser and you paste the code it shows. The access token is temporary and held in browser memory only. It is lost on reload and expires according to Dropbox's returned lifetime. Disconnect revokes the token. It is not stored in LibrePaper's database.

## Sync a project

Open a project and open **Sync** in the sidebar. Choose **Dropbox** under **Sync with**. Connect, then select a Dropbox folder. Nested folders are supported. The top level of your Dropbox cannot be selected. For later changes, click the folder name to open **Manage connection**. The menu shows your account email. Choose **Change folder…** to open the folder picker, or **Disconnect Dropbox** to open a confirmation. Renaming or moving the folder in Dropbox keeps the connection and its history. If the folder is deleted, the panel offers **Change folder**. The selected folder and common Dropbox file hashes are remembered in that browser's local storage for the project. The access token remains in memory only, so reloading the page requires reconnecting. Opening the panel, selecting a folder or reconnecting automatically checks for changes. If the token expires while you work, **Reconnect Dropbox** appears in context.

Use **Sync** to compare and transfer files and **History** to review transfers. In **Ignore**, edit [the ignore rules](ignore.html) for this folder. **Save** writes `.librepaperignore` immediately at the top of the selected Dropbox folder. You can also edit it directly in Dropbox.

While the panel is open and the window visible, it checks again every five minutes. After you edit the project, it checks when you come back to the panel. Choose **Check for changes** to refresh the lists at any time. Select a filename or its ± icon to compare versions. The letters **A**, **M** and **D** mean added, modified and deleted. Each list starts with up to five files. **Show more** and **Show less** preserve your choices.

Under **File conflicts**, each file starts on **Skip**. Choose **LibrePaper** to send its version on the next push or **Dropbox** to use its version on the next pull. **All files** sets the entire conflict list, including hidden rows. You can then change individual choices. Skipped files stay untouched and appear again on the next check.

**Pull** brings Dropbox changes into LibrePaper. Use the arrow beside Pull to edit the version name. **Push** sends LibrePaper changes to Dropbox. Each button counts all files it will transfer, including conflict choices. Deletions require confirmation.

LibrePaper saves a project version before importing Dropbox changes. It does not merge simultaneous edits automatically. Resolve each conflict by choosing a side or skipping it. After a successful sync, the panel refreshes the remaining changes and updates the last sync time. A failed transfer may leave some files already transferred. The panel then says what failed, compares again to show what is left, and offers **Retry** when the same transfer can continue. If an import is refused, its pre-import version label may remain even though no import was applied.

## Limits and care

Dropbox is an external copy, not a live mirror. Changes made after a check are not included. Check for changes again before syncing if the files may have changed. Dropbox content is imported into the project, where normal project collaborators and deployment operators may be able to read it. A version is created before imports, but it does not protect Dropbox from changes made by other apps. Review deletions and file choices carefully.
