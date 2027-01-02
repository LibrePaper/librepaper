# Changelog

User-facing changes in each LibrePaper release, newest first. Internal work
(tests, CI, refactors, packaging plumbing) is left out. Version numbers with
no entry (v0.0.4, v0.0.48, v0.0.55, v0.0.80) were never tagged; their changes
are in the next release.

## Unreleased (development branch)

### Added

- For people who package LibrePaper: each release now has `librepaper-X.Y.Z-full-source.tar.gz`, the source with the pinned files the web build needs, so a package no longer has to download them one by one.

### Fixed

- Phones and narrow windows: switching between Editor and Preview keeps your place in both directions. A look at the preview no longer moves the cursor in the code.
- Phones: tapping a line in the code moves it to the top of the editor, where the keyboard does not cover it.
- LaTeX PDFs made in the browser: accents written as TeX escapes in a `.bib` file, such as `Str{\"o}mberg`, are no longer garbled when the document uses Biber.
- LaTeX: a document that holds only a bibliography now compiles to PDF in the browser.
- Desktop app installed with Nix on Linux: opening a `librepaper://` link while the app is closed no longer starts a copy that cannot load pages. The next start of the app repairs existing installs.
- Desktop app built by Nix on macOS: it no longer offers updates that it cannot install. Nix updates it.

## v0.0.107 (2026-12-29)

### Before upgrading from v0.0.106

- Self-hosters: if `[assets]` points to your own mirror, publish this release's files there first. PDF and Word downloads need them.

### Added

- Templates for a poster and for a response to reviewers. The Quarto article template now shows code, a figure, a table, an equation and citations.
- The editor marks mistakes as you type, before you compile. It finds unclosed environments, braces and formulas in LaTeX, unclosed code blocks and divs and invalid YAML in Markdown and Quarto, unclosed blocks in Org, and unclosed or mismatched tags in HTML.
- In `.bib` files, the editor marks unclosed entries, missing commas, missing citation keys and keys used twice.
- The Diagnostics panel lists the mistakes that the editor finds in the open file.

### Changed

- PDF and Word files made in the browser use [Weavon](https://weavon.org), a converter compatible with Pandoc, instead of Pandoc itself. The first PDF of a Markdown, Quarto, HTML or Org document needs a smaller download, and every conversion is faster. Word files look a little different.
- Word files made in the browser can be up to 32 MB. Images over 16 MB are left out of them.
- Mermaid diagrams are drawn with Mermaid 13, which is faster. Labels on arrows sit in a small box, and Gantt charts use different shades. A mistake in a formula no longer stops the whole diagram from being drawn.
- The preview says when it is still loading Typst or the converter.
- Updated third-party libraries. On Linux, this fixes a security problem that let another program on the same computer cut LibrePaper off from the desktop's message bus (RUSTSEC-2026-0724).
- For people who package LibrePaper: `assets.lock` now pins every file the web build downloads, and `web/loro-codemirror.lock` is gone.

### Fixed

- Markdown and Quarto: the preview no longer gets stuck while the first PDF loads. You can open another file or go back to HTML at any time.
- Warnings from the editor, such as a reference to a missing label, no longer disappear when the preview recompiles. Compile errors no longer disappear while you type.
- Importing a ZIP archive that contains an unsupported file, such as a script, no longer fails. The rest is imported, and a list shows what was left out.
- macOS desktop app: the preview should keep its scrollbar after you open a file that has no preview.

## v0.0.106 (2026-12-23)

### Before upgrading from v0.0.105

- Ask everyone with Suggest access to open their projects online and let unsent suggestions sync. After the upgrade, suggestions still waiting in a browser are not sent. The browser can only offer the older project text as a download.
- Finish any interrupted `librepaper push` before the server is upgraded. An older command-line tool or desktop app can otherwise stay stuck on it. In the Git panel, finish any open merge and push what is waiting.
- Upgrade the server before people update the desktop app. The new desktop app cannot sync with Git through an older server, and the new server's Sync panel cannot sync with Git through an older desktop app. Reload pages that are still open.
- After the command-line tool or desktop app is updated, a push can say that some files must be compared once. Pull, then push. In a plain folder, a file that differs from the project may be listed as a conflict even if only one side changed. Choose a side with `--mine PATH` or `--theirs PATH`.
- Self-hosters: if `[assets]` points to your own mirror, publish this release's files there first. Visual mode and previews need them.
- Self-hosters: back up before you upgrade, because the server updates the database when it starts. v0.0.105 does not start on the updated database. Going back means restoring a backup from before the upgrade, which loses every edit made since. Take a fresh backup after the upgrade too.

### Added

- Visual mode edits HTML documents.
- Visual mode is available while you track changes or have Suggest access.
- Visual mode shows other people's cursors and selections.
- Visual mode can replace the text it finds, one match at a time, and supports Emacs keys. Vim keys gain `h`, `l` and `x`.
- Visual mode shortcuts: Ctrl+Alt+1 to 6 for headings, Ctrl+Shift+7 and 8 for lists (Cmd on a Mac), and Tab and Shift+Tab to indent list items.
- Visual mode underlines errors and warnings in the text.
- Toolbar buttons for underline, inline code and inline equations in Visual mode.
- Document settings and Quarto code cells can be edited from Visual mode.
- Copying in Visual mode keeps equations and citations when you paste them back into Visual mode.
- Harper can check spelling and grammar in Visual mode.
- Pasting into an empty paragraph in Visual mode keeps headings, lists, quotes, links, code, basic text styles and tables from web pages, word processors and spreadsheets. Pasting inside other text keeps the links and basic styles of a single paragraph. Images and colors are not pasted, and Org documents get plain text. Ctrl+Shift+V (Cmd+Shift+V on a Mac) always pastes plain text.
- Sync a project with a Dropbox folder. Self-hosters turn it on with the key of their own Dropbox app, `app_key` under `[dropbox]` in `librepaper.toml`.
- Desktop app: sync a project with an ordinary folder on your computer, without Git.
- `librepaper pull --rebind` links a plain folder again after it was replaced or restored from a backup.
- A `.librepaperignore` file keeps chosen files out of syncing, in the app and on the command line. It uses the same patterns as `.gitignore` and can be edited in the Sync panel's Ignore tab. For Git, edit the file in the repository.

### Changed

- Visual mode draws the page with the same engines as the HTML preview, so numbering, citations and figures match.
- Visual mode keeps the last good page on screen when the document has an error. You cannot edit that page until the error is fixed in Source.
- Quarto documents that Visual mode cannot edit safely open in Source with a warning.
- Quarto: draft previews use Quarto's own engine in the browser. Running code still uses Quarto on your computer.
- The LaTeX HTML preview updates while you type by default, and plain text shows at once. Documents that take more than a second to convert wait for a pause. You can turn this off in Settings.
- Typst and LaTeX previews show `[ ]` and `[x]` list items as checkboxes.
- The top bar has an Editor, Split and Preview picker, and the editor has a Source and Visual picker.
- The Visual mode toolbar stays on one row, with a More menu. The Clean view, Undo and Redo buttons are gone; undo and redo stay in the Edit menu and on the keyboard.
- Copying from Visual mode gives formatted text instead of the document's markup.
- The editor font size setting applies to Visual mode.
- The Git panel is now called Sync. Git, Dropbox and Local folder work the same way there: review the changed files, choose a side for each conflict, then Pull or Push. Deletions need your confirmation.
- Git and Local folder sync only in the desktop app. The browser shows them greyed out.
- Desktop app: Git sync is simpler. It compares files with one branch, saves one version per pull and makes one commit per push. Edits to different parts of a text file are still combined. Connect your repository again after the update, and choose the same branch. Your files and commits stay as they are.
- The Sync panel checks for changes when you open it, when you come back to it after editing, and every five minutes while it is open. Nothing moves until you click Pull or Push. It names files it cannot sync and says why.
- When a pull from Git or a local folder replaces text you edited in LibrePaper, your text is saved in History first.
- Uploading a file whose name is taken offers Replace or Skip instead of keeping both. Replace keeps the comments on the existing file. Apply to all uses your choice for the other files in the same upload.
- `librepaper pull` keeps a recovery copy of each file it replaces or deletes in a plain folder, under `.librepaper-sync-recovery`.
- `librepaper push` from a plain folder refuses to delete project files when none of the synced files are left in the folder. Syncing also refuses when the folder was replaced by another one.
- An interrupted `librepaper push` can be retried for 24 hours. After that, pull and review your changes before you push again.

### Removed

- The old Git panel's line-by-line conflict editor, its button for pushing to a review branch, and the count of waiting changes on its icon. `librepaper pull` and `librepaper push` still work with your own Git tools.

### Fixed

- The editor stays open when the connection drops for a few seconds.
- Projects with very large, repetitive files no longer become impossible to open. Projects that were already stuck open again.
- Offline edits are no longer lost when the browser's saved copy cannot be read in full.
- Undo history is kept when you open the version history or a figure and come back.
- Linux desktop app: opening another document right after editing one no longer leaves it blank.
- The editor says so when your edits have not reached the server.
- Restoring a version keeps files and comments when file names were changed, swapped or reused.
- Versions that contain Windows line endings, or two files with the same name, can be restored.
- Undo brings a comment back with its text when two people are editing.
- Insert places content at the Visual mode selection.
- Edit menu commands act on the Visual mode selection.
- Exporting a PDF while the preview is updating no longer returns a different version of the document.
- Command line: a pull into a plain folder no longer overwrites a file you change while it runs. An interrupted pull is recovered on the next pull or push, and two syncs of the same folder cannot run at once.
- Command line: a push no longer overwrites newer project text with a file that an earlier pull had skipped.
- Quarto: saved results stay with the right cells in included files, and output hidden in the project settings stays hidden.
- Quarto: comments after a value in the document settings or cell options are ignored.
- Quarto and Typst: errors from Run code show only for the document you ran.
- Compile now always compiles in your browser instead of showing a collaborator's draft.
- Neovim: saving after the server refuses an edit reports the error instead of retrying forever, and undo waits for unsent typing.
- Neovim: pasted Windows line endings become ordinary ones, and your cursor disappears for others when you quit.
- Neovim: if your access is reduced to Suggest while you are disconnected, your unsent edits are no longer sent as direct edits.

## v0.0.105 (2026-12-18)

### Added

- The Neovim plugin supports live editing, comments, file management and a browser preview that follows your cursor.
- TeXyoN is available as an experimental LaTeX engine for PDF previews in the browser.
- Agents with Suggest access can publish and withdraw their own tracked changes.
- PDF accessibility report groups issues and gives clearer guidance with source examples.
- Outline sections expand to the current heading and can be folded by hand.
- Tab and Shift+Tab move between table cells in Visual mode.
- Quarto: a Preview shows setting keeps the page from your last Run code on screen while you edit, so custom formats and extensions look right.

### Changed

- Visual mode preserves inline formatting when you replace selected text.
- Account settings can revoke the current session or sign out everywhere, including command-line and agent tokens.
- Visual mode no longer offers a switch back to the previous editor.
- Editor, preview and split view now use matching layout icons.
- The browser checks available storage before uploading files.
- The privacy notice explains when librepaper.org keeps records or shares data with law enforcement.
- Live preview redraws only what changed, so long documents update faster.
- Backspace at the start of a Visual mode list item turns it into a paragraph.
- Quarto Run code to PDF uses the PDF format the document names, such as Typst or an extension's format, instead of always Quarto's standard PDF.

### Fixed

- Browser LaTeX builds resolve relative paths from the main file's folder.
- Storage settings show how much space the document and its history use before and after trimming.
- Agents with Suggest access now see that permission when they read a document.

## v0.0.104 (2026-12-18)

### Changed

- Visual mode uses the new editor engine by default. The previous engine can still be selected.

## v0.0.103 (2026-12-17)

### Added

- Visual mode edits LaTeX, Typst, Quarto, Markdown and Org directly, with tables, figures, math and citations.
- Unsaved source drafts are kept when a Visual mode dialog is closed, and can be recovered.
- Comments and tracked changes work in Visual mode and sync with the review panel.
- Checklists work in Visual mode, with task boxes in Org, Typst and LaTeX.
- Quarto results appear beside their cells while editing in Visual mode.
- Vim keys move between paragraphs and visual rows in Visual mode.

### Changed

- Faster editing in Visual mode on long documents.
- Desktop split view links scrolling between the visual editor and the preview.
- Visual mode and the preview share document styles and typography.
- Visual mode respects system spellcheck settings.
- Visual mode works better on touch screens and narrow windows.

### Fixed

- Visual mode no longer alters citation keys, references or math around an edit.
- Japanese and other input-method text stays put until composition is finished.
- Caret, paste and undo bugs in Visual mode are fixed, including spacing in tables and headers.
- Preview clicks after a source edit go to the right place, and preview jump highlighting works again.

## v0.0.102 (2026-12-15)

### Added

- Figures and table cells can be edited in Visual mode, and block source can be edited in place.

### Changed

- Typst templates and citations render with their document around them.
- Theorem, proof, heading and figure blocks stay rendered while you edit nearby.
- Vim j and k move across rendered blocks and blank lines in Visual mode.

### Fixed

- Typing after a space at the end of a hard-wrapped LaTeX line keeps words in order.
- Enter and Backspace at LaTeX paragraph edges work as expected in Visual mode.
- Clicks beside the column land on the nearest line.

## v0.0.101 (2026-12-15)

### Fixed

- Inline math in Visual mode is drawn with KaTeX instead of showing raw TeX.
- A hard-wrapped LaTeX paragraph keeps its drawn shape while you edit it.
- LaTeX blocks stay drawn during a recompile, so text below no longer jumps.

## v0.0.100 (2026-12-14)

### Added

- LaTeX files open in Visual mode, with figures and inline math drawn in place.

### Changed

- LaTeX Visual mode is faster, redrawing only blocks that changed.
- Org and Typst also hide bold, italic, code and link markers in the active paragraph.

### Fixed

- LaTeX section and equation numbers and references are correct in Visual mode.
- Undo in Vim mode treats a change and the typing after it as one step.
- The LaTeX title block shows the page header.

## v0.0.99 (2026-12-14)

### Added

- Saved Quarto Run outputs appear under their code cards in Visual mode.
- The View menu can open an HTML preview in its own window.

### Changed

- Clicking a rendered block in Visual mode puts the caret on that spot in its source.
- The preview stops following the caret for 2.5 seconds after you scroll it.

### Fixed

- Headings, nested styles, links and punctuation keep their look in Visual mode.

## v0.0.98 (2026-12-12)

### Added

- Git panel shows incoming and outgoing changes, file diffs and branch switching.
- Git panel can Pull and Push, with conflicts opened in the editor to resolve.
- Beamer slides compile in the LaTeX preview.
- Citations link to reference-list entries in every format, and hovering shows them in the preview.
- The desktop app can open the compiled PDF in your system viewer, reloading after each compile.
- The preview opens in its own window.
- The Git icon shows waiting incoming and outgoing counts, and a dot during a merge.

### Changed

- Git panel checks run in the background, and the first sync runs on its own when no file differs.
- The robot button sends its request immediately when nothing blocks it.
- The preview remembers the inversion chosen in its own window.

### Fixed

- Security: Git sync only uses the remote you approved, and the desktop app asks before a new Git remote is used.
- Git sync no longer loses or overwrites changes with ignored, excluded or deleted files, lost pushes or empty branches.
- Overlapping PDF saves in the desktop app no longer clash.
- The desktop app on Linux no longer crashes between pages.
- The preview citation popup follows the mouse from one entry to the next.

## v0.0.97 (2026-12-10)

### Added

- LuaLaTeX is available in the browser compiler wherever the server ships LuaTeX.
- Git panel with Sync, Activity and Repository tabs, inline previews, and conflict resolution.
- Settings option checks PDF accessibility and lists failures in diagnostics.
- Outline panel moves sections by dragging a heading or pressing Alt+Up or Alt+Down.
- Git panel is translated into French, Spanish, German, Portuguese, Japanese and Chinese.

### Changed

- Duplicate bibliography keys, macro size limits and crossref problems are now warnings, not errors.
- On Windows, remote approval asks with a simple Allow or Cancel dialog.
- Pandoc is now 3.14 and the grammar checker is harper 3.2.

### Fixed

- Git panel conflict saves, stale previews and error messages work correctly.
- Cursor positions inside emoji resolve correctly in collaborative editing.
- Agent programs installed with npm on Windows start again.
- Server shutdown no longer hangs when a background task holds a database connection.

## v0.0.96 (2026-12-07)

### Changed

- Right-click in the source editor shows the browser menu, with spelling suggestions.

### Fixed

- Quarto bundled with Positron or RStudio is found when it is not on the PATH, including per-user macOS installs.
- Visual mode: a caret on blank lines reveals the whole run, and multi-line styling stays readable.

## v0.0.95 (2026-12-06)

### Fixed

- Tightly cropped figures are no longer clipped in light mode.

## v0.0.94 (2026-12-06)

### Changed

- Zotero import uses Zotero's own BibTeX export, keeping editors and all other fields, notes and tags.
- Zotero import drops private notes and local file paths.

### Fixed

- Bibliographies in numbered citation styles and Markdown have a clean hanging indent and layout.

## v0.0.93 (2026-12-06)

### Added

- Diagnostics panel has Issues, Progress and Log tabs, showing build steps as they run.
- Desktop app shows live command output while a build runs, with a 20-minute limit.

### Changed

- Self-hosters: the publishers setting is replaced by owners, editors, suggesters and commenters lists.
- Guests can list shared projects, and Fork and Remove are hidden for them.
- Repeated issues are grouped and collapsed in the Issues tab.
- Log pane has plain Download and Copy buttons.

### Fixed

- A LaTeX build that times out keeps the PDF from its earlier pass.

## v0.0.92 (2026-12-06)

### Fixed

- Word export keeps row-spanning table cells, equation numbers, verbatim code and contact labels.
- Outline no longer lists headings from macro definitions, and shows titles without LaTeX markup.

## v0.0.91 (2026-12-06)

### Changed

- Insert figure dialog picks or uploads the image from one Image field.

### Fixed

- Placeholder entries can no longer be picked in the figure, bibliography and cross-reference dialogs.

## v0.0.90 (2026-12-05)

### Changed

- Save as template submits on Enter, and dialog errors are announced to screen readers.

### Fixed

- List numbers sit beside their text in LaTeX HTML export and preview, and underlined text shows.
- The Insert figure upload field looks right in Safari.

## v0.0.89 (2026-12-05)

### Added

- Markdown and Quarto PDF builds show Pandoc warnings, such as missing citations, on the document.

### Fixed

- LaTeX errors point to the right line and underline the spot TeX read, with a hint for common causes.
- Typst builds report every error and warning with its location, not just the first.
- Errors inside package files are no longer pinned to a line of the document.

## v0.0.88 (2026-12-05)

### Added

- Comments and Highlights share one status filter (Unresolved, Resolved, All), which also controls the marks in the text.

### Fixed

- Sending a comment under the Resolved filter switches to Unresolved so it stays visible.

## v0.0.87 (2026-11-30)

### Fixed

- Desktop app reports blocked local requests clearly, and a redirect no longer shows the offline page.

## v0.0.86 (2026-11-29)

### Added

- Signing in from the desktop app finishes in the system browser.

### Changed

- Desktop sign-in page shows waiting, hand-off and expired states.

### Fixed

- Security: Desktop sign-in can only be completed by the window that started it.
- Reopening the browser after a sign-in expired shows the sign-in choices again.

## v0.0.85 (2026-11-26)

### Added

- A command shows or hides the source of every fold in visual mode, also from the command palette.
- Settings Sync section shows where a stalled document open stopped, to help diagnose it.

### Changed

- Code cards in visual mode collapse when their code is hidden or folded.

### Fixed

- Offline edits are kept and replayed after reconnecting, even when the server has trimmed its history.
- A document that fails to join reports a problem instead of hanging, and the Reader reloads once when nothing is lost.
- Opening a saved local copy no longer reloads the page every time.

## v0.0.84 (2026-11-22)

### Added

- Agents can search your local Zotero library and add references from it.
- Command line: `librepaper mcp --link` serves a project through your share link and sign-in.

### Changed

- In a split view the preview keeps its width and can no longer be squeezed out.

### Fixed

- Zotero references get the journal name and escape special characters in BibTeX.

## v0.0.83 (2026-11-21)

### Added

- Project search (Mod+Shift+F): find and replace across all files, with matches marked in the source.
- Double-clicking a point in the preview jumps to its source, with a flash where it lands.
- Show in preview and Show in source move between the source and the preview. Keep in step is on by default.
- Preview shortcuts (Mod+Alt+J, K and L) work while focus is in the preview.

### Changed

- Long jumps in the preview land on their passage instead of overshooting it.

### Fixed

- Some translated messages with counts showed an internal key name instead of text.
- A PDF point that cannot be placed no longer hides the preview.

## v0.0.82 (2026-11-18)

### Added

- Self-hosters: the `[access]` switches `agents` and `local_builds` turn off agents, and building or running code on the author's computer.
- New project: a Blank option picks a format and starts with a main file.
- Comments can be filtered to unresolved, resolved or all.

### Changed

- Where agents or local builds are off, the Agent tab, Run code, Run directory, local export and Quarto PDF are hidden.
- Comments have one bar for the count and bulk actions, and Delete all is removed.
- Resolved comments fold to a single line.

### Fixed

- Adding a reference by DOI works in the Linux desktop app.
- A page left open across a server restart picks up the host's new switches on reconnect.
- Desktop: turning backups off clears a stale backup error, while a rejected login is still shown.

## v0.0.81 (2026-11-18)

### Added

- Connect an app or agent to a project with a per-project connector, under a Connect tab in the Agent panel.
- Agents can compile a document and read its errors back, through your open tab.
- Markdown, Quarto and Typst projects find their bibliography and show its sources.
- Citation dialog adds references by DOI, into the .bib file you choose.
- Preview renders Mermaid diagrams.
- Preview comments say which source lines a selection came from.
- Quarto: Run without cache in the Run menu.

### Changed

- Crash notices have a Copy diagnostics button, and a failing panel no longer replaces the whole editor.
- Keep in step matches text with typographic quotes and dashes.
- Phone: Back returns to the pane you were looking at.
- Collaborators' cursors are drawn in the right place, including after emoji.

### Fixed

- Security: a revoked access token can no longer be revived by a racing sharing save.
- Desktop preview redraws after a window resize instead of going blank.
- Comments on text ending in "..." keep their punctuation.
- A comment opened from the source keeps the source visible on medium-width windows.

## v0.0.79 (2026-11-15)

### Changed

- Typing in long Quarto documents is faster, and the preview is cheaper to refresh.
- The tool band above the preview hides on scroll with the other phone bars.

### Fixed

- Figures inside multi-line Quarto include lines are found.
- Phone: the editor place (file, caret and scroll) returns after the browser reloads the tab.
- Switching files keeps each file's scroll position.
- Phone: focusing a field brings back all the hidden bars, and keyboard users can reach them.
- iOS: Safari no longer zooms in when a field is focused.

## v0.0.78 (2026-11-15)

### Added

- Quarto and Typst run figures show in the preview, visual and paper modes, and in exports.
- Quarto PDF runs can be published with their results.
- A missing figure shows a placeholder and a warning instead of blocking the preview or an export.
- Run results have no fixed size cap; your storage quota decides.
- Run menu: View last run's output opens the last run's page on demand.

### Changed

- In a browser, Quarto no longer offers a PDF preview; the desktop app does.

### Fixed

- Quarto front matter block scalars such as `abstract: |` no longer show a stray "|".
- Quarto captions no longer read "Table 1. Table 1.".
- The Files column on the projects page counts project files, not saved versions.

## v0.0.77 (2026-11-15)

### Added

- Visual mode shows each Quarto code chunk as a card.
- Quarto inline code results show in the browser draft and in published results.
- A failed "Publish results" upload shows as a warning in Diagnostics.

### Changed

- Typing is faster in long documents, with fewer redraws and saves per keystroke.
- The preview refreshes up to about seven times a second while typing, then catches up when typing stops.
- Completion opens only where it applies, not on every letter of prose.
- The first-visit share-link banner is removed.

### Fixed

- Quarto results are shared even when a chunk prints nothing, and pair with the right cell.
- A citation underline no longer lingers on a key after the key is edited.

## v0.0.76 (2026-11-14)

### Changed

- A collaborator's edit renders in the preview within a second; hidden tabs render when shown.
- An agent turn that ends silently is reported as failed, with a hint to check the agent's log.
- The agent chat labels document tool calls from Pi and opencode as "Using document tools".
- The Changes panel rows and header are more compact, and answers fit on phones.

### Fixed

- Pi agents get the document tools.
- PDF downloads include their figures.
- Each tab's preview shows its own figures, and they redraw when the theme changes.
- Tracked changes: typing inside or beside a change keeps its marks, and undo no longer reverts their cleanup.
- Comments whose text was deleted are re-attached by their quotation.
- A figure not yet sent holds its space instead of showing a broken image.

## v0.0.75 (2026-11-14)

### Added

- Paper view draws Markdown, Quarto, Org and Typst pages, with comments and cursors visible.
- Typst documents run from an explicit Run button, with results in the preview.
- Quarto Run results publish with the document and appear under their code cells.
- Pasting rich text inserts it as source in the file's format; Ctrl+Shift+V pastes plain text.

### Changed

- One house style for every format: sans headings, larger body text, restyled figures, tables, code and callouts.
- Self-hosters: direct figure downloads need a CORS rule on the storage bucket for the app origin. Without it the app falls back to the server.
- LaTeX projects keep their build files between compiles, so recompiles are quicker.
- Quarto runs from the Run button; the Run code switch is gone.
- Figures download in the background when a project opens and are cached in the browser.

### Fixed

- Security: unauthenticated requests can no longer pile up waiting for transfer slots.
- Renamed text files keep their comments on push.
- Typst titles and abstracts no longer repeat around each block.
- Dollar signs in plain Markdown text no longer start math by mistake.
- Vim motions no longer jump past rendered blocks.

## v0.0.74 (2026-11-12)

### Added

- Leave a project someone shared with you, from the project list.

### Changed

- Changes pane: each change has a checkbox, and Select all ticks them all.
- The eye icon in Files shows a locked preview; the chip above the page is gone.
- The share panel tells non-owners that only the owner can create links.
- The terms and privacy notice on shared links appears only on the Sign in page.
- Tooltips and hover cards share one look and open on hover and keyboard focus.
- The Files panel no longer has a Run directory row.

### Fixed

- Guests who joined through a share link can use the agent panel after reopening the document.
- Run directory page no longer shows two panes after a failed Quarto render.
- The Linux desktop app shows its icon in app menus.

## v0.0.73 (2026-11-11)

- Maintenance release.

## v0.0.72 (2026-11-11)

### Added

- Org mode: highlighting, editing, outline, citations and PDF export.
- Anonymous links: share with anyone or only signed-in people; self-hosters cap this with [access] switches.
- Suggest role: collaborators can propose tracked changes but not apply them.
- Run directory: Quarto code, scripts and data stay on your computer.
- Terms and privacy links on sign-in, set by the server's [legal] config.
- Download button for HTML and PDF previews.

### Changed

- .R, .py and .jl files are no longer accepted in projects.
- Live LaTeX preview no longer patches the page; opt-in continuous compile replaces it.
- Agents can withdraw their own pending tracked changes.
- Switch servers from the desktop app's account menu.
- Account storage on librepaper.org raised to 100 MiB.
- Git panel: one field for a repository URL or local path, and a clearer sign-in note.
- Visual mode: 90-character reading column, better figure captions and spacing.

### Fixed

- LaTeX sections fold correctly, and an outer \end closes unclosed environments.
- Pipe tables: Enter on an empty last row leaves the table.

## v0.0.71 (2026-11-09)

### Fixed

- A desktop window reopened from the tray rejoins the session.
- Joining a document now shows the people already in it.
- Collaborator badges no longer vanish 30 seconds after someone joins.

## v0.0.70 (2026-11-09)

### Changed

- Enter at the end of a LaTeX environment's first line keeps that line's indent.
- The command palette button is gone from the Reader header.
- Phone Preview and Source switch to underline tabs; the More sheet has three sections.

### Fixed

- PDF preview: clicks, find and panels now work on pages not yet built.
- Markdown: a closing ::: ends its fenced div; an unclosed opener stays plain text.

## v0.0.69 (2026-11-08)

### Added

- Find references (Shift+F12), rename labels (F2) and go to definition (F12) for LaTeX, Typst, Markdown and Quarto.
- Syntax highlighting, folding and better parsing for LaTeX, Markdown, Pandoc and Quarto; Typst folding.
- Warnings for unknown labels and missing included files, with quick fixes.
- Comment on the whole document from the Comments header or the command palette.
- Click a collaborator's avatar to jump to their cursor and selection.
- Right-click menu in the source editor; clicking the preview moves the source caret.
- Editing shortcuts: link (Mod+K), headings (Mod+Alt+1 to 6), numbered and bulleted lists (Mod+Shift+7 and 8), comment (Mod+Alt+M).
- Alt+F, Alt+E, Alt+V and Alt+H open the File, Edit, View and Help menus; the Help menu is new.
- Clicking a tracked change selects it in the Changes panel; a Tracking changes indicator shows when tracking is on.
- Enter sends in every comment and chat box; Shift+Enter adds a line.
- A share-link banner says once per project what the link allows.

### Changed

- Previews paint while you type, and PDF pages draw as they come into view.
- Typing costs fewer server writes, and the server caches permission checks for a few seconds.
- Moving projects to the trash can be undone; only emptying the trash asks first.
- Deleting an AI conversation or a custom agent now asks for confirmation first.
- Version actions are renamed Name this version and Restore this version.
- Menus and tooltips use the same command names, and selected items look the same everywhere.
- Dialogs return focus to what opened them.

### Fixed

- Offline copies include every panel, so they work offline.
- Changing an HTML heading's level keeps its id and class.
- Sign-out clears the share-link banner.
- A person's colour is the same in the Authors tab and the live cursor.

## v0.0.68 (2026-11-07)

### Added

- Desktop app: opening a link to an unlisted server asks first, then switches to that server.

### Fixed

- Desktop app on Windows: LaTeX tools no longer fail with "Home directory is not defined".
- The Tools page shows the real error message.

## v0.0.67 (2026-11-06)

### Added

- Agent setup: one paste installs the agent skill and connects the agent to a project.
- Agent panel has three tabs: Built-in agent, External agent and Tasks; tasks can run from the desktop app.
- Agent tokens can be copied again from the Sharing panel, not only shown once.
- Agent tasks: search box and foldable groups.
- History: a permanent Latest row for the live document, and a Previous / Latest / Two versions switch.
- Phone layout: navigation in the header, and a More menu for the rest.
- Desktop side panel can be dragged wider.

### Changed

- The built-in agent chat is removed from the web app. Agents connect with an agent token instead.
- Sharing panel holds links only.
- Authors list shows agents under their own name and model.
- Agent token form shows all fields at once.

### Fixed

- The phone editor has room below the last line, so the keyboard does not hide it.
- An empty document shows "This document is empty." instead of waiting on "Preparing the preview".
- Authors list no longer empties after visiting another panel.

## v0.0.66 (2026-11-04)

### Added

- Linux packages: APT and DNF repositories now carry LibrePaper.
- Desktop app and page warn when their versions do not match, and say what to update.
- Phone: a first tap places the cursor in a word, and a second tap opens its fix card.
- Code: LaTeX .def files open as text.

### Changed

- Linux desktop app points to the package manager for updates, checked at most every six hours.

### Fixed

- Security: the desktop app ignores command and destination fields in request bodies.

## v0.0.65 (2026-11-03)

### Added

- History: compare any two saved versions, or a version with the current project.
- History: Authors view shows who wrote each part, including agents.
- Source editor: comment on a selected range, with comments and highlights marked in the text.
- Agent panel: several conversations, with buttons to start new ones or delete them.
- Agent chat accepts answers up to 2 MiB and documents up to 16 MiB.

### Changed

- History panel redesigned: a Date, Session and Version outline with Older and Newer pickers.
- Help link added beside Settings in the projects panel.
- Account menu shows the sign-in provider.
- Landing page reloads the project list when it comes back into view.
- Tooltips appear sooner.

### Fixed

- Security: Authors view no longer credits earlier text to a peer that did not write it.
- Comments show in the source again once the server accepts them.
- Version comparisons no longer mark every file as added when history is unreadable.
- Agent chat clears the message box once a message is recorded, even if delivery reports an error.
- Retry works for versions whose earlier version could not be found.

## v0.0.64 (2026-11-01)

### Added

- Interface languages: Spanish, Brazilian Portuguese, German, Japanese and Simplified Chinese.
- Settings can open a report for a translation problem.

### Changed

- Translations reviewed; repeated strings now share one wording.

### Fixed

- Desktop app reloads once after a web process crash, then shows a crash page.

## v0.0.63 (2026-10-31)

### Added

- Try demo: a sandbox with a sample project, linked from the site's Try Now button.

### Changed

- Project templates rebuilt on established LaTeX and Typst packages.
- Closing the last desktop window keeps the app in the tray by default.

### Fixed

- Templates: full-width Tufte blocks no longer overlap margin figures.
- Try demo: smaller fixes and a clearer welcome note.

## v0.0.62 (2026-10-30)

### Changed

- Backup export is much faster on large stores, downloading eight objects at a time.

## v0.0.61 (2026-10-30)

### Added

- Markdown tasks show as clickable boxes, with chips for people, dates and tags.
- New starter project includes a to-do list shown in visual mode.

## v0.0.60 (2026-10-30)

### Changed

- Keyboard shortcuts settings moved to the bottom of the Editor page.

## v0.0.59 (2026-10-30)

### Added

- Phones can install LibrePaper to the home screen.

### Fixed

- Visual mode draws the full page before the caret moves.
- Visual mode: section titles keep their formatting, and labels stay hidden until their line is revealed.

## v0.0.58 (2026-10-30)

### Changed

- Closing the last desktop window quits the app; keeping it in the tray is an option.
- Settings split into General and Editor pages.
- Visual mode starts off each time; an Editor setting can make files open in it.
- Visual mode: each table shows as one box with its caption.
- Visual mode: text uses a serif face; code stays in the editor font.
- Visual mode: hidden code and catalog chips look alike and merge when adjacent.

### Fixed

- Spellcheck skips code chunks, LaTeX table specs, lengths and author names.
- Word count skips LaTeX bibliographies and counts numbers and abbreviations as one word.
- Revealing a tracked change keeps the current layout instead of switching to Editor.

## v0.0.57 (2026-10-30)

### Added

- Visual mode: formatted view for LaTeX, Typst, Markdown and Quarto, toggled from the top bar or View menu.
- Visual mode: formatting toolbar for bold, italic, headings, lists, links, citations and tables.
- Visual mode: the caret's block shows as source; arrow and Vim moves step into rendered blocks.
- The GitHub sync Action is published as its own repository.
- Visual mode: headings, figures, equations and citations show the numbers the compiled document will use.
- Visual mode hides code fences in Markdown and Typst code blocks.

### Changed

- The source pane is now called Editor.
- Quiet sync pulls send a single small request.

### Fixed

- Visual mode clicks land on the line under the pointer.
- Git panel help links open the manual instead of a missing page.

## v0.0.56 (2026-10-29)

### Changed

- The sidebar's Back button is gone; Alt+Left still goes back.
- Better screen reader support: dialogs return focus, and read-only state and diagnostics are announced.

### Fixed

- Large or deeply nested LaTeX documents no longer fail in the HTML preview.
- LaTeX preview keeps the page on recoverable errors and lists each error on its own line.
- Failed previews show LaTeX's own errors and warnings.

## v0.0.54 (2026-10-28)

### Added

- Insert > Citation lets you choose BibTeX or Zotero, with Zotero search by title, author and year.

### Changed

- Agent panel names the chosen agent before it starts and labels queued requests.
- Changes panel groups Accept all and Reject all under Select all, behind one scope menu.
- Agent chat composer gets a context selector and a single status row.
- Citation completion suggests project bibliography keys; Zotero is reached from Insert.
- Math palette, uploaded folders and share budget show without a disclosure.

### Fixed

- Security: a write no longer lands after a user's access has been withdrawn.
- LaTeX colours in the preview follow the paper theme, not the system setting.
- A failed Zotero import can be retried from Insert.
- Resolve all follows who may delete a comment; Resolve shows only where it is allowed.
- Frontmatter added at the top of a file no longer leaves the caret below it.

## v0.0.53 (2026-10-28)

### Added

- Connect a web project to a Git repository on this computer from its Git panel.
- `librepaper pull` and `librepaper push` sync a project with a Git repository or a plain folder.
- A GitHub Action keeps a repository in sync and opens a pull request when a merge needs review.
- Grammar and spelling can use Harper, with fixes shown on hover.
- Alt+Left (Ctrl+Minus on a Mac) returns to where you were before a jump.
- Edit > Word count lists the count for each file.
- Dark option for the preview paper; code blocks stay light.

### Changed

- Settings > Rendering chooses browser or this computer for each format; Quarto profiles and live preview are gone.
- Git pull and push say which way they go; the first pull merges unrelated histories by itself.
- A push waits while a Git merge is unresolved.
- Double-click in the preview jumps to the source; a single click no longer does.
- Access tokens can last a year.
- Clone a repository is removed from the desktop landing page.

### Fixed

- A partial Git commit keeps a renamed file as a rename.
- Sign-in with GitHub asks which account to use.
- Spell check and word count skip LaTeX file names and list markers.

## v0.0.52 (2026-10-25)

- Maintenance release.

## v0.0.51 (2026-10-24)

### Added

- Spellcheck for prose in LaTeX, Typst, Markdown, Quarto and HTML, on by default; turn it off in Settings > Editor.
- Desktop app: tray icon with close to tray, and system notifications.
- Automatic Git sync while the page is open.
- File > Download > Source saves the open file exactly as written.
- Citations: Zotero keys work in LaTeX and Typst, and missing keys are underlined.
- Download every comment thread as Markdown.

### Changed

- Projects no longer have a main file; pick the file to open from the project's files.
- PDF, HTML and DOCX exports run in the browser for every format; the desktop app's local Pandoc option is gone.
- Share links keep the key in the path; old links still work.
- Link visitors see the file list and can open any file read only; phones open on the preview.
- Preview shows a waiting message for every format and draws the first PDF sooner.

### Fixed

- Security: restore and trim check sign-in again after reading the request body; link keys stay out of the offline cache.
- Git sync runs one sync at a time, keeps edits after a push conflict, and no longer spins when paused.
- Citations: natbib works, and cited Quarto documents export to PDF.
- Math survives in documents with citations; commented bibliography lines are ignored.
- Comment export includes threads beyond the loaded page.
- The preview stays light on dark system settings.

## v0.0.50 (2026-10-23)

### Added

- Desktop Git sync: connect a local folder to a Git remote, then pull and push from the Git panel.
- Git panel lists remote and local changes, shows file diffs, and pushes to a new branch for a pull request.
- Side-by-side conflict resolver for Git merges, with sign-in help.
- Colour themes (Solarized, Catppuccin, Nord, Gruvbox, Flexoki) and editor font, size and line height in Settings.
- History panel groups versions by event and period, loading older ones on request.
- Several share links per role, and agent tokens can have Edit permission.
- Project tags with colours; Favorites is now a built-in tag.

### Changed

- `librepaper mcp` takes only an agent token; the `--document` option is removed.
- Browser GitHub sync is replaced by Git sync in the desktop app.
- Git push and Commit & push no longer pull first; pushes refuse when the remote has moved.
- Upgrades verify the release kit first; backups fail when files are left out of an export.
- Signed-out visitors go straight to sign-in, and signing out no longer returns to the website.

### Fixed

- Git sync no longer deletes a remote file that has grown past the size limit.
- Security: sign-out clears saved link keys and chat transcripts from browser storage.
- Security: hardening in the desktop app, sharing and Git sync.

## v0.0.49 (2026-10-21)

### Added

- Preview for CSV, TSV, JSON, YAML, TOML and other text files, with a default preview for each format.
- History: download a version as a zip, and compare any two versions.
- PDF preview gains search, a sidebar and presentation mode.
- Desktop app: website links open in a new tab, and downloads ask where to save.

### Changed

- Chat has a compact transcript with day dividers and a smaller composer.

### Fixed

- Security: updated certificate trust roots.
- Comments keep a consistent place when several people edit the same passage.
- PDF links follow page rotation, and Ctrl+wheel zoom behaves consistently.

## v0.0.47 (2026-10-19)

### Added

- Projects you edit stay available offline in this browser.
- Insert symbol and Insert math dialogs, with search, recent and favourite symbols, and math templates.
- Gathered equations and numbered display equations with labels.
- Sign in with ORCID.
- Ctrl+B and Ctrl+I toggle bold and italic in every source format.
- Operators can erase an account, with an audit record.

### Changed

- Sign-out clears offline projects and the preview cache.
- New accounts get one starter project instead of five.
- Comments whose text is gone show their quote and an Attach to selection option.
- Agent tasks check access when the agent starts.
- Dark mode uses charcoal surfaces and a muted green accent.

### Fixed

- Quarto projects keep sibling source files such as .typ, .tex and .html.
- Comments keep their place through restores, rejected changes, and cut and paste.
- Chat history loads far back in long conversations.
- Preview links open outside the preview.
- Self-hosters: the install check no longer clashes with a fixed app address behind an existing Caddy.

## v0.0.46 (2026-10-18)

### Added

- Dark mode: light, dark or system, applied before the page loads. The desktop window follows it.
- Insert symbol and math palettes, with search, categories, recent items and math templates for LaTeX, Typst, Markdown, Quarto and HTML.
- Edit your own comments and replies.
- Insert menu sub-menus for Math, Lists, Theorems, Blocks, Document and Layout.
- Desktop app on Linux: drop files onto the window to upload them.
- A diagnostics page in the browser and the desktop app.

### Changed

- Self-hosters: kit images are pinned by digest, and the upgrade helper refuses unpinned images.
- Opening a project loads faster, because the file list is sent only on request.

### Fixed

- Editing a comment no longer overwrites newer text from another editor.
- LaTeX insertions that add a package no longer fail when the main file has no document body.
- Math templates insert with the right spacing and packages.
- Dark mode no longer flips back when the system theme changes.
- Bundled LaTeX fonts resolve by name.
- Desktop sign-out lands on the sign-in page.

## v0.0.45 (2026-10-17)

### Added

- Autocomplete for LaTeX, Quarto, Typst, Markdown and HTML: commands, labels, file paths and citations.
- Agent Tasks browser lists every task by category, with search.
- Local Quarto renders show the real error, with the full log under Diagnostics.

### Changed

- Tracked changes stay correct under concurrent edits; rejecting one puts its text back in place.
- Deleting the main file picks another text file; a project may be empty.
- Agent panel: model picker removed, and "Clear conversation" is now "New conversation".
- The rendered preview no longer marks pending tracked changes; the code pane and Changes panel still do.
- The keyboard button and ? open editor settings instead of a shortcut overlay.

### Fixed

- Security: agent tool approvals apply only to LibrePaper's own tools.
- macOS: https pages can reach the desktop app's local service.
- The desktop app's local service uses a free port, so a second account on one machine can run its own.
- Agents installed after launch are found on the next start; the missing-agent message explains installing one.
- Vim: undo and Ctrl+R leave one cursor in normal mode.
- Accepting a \begin completion no longer leaves a second closing brace.

## v0.0.44 (2026-10-16)

### Added

- Sign in with Google, Microsoft Entra ID or any OpenID Connect provider; self-hosters set providers and session lifetime in the server config.
- Readers and commenters can see pending tracked changes, read only.
- Typst uses fonts uploaded into a project; the upload picker accepts every file type.
- Agent Tasks search, recent tasks and context-aware tasks.
- LaTeX missing-package messages say what to do and suggest a close package name.

### Changed

- Tracked changes live in the document: suggestions and proposals are gone, and agent edits appear as tracked changes.
- Blank creates an empty project; From Template opens the built-in empty document.
- Unread chat marks the Collaboration menu and its icon.

### Fixed

- Security: sign-in tokens never outlive the approval that issued them, and user identifiers are kept exact.
- XeLaTeX no longer hangs on projects with subfolders.
- Idle documents leave server memory again.
- Accepting or rejecting a change in the Changes panel updates the open file at once.
- The admin storage graph counts uploads and deletions as they happen.

## v0.0.43 (2026-10-16)

### Added

- Desktop app for macOS, Windows and Linux, with Homebrew, Scoop, Nix and Linux package installs; macOS and Windows builds update themselves.
- Ctrl or Cmd+N, a second launch or a librepaper:// link opens another window; Ctrl or Cmd plus, minus or 0 zooms.
- Settings is a full page: Ctrl or Cmd+, opens it, and Ctrl or Cmd+W closes the window.
- Settings has a Diagnostics section that copies a bug report and opens the log folder.
- A server that does not answer shows an offline page with Try again and Change server.

### Changed

- The desktop app replaces the companion: nothing to pair, start or stop. The command line drops start, stop and status.
- Agents are added in the desktop app's Settings; the librepaper agent command is gone.
- Run code is a switch for each open document, off on open, with no confirmation dialog.
- The desktop app opens to the project browser or sign-in.

### Fixed

- Security: the desktop app asks before a web page adds an agent or changes integrations, and share-link keys stay out of sign-in URLs.
- Windows: the installed app runs without the VC runtime, with no console flashes during discovery.
- Readers and commenters are no longer refused by a per-network cap on a shared address.
- Previews stay light when the system is dark.

## v0.0.42 (2026-10-14)

### Changed

- Source code uses the GitHub Light highlighting palette.

### Fixed

- Hosted Quarto previews no longer block other projects and sites.
- The storage headroom warning no longer compares with the local disk when files live in S3.

## v0.0.41 (2026-10-14)

### Added

- New project page: start Blank, From Template or Upload Files.
- The preview shows a spinner while it compiles.

### Changed

- Each browser pairs with the companion separately. Revoking a site revokes all browsers paired with it.
- LaTeX HTML errors show short messages, with links to the PDF view and Diagnostics.
- The server's default logs are quieter.
- Buttons share one secondary style.

### Fixed

- Quarto preview restarts when the output format changes.
- Windows: the companion no longer opens stray console windows.

## v0.0.40 (2026-10-14)

### Added

- Companion writes each project to a folder you choose before renders and previews. Changed files are kept as copies, never deleted.
- Site: a Documentation button beside Start writing.

### Changed

- Admin accounts list shows every account, sortable and searchable.
- Companion setup links the install guide, and previews prompt once to connect.
- Projects: Settings and New project share one button style.

### Fixed

- Live preview restarts when the folder changes, keeps file permissions, and runs syncs one at a time.
- Companion forgets folders it no longer has access to.

## v0.0.39 (2026-10-14)

### Fixed

- Sign-in no longer fails when a new account's starter document belongs to someone else. The starter is skipped.
- Edited, commented passages keep their highlight in the preview.

## v0.0.38 (2026-10-12)

### Changed

- Signed-in visitors who open sign-in go straight to the app.
- Admin console has a Sign out button.

### Fixed

- Companion: the folder picker works again on macOS and Windows.
- Companion finds the right tools at startup on macOS.
- Companion: shell output no longer hangs after a command exits.

## v0.0.37 (2026-10-12)

### Added

- Moderation can ban a name before its first sign-in, from the console or the CLI.
- Admin console has Resources, Accounts and Moderation tabs.

### Changed

- Admin console signs in with GitHub accounts instead of a shared password. Sessions end on restart and after 12 hours.

### Fixed

- Security: admin sign-in uses PKCE and caps the size of callbacks.
- A restore drill no longer leaves the backup service running against production.

## v0.0.36 (2026-10-12)

### Added

- Servers can erase accounts that have not signed in for a set time.
- Backup export can stream one archive to standard output.
- Admin console lists the accounts using the most storage.

### Changed

- Privacy page warns that anyone who can read a document can read its source files, and explains backup retention.
- Visitor cookie is set only where anyone may comment.
- Figures accept only images, PDFs and fonts, checked by their content.
- Contact page: GitHub for bugs and questions, admin email for abuse, privacy and security.

## v0.0.35 (2026-10-11)

### Changed

- Files: the eye icon also opens the file in the source, and the file tree follows the open file.
- Landing page hides the Owner and Files columns below 1024px.

### Fixed

- Phone landing page menu fits on screen.

## v0.0.34 (2026-10-11)

### Changed

- Phone landing page has one compact heading line.

### Fixed

- Phone bar no longer jumps near the bottom of a page.

## v0.0.33 (2026-10-11)

### Changed

- The top bar hides on scroll on every page.
- Phone bar has larger icon buttons, and the places move into its Menu.

## v0.0.32 (2026-10-10)

### Changed

- The eye icon moves the preview to that file, and Preview this file is back in the view menu.
- The preview no longer shows a file name over the page.

## v0.0.31 (2026-10-10)

### Added

- Pinch, or ctrl plus scroll wheel, sizes the source text.

## v0.0.30 (2026-10-10)

### Added

- Preview has a file picker, and the file menu offers Preview this file.

### Changed

- The previewed file is chosen from the preview or the file list.

## v0.0.29 (2026-10-10)

### Changed

- Phone bottom bar shows icons without words.

## v0.0.28 (2026-10-09)

### Added

- Pinch zooms a PDF or the text of an HTML document, not the page around it.

### Changed

- Every project opens on its files, its main file and the preview. Source side, keymap and pane widths are still remembered.
- Preview says when the main file cannot be rendered.
- Phone top bar shows Menu, Preview and Source with labels.
- The interface no longer zooms with a pinch.
- Narrower editor gutter and margins on phones.
- Website footer shows the copyright and a credit for the typewriter photograph.

### Fixed

- History no longer crashes on iPhones when comparisons load.

## v0.0.27 (2026-10-08)

### Fixed

- Companion: an undecided local network permission now shows Needs permission, with how to allow it, instead of "not running".

## v0.0.26 (2026-10-08)

### Changed

- Companion page replaces Diagnostics: connection, approvals, folders, start at login and setup check.

## v0.0.25 (2026-10-08)

### Added

- Simple self-hosting kit: a manage command for status, checks, upgrades, logs and backups, replacing the old backups script.
- New Simple deployment page covers sign-in, configuration, deploy, check and upgrade.
- Privacy page covers data retention and warns against storing sensitive data.

### Changed

- librepaper.toml lists every limit with its default.
- Companion has one connection, and Settings connects it automatically.
- Companion status is one line in the settings sidebar, not a row on every page.
- Backups page checks status every second while a backup runs.
- Settings gear sits on the projects rail, and ? opens the docs.
- Settings and dialogs no longer show placeholder text that looks like a value.

### Fixed

- Backup container reports health, so Docker Compose start-up waits work on older versions.
- Companion clears its machine view when it stops answering.

## v0.0.24 (2026-10-07)

### Changed

- Database migrations are squashed into one file. Existing databases must be pointed at the new file before upgrading.

## v0.0.23 (2026-10-07)

### Fixed

- Phones: tapped source lines scroll to the top, clear of the keyboard.
- Companion renders that failed while it was offline no longer show a stale error.
- Companion setup errors show on their own line.

## v0.0.22 (2026-10-07)

### Added

- Simple self-hosting kit: one librepaper.toml, then docker compose up. The database needs no password.
- Admin console on its own host, with server load graphs kept as history, behind a password.
- Phone top bar hides while scrolling down and returns when scrolling up.
- JSON files get syntax highlighting.
- Operator Caddy settings survive deploys.

### Changed

- Prometheus and Grafana are removed, replaced by the admin graphs. No metrics listener runs by default.
- Phone top bar holds the file switch and panels menu, and the bottom bar is removed.
- Figures that cannot be displayed, such as fonts, say so instead of failing.
- Preview problems show in Diagnostics.

### Fixed

- Security: the admin host answers nothing before its password, and ignores tokens and cookies sent there.
- Phone menus open in one box and close when the preview is tapped.

## v0.0.21 (2026-10-05)

### Added

- Local companion app with a control dashboard, tray icon, and Tools and Agents settings.
- Scheduled backups for self-hosted servers, with several backup repository types.
- Built-in templates for LaTeX, Typst, Markdown, HTML and Quarto, plus save as template.
- Hide shared documents from your own list, with undo.

### Changed

- Server settings now live in one TOML file, and some keys are renamed.
- Comments require sign-in by default.
- Quarto and Calepin ask per document before running code.
- Docker Compose self-hosting kit simplified; monitoring is an optional profile.
- Database restores are transactional.

### Fixed

- Security: the local companion and LaTeX server accept requests only from the app itself, and CLI approvals need a private token.
- Comments are no longer lost when a retry happens offline.
- Legacy upgrades refuse ambiguous credentials before touching the database.
- Vim undo steps stay separate in collaborative editing.
- Preview no longer breaks on long lines with multibyte characters.
- Backups skip unchanged projects, so they run faster.

## v0.0.20 (2026-10-03)

### Changed

- Encrypted backups are kept for up to 90 days.
- Narrow screens get compact project rows and Reader controls, with a labelled Panels menu.
- The Editor view icon is now a writing hand.

### Fixed

- The Reader toolbar no longer breaks on narrow windows.

## v0.0.19 (2026-10-02)

### Added

- One companion status block appears wherever a setting needs the companion, with Install and Connect buttons.
- Compact project sorting.

### Changed

- Per-document controls moved to the File and View menus.
- Local Typst is removed from the render options.
- Render settings are global, with one section per format.
- The mobile landing page layout and touch selection are improved.
- Document preview and source editor icons are now distinct.

## v0.0.18 (2026-10-02)

### Changed

- Settings stay visible when offline.
- Settings layout polished, with clearer status indicators and save feedback.
- Settings install links point to the install page.

## v0.0.17 (2026-10-01)

### Changed

- Settings reorganized into categories, with each setting on its own page.

## v0.0.16 (2026-10-01)

- Maintenance release.

## v0.0.15 (2026-10-01)

### Added

- LibrePaper is published on crates.io and as packages.

### Changed

- Companion CLI commands reorganized, with common commands at the top level.
- Release packages declare the MIT license.

## v0.0.14 (2026-10-01)

### Added

- Scheduled account-wide backups, run by the companion and set in Settings.
- Damaged backup archives are verified and recovered.
- Backup ZIPs update incrementally.
- Backups can be authorized from the browser, for the account and for the companion.
- Backups can be disabled without signing in to the companion.

### Changed

- Concurrent account backups are locked, so they cannot collide.
- Schedules recover after you sign in again.
- Backup failures stay visible during manual retries.
- Backup identity outages are no longer reported as sign-in failures.
- Backup folders keep non-UTF-8 names intact.

### Fixed

- The agent connection starts reliably.
- Companion pairing renews when you connect explicitly.
- The mobile Reader navbar fits the backup status and other controls.

## v0.0.13 (2026-10-01)

### Fixed

- Sidebar agents connect to documents without a 401 error or a 25-second timeout.
- Agents keep their configured environment after a restart that follows a cancel.

## v0.0.12 (2026-10-01)

### Changed

- The Projects Owner column shows only the owner's name.
- The sign-in page layout is polished, with a local Google mark.

### Fixed

- Assistant access checks are fixed.
- Remote carets show the names of people who join later.
- The preview status popover can be closed, and only one companion connection runs at a time.

## v0.0.11 (2026-10-01)

### Added

- Trim history removes old versions and unused figures, keeping comments and recent uploads.
- Trim is refused while suggestions are pending or another editor is connected.
- Operator moderation tools and durable abuse quotas.

### Changed

- Default accounts get 50 MB and 30 uploads per hour.
- Signed-in publishers are allowed by default in Docker.
- A missing companion is reported with the command to start it.
- The trim dialog explains what gets deleted.
- The New project dialog opens with an empty Project name field.

### Fixed

- Security: figures are served as data, never rendered as pages, with stricter headers and script policy on app pages.
- Restore rechecks versions and figures under the lock.
- Failed figure uploads no longer skew storage, since upload and edit retries are reconciled.
- Trim cleans up only after the history is trimmed.
- Replacing a figure refuses cleanly if a trim removed it, and retries.
- LaTeX documents render under the stricter page policy.

## v0.0.10 (2026-10-01)

### Added

- Companion agents can get scoped project access that survives a reload and can be renewed.

### Changed

- Documents now require sign-in to open; protected links show a sign-in button.
- Upload and source storage limits now apply per account.
- Share links expire after seven days by default.

### Fixed

- Security: sign-in headers are checked before the request is parsed.
- Projects refused for quota no longer leave an empty leftover.
- Navigation groups fit on narrow screens.

## v0.0.9 (2026-10-01)

### Added

- Private Prometheus metrics endpoint for self-hosters, with a Grafana dashboard.
- The deploy kit can serve documents from a separate domain set by DOCS_DOMAIN.

### Changed

- The landing page and manual now live at librepaper.org; the app moved to app.librepaper.org.
- Removed the unavailable Windows companion installer.

## v0.0.8 (2026-09-30)

- Maintenance release.

## v0.0.7 (2026-09-30)

- Maintenance release.

## v0.0.6 (2026-09-30)

- Maintenance release.

## v0.0.5 (2026-09-30)

### Added

- Track changes: edits and Zotero bibliography imports become proposals you accept or reject one by one.
- Agent chat can switch models, run slash commands, stop a running task and clear the conversation.
- Custom program paths and arguments for Quarto, Calepin and Zotero, approved on your computer.
- Companion pairing asks for approval once per site, in a native dialog on Windows, macOS and Linux.

### Changed

- Build presets were replaced by per-tool settings for Quarto, Calepin and Zotero.
- Restoring a version keeps what it replaced as a version.
- Landing page redesigned; the /try playground was removed.
- Settings are grouped into Local companion and Remote connection.
- Storage settings are now a compact, filterable list of documents.
- Uploads skip unsupported files and list the allowed extensions for rejected ones.

### Fixed

- Unsent track changes are kept when tracking is turned off before the server confirms it.
- Claude Code can load LibrePaper's document tools.
- Clicks in the approval dialog work on Wayland at display scales above 1.
- A missing document is reported as missing, not as an unreachable server.
- Agent chat labels your messages with your name instead of "user".

## v0.0.3 (2026-09-04)

### Fixed

- Example documents with no annotations open again instead of failing.

## v0.0.2 (2026-09-04)

### Changed

- Short document IDs are at least three characters long, and export accepts them like comments do.
- Example documents keep the same link when they are reseeded.

### Fixed

- A missing document shows a 404 page instead of an empty reader.

## v0.0.1 (2026-09-04)

### Added

- Host HTML and Markdown documents that readers can annotate.

