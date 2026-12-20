---
title: "Architecture"
---

## How can three editors change the same document?

Source and Visual share a browser session. Source uses CodeMirror to apply text changes in order. Visual uses ProseMirror to map formatted selections back to the source. Switching to Visual unmounts the CodeMirror view.

Neovim opens its own session through the command-line bridge. The bridge translates byte offsets in a Neovim buffer into the UTF-16 positions the editing core expects. The same core runs in both clients without depending on a browser.

![Source, Visual, and Neovim send edits through a shared core to the Loro project](../images/architecture-editing.svg)

Suppose you select `red` in Visual and click **Bold**. Visual prepares an edit that would turn `red` into `**red**` in the Markdown source.

The document session checks the file ID, text container, revision and expected text. If a collaborator’s edit has already changed `red` to `blue`, the check fails. This prevents an old selection from formatting the wrong word.

Once a change passes those checks, the session applies related text and review changes in one transaction. Three features depend on that shared view of the document.

- **Undo and redo.** The session keeps the undo history when you switch modes. You can apply bold in Visual, switch to Source and undo the insertion of the Markdown markers.
- **Tracked changes.** A suggestion changes the source immediately. The planner records inserted ranges and deleted fragments. Accepting clears the record. Rejecting removes the insertion and restores the deleted text.
- **Comments.** Two Loro cursors mark the ends of a passage. They move as text changes. The original quote stays available even if the entire passage disappears.

## What is a LibrePaper document?

Each project is a Loro document. Its `files` and `paths` maps use the same stable file IDs. Other maps hold asset references, settings, pending changes and comment anchors.

![File 7 keeps its text when its path changes from intro.md to opening.md. A figure digest points to bytes in object storage.](../images/architecture-document.svg)

Renaming `intro.md` to `opening.md` changes one entry in `paths`. The text and its ID stay in place, so comments survive the rename.

The `assets` map pairs each figure’s path with a digest of its contents. The object store keeps the bytes under that digest. Two figures with identical contents can share a single stored object.

PostgreSQL holds metadata, review records and an ordered log of updates. The server periodically folds updates into a base snapshot so opening a project requires replaying fewer changes.

## What happens when two people edit at once?

Alice edits the first paragraph offline. Bob edits the second online. Both changes have already taken effect locally. Loro’s conflict-free replicated data type (CRDT) lets the two copies merge once they exchange the missing operations.

![Two editors exchange changes through the server room, with offline work joining and merging after reconnect](../images/architecture-sync.svg)

On reconnect, Alice’s browser checks the project identity and her permissions. It sends a version vector, a summary of the operations it already has. The server sends Bob’s edit, then Alice’s browser sends hers. Both copies now contain both edits.

**When is an edit saved?** A local save lets Alice recover work in that browser. The server separately reports which operations it has committed to PostgreSQL. Alice’s browser marks her work saved remotely when that report covers her latest edit.

Editors and suggesters exchange document updates, with suggesters restricted to tracked edits. Readers and commenters receive the current text and assets without the underlying operations or edit history.

## Where does code run?

The browser captures the source, entry file and settings for each preview. WebAssembly renderers run in workers, so authors can typeset a document without installing a compiler or sending a build job to the server.

![Browser editors and WebAssembly renderers, local tools, and the authority-checking server run in separate places](../images/architecture-execution.svg)

**Isolated frame.** The browser sends HTML or PDF output to a sandboxed frame on a separate origin. Document scripts cannot read the app’s credentials. They can still make external HTTPS requests.

**Desktop.** Running code in a Quarto or Calepin notebook requires an explicit local build. The desktop app also provides access to latexmk and Zotero. Local agents run on the author’s machine.

**Server.** The server enforces permissions, relays live updates and stores the project. The operator can read drafts, comments, identities and presence information. LibrePaper does not provide end-to-end encryption.
