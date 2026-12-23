---
title: "Privacy and data retention"
---

> **Warning:** Do not upload confidential information or highly sensitive personal data to librepaper.org.
> Documents are not end-to-end encrypted. The server reads every file so it can
> merge edits from people who write at the same time. The administrators must
> also be able to read files to moderate them. If you need private file
> handling, [host your own server](./host/simple.html).

> **Warning:** librepaper.org erases an account that has not signed in for 365 days. Every document the account owns is deleted with it, including documents shared with other people. No email is sent first. A blocked account is not erased this way. Sign in at least once a year to keep your account, and keep your own copy of work that matters with [local backups](backups.html).

## Who runs librepaper.org

librepaper.org is operated by Vincent Arel-Bundock, in Montréal, Canada. The operator is responsible for the data described on this page. Write to [admin@librepaper.org](mailto:admin@librepaper.org) about anything here.

This page covers librepaper.org only. Other servers that run LibrePaper have their own administrators and their own rules. The [terms of service](terms.html) set the rules for using librepaper.org.

## What your data is used for

librepaper.org uses your data to run the service: to sign you in, to store and typeset your documents, to share them with the people you choose, and to stop abuse. It is used for nothing else.

- There is no advertising, and there are no analytics or tracking scripts.
- Your data is not sold, and it is not shared with anyone for marketing.
- librepaper.org does not use your documents to train AI models. A document that is reported or suspected of breaking the [terms of service](terms.html) may be sent to a large language model for a first assessment, subject to the [exception below](#what-leaves-librepaperorg). A [writing assistant](#what-leaves-librepaperorg) you start yourself sends what it reads to the AI service you chose, under that service's own terms.

## What librepaper.org stores

librepaper.org, your files and the backups are hosted in Canada by OVHcloud. Connections to librepaper.org use HTTPS.

- **Accounts** keep the sign-in provider and account ID, a handle, a display name, an email address, and when the account was created and last used. From GitHub, the address is your primary verified one. Other people never see it, and it is used only to contact you about your account.
- **Documents** keep the title, format, owner, dates, every file and the edit history.
- **Shared results** keep the output of the last run that an editor published with **Publish results**: the HTML of each Quarto code cell, or the files of a Calepin `.calepin/` folder (Calepin also runs Typst code). There is one record per project, and it keeps the uploader's name. Your scripts and data in the Run directory are not sent.
- **Comments, highlights and replies** keep their author and the passage they refer to.
- **Project chat** keeps each message with its text, the author's name and the time it was sent.
- **Sharing** records who each document is shared with. A share link is stored as a hash and as an encrypted copy that lets the owner copy it again.
- **Agent tokens** are stored like share links, with their name, permission, comment limit and expiry.
- **Project lists** keep, for each account, when you last opened a project, whether you starred it or hid it from your list, and the tags you gave it.
- **Edit attribution** records which account or agent token wrote each part of a document, with the name shown and the time of the first edit.
- **Git** connection state is kept on your computer, not on librepaper.org. Files you push become project content and history.
- **Moderation records** are written when an administrator blocks or erases an account, bans a handle, hides a project, or undoes one of these. Each one keeps who acted, the action, the date, the reason, and either the account's sign-in provider and handle or the project's address. A banned handle is kept in a separate list until the ban is lifted or the handle signs in, when the ban becomes a block on the new account.
- **Operational numbers** count requests, response times, memory, disk and CPU once a minute. They carry no user, document or network identifiers. Only the administrators can see them.

librepaper.org keeps no general access log and no IP addresses in its database. The server uses your IP address, in memory only, to limit how many requests and connections one address can make.

- **Server logs** record failed requests, slow requests, sign-in failures, administrator sign-ins, moderation actions and maintenance such as the erasure of an inactive account. A slow request is a successful app request taking at least one second, excluding health checks and requests to the admin origin. Timing entries include a request ID, method, type of request, operation, status and elapsed time in milliseconds. They do not include the requested URL, IP address, keys, user data or request body. Other server log entries can include an account's handle, a project's address and an error message from GitHub or Google.
- **Proxy error logs** are written when the web server in front of librepaper.org fails to pass a request on, for example during an upgrade. An entry includes the IP address and the address of the page requested, which can be a share link.

## Who sees what

> **Warning** Anyone who can read a document can also read its source files in
> the browser. Keep confidential inputs out of the project.

Your handle is your GitHub login or your Google email. Other people see your display name, not your handle, and administrators can see both. If GitHub or Google gives no name, your display name is your handle, without the part after the `@`. While you have a document open, other people viewing it see that you are there and where your cursor is.

Published results are visible to anyone who can read the document.

Edit and suggest links always require sign-in. Read and comment links require it too, unless the owner chose "Anyone with the link" for that link and the host allows it. Someone who is not signed in can never edit or suggest. Project chat is visible to people with a comment or edit link, and to the owner. Read links never show it.

Administrators are able to read every account and document. They open a document only to act on an abuse report or a suspected breach of the [terms of service](terms.html), to meet a legal obligation, to fix a fault, or when its owner asks for help. The operator never opens suspected child sexual abuse material for review.

## What leaves librepaper.org

- **Law enforcement:** The operator verifies each request and directs foreign authorities to the appropriate Canadian legal channels. The operator shares your data with law enforcement only when Canadian law requires it or when the law permits it and disclosure is necessary to prevent imminent serious harm. In either case, the operator shares only what is necessary.
- **Hosting:** OVHcloud runs the machines and the storage that hold librepaper.org, your files and the backups, all in Canada.
- **Object storage:** Your browser downloads project images and other binary files directly from OVHcloud's object storage, through links that expire after five minutes. That storage sees your IP address and the time of each download.
- **Sign-in:** GitHub or Google sees your sign-in and tells librepaper.org who you are. Neither one sees your documents.
- **LaTeX mirror:** Your browser downloads the typesetting engines, LaTeX packages and optional editor fonts from the LibrePaper mirror. The mirror sees your IP address and the files you request, which can reveal the packages a document uses. It never sees the source.
- **TeXyoN bundles** If you opt in to **TeXyoN (experimental)** in Settings > Rendering, your browser fetches missing package files directly from the third-party service `bundles.texyon.org`. HTTP range requests retrieve package data only. The service sees your IP address and requested bundle ranges, which can reveal the packages being used. Your project files are not uploaded. Compilation runs in your browser.
- **Desktop app:** The [desktop app](desktop-app.html) runs on your computer. Inside the desktop app, the page asks the app for local features such as backups and Git. An ordinary browser cannot use them.
- **DOI lookup:** When you add a reference by DOI, your browser asks doi.org for its details. For an agent, `librepaper mcp` asks from your computer. doi.org and the registry it forwards to, such as Crossref or DataCite, see your IP address and the DOI. librepaper.org is not involved.
- **Zotero:** The desktop app reads your library from Zotero running on your computer. The library does not leave your computer; only the entries you import are added to the project.
- **Writing assistant:** An assistant you start runs on your computer through the desktop app. Its access covers one document and expires after five minutes. The browser renews it while the page is open. The AI service behind the assistant sees what the assistant reads.
- **Local backups:** The desktop app downloads your projects, including those shared with you, and writes ZIP files to a folder you choose. The desktop app shows the folder's path in its backup settings. The path is not sent to librepaper.org. The ZIP files stay on your computer when you turn backups off or delete a project. See [local backups](backups.html).
- **Moderation review:** When a document is reported, or the operator suspects that it breaks the [terms of service](terms.html), the operator may send its files to a third party for a first assessment. That third party is a moderation or copyright specialist, or the provider of a large language model. It sees the document, and it handles it under its own terms. The operator sends files to a third party for this assessment only. The operator never opens suspected child sexual abuse material for review and never sends it to an AI service or outside reviewer.
- **Git hosts:** When you connect a project to a Git repository, your computer sends the project's files to that repository's host, such as GitHub, and reads its changes, under the host's terms. The desktop app asks before a project may reach a given remote. LibrePaper never receives your Git sign-in, which stays with Git on your computer. See [Git](git.html).
- **Dropbox:** If you connect a project to Dropbox, your browser exchanges files directly with Dropbox. Files move only when you click **Pull** or **Push**, and only to or from the folder you choose. Files you pull become project content and history. The permission Dropbox asks for covers your whole account. LibrePaper uses it to show your folders while you choose one, and to list and exchange files in the chosen folder. Dropbox sees your IP address and handles your files under its own terms. The access token stays in the browser's memory and is never sent to librepaper.org. Disconnecting revokes it. See [Dropbox](dropbox.html).
- **Email:** A message you send to admin@librepaper.org is ordinary email. It is kept in the administrator's mailbox, not on librepaper.org, for as long as the administrator needs it. There is no fixed period.
- **Embedded resources:** A document can load images, fonts, scripts or data from other websites. Those sites see your IP address, your browser and when you opened the document, so an author can learn who read it. Authors can avoid this with PDFs or `embed-resources: true` in Quarto.

## Cookies and browser storage

librepaper.org sets two cookies. Each one is HttpOnly, Secure and SameSite=Lax, and carries the `__Host-` prefix.

- `librepaper_session` keeps you signed in for 30 days.
- `librepaper_state` ties a sign-in to the browser that started it. It lasts ten minutes.

The browser also keeps data of its own on your device.

- **Settings** remember your recent documents, layout and editor keys.
- **Caches** hold the typesetting engines, LaTeX packages, figures and your last preview.
- **Projects you open as an editor** are saved in the browser, so your edits survive a lost connection. Clear the site's data to remove them from a shared computer.
- **Dropbox sync** keeps the chosen folder, fingerprints of the synced files and the latest transfers for each project.
- **Share link keys** keep a link working in this browser. The browser sends the key with each request for its document.

## Data retention

- **Required preservation:** Normal retention periods may be extended when Canadian law requires preservation. When the obligation ends, the operator destroys copies and records kept solely for that purpose as required by law. Normal retention periods continue to apply to other records.
- **Accounts** that have not signed in for 365 days are erased, unless they are blocked. Every sign-in resets the clock. See [erasing an account](#erasing-an-account).
- **Documents** stay until their owner deletes them or the owner's account is erased.
- **Deleted projects** stay in the trash for seven days. Then the project is purged with its files, comments, replies, chat, history and share links. Emptying the trash purges it at once.
- **Edit history and named versions** stay as long as the document exists. An owner can trim history, which permanently removes older history and named versions. When the owner trims, it also removes project chat. An editor's trim leaves chat. See [storage and history](./architecture/index.html#project-data-model).
- **Project chat** stays until the owner clears it, the owner trims the project's history, or the owner deletes the project. Chat counts toward the owner's storage. Clearing chat deletes it at once.
- **Published results** stay until someone deletes them in the storage settings, or the project is purged. Each new publish replaces the record.
- **Share links** expire after seven days unless the owner picks another time or no expiry. The record of an expired or revoked link is removed when the project is purged.
- **Agent tokens** stop working when they expire or are revoked. Their records, expired and revoked ones included, are removed when the project is purged.
- **Moderation records** have no automatic expiry. They stay after the account or project they concern is gone, so that a block stays in force and the reason for an action can be shown later. A banned handle stays listed until the ban is lifted or becomes an account block.
- **Copyright notices:** records that identify an account named in a copyright notice are kept for six months, or one year when the Copyright Act requires it. The account is kept blocked, not erased, for that time. See the [terms of service](terms.html#moderation).
- **Sessions** end after 30 days. Signing out invalidates this session, including copies of its cookie. The server keeps a hash of the revoked credential until it expires and the next cleanup runs. Other sessions stay active. To end all your sessions on this server and invalidate your command-line and agent tokens, choose **Settings > Account > Sign out everywhere** and confirm. This does not erase local files on other devices. Erasing the account also ends every session.
- **Operational numbers** are kept for 400 days and are not backed up.

## Backups

A backup runs every hour. Each one holds the database and every stored file. Backups are encrypted and stored in Canada, away from the server. Every backup from the last 48 hours is kept, plus the last backup of each of the last 14 days and of each of the last 11 weeks. The oldest backup is therefore about ten weeks old. A second copy of the backups is kept with the same provider, also in Canada. When a backup is removed from the first copy, the second copy keeps it for up to 30 more days.

A deleted project is purged seven days after you delete it, so it can stay in backups for about fifteen weeks. An erased account stays about as long. Cleared or trimmed chat can stay in backups until those backups expire, about fourteen weeks after the change. If backups stop running for a while, the oldest ones are kept longer.

## Erasing an account

Choose **Settings > Account > Erase this account** and confirm with your handle.

1. The account's sessions end, and the account cannot be restored. You cannot undo this from the browser.
2. Owned documents are marked for deletion and purged after seven days.
3. Comments, replies, labels, chat messages and published results on other people's documents stay, shown as "Deleted user".
4. The account record is deleted once its documents are purged.

librepaper.org also erases an account that has not signed in for 365 days, in the same four steps. Blocked accounts are left out. Signing in again after an erasure has finished creates a new account with only the starter project.

A blocked account cannot erase itself. Email [admin@librepaper.org](mailto:admin@librepaper.org) to ask for it.

The account stays in [backups](#backups) until they expire. If an administrator blocked or erased the account, the [moderation record](#what-librepaperorg-stores) stays, with the account's sign-in provider and handle.

## Your data, your requests

- **See it:** Your documents, comments and chat are in the app. For anything else librepaper.org holds about you, email the address below.
- **Correct it:** Your handle, display name and email address are copied from GitHub or Google each time you sign in. Change them there, then sign in again.
- **Take it with you:** For a project you own or can edit, choose **Download project** to save its files. The desktop app can also keep [local backups](backups.html) of all your projects, including those shared with you.
- **Delete it:** Delete a project, or [erase your account](#erasing-an-account).

If you cannot do one of these yourself, or you think your data was handled badly, email [admin@librepaper.org](mailto:admin@librepaper.org). If that does not settle a concern, you can complain to the privacy authority where you live.

## Changes to this page

This page is kept in the LibrePaper repository, and [its history](https://github.com/LibrePaper/librepaper/commits/main/docs/privacy.md) shows every change and its date.

## Contact

Email [admin@librepaper.org](mailto:admin@librepaper.org) with questions about your data.
