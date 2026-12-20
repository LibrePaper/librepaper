---
title: "Architecture"
---

LibrePaper is a collaborative editor for multi-file projects. The source files are authoritative. A visual editor must preserve source syntax, a terminal editor must work without a browser, and both must support concurrent edits during a network partition.

LibrePaper represents each project as a single Loro document. Loro implements conflict-free replicated data types (CRDTs), allowing clients to apply edits locally and converge once they have received the same set of operations.

## Editing core

The browser and the Neovim bridge run the same editing core. Editor-specific code handles input, selection and position mapping. The core operates on source text, so it can run independently of the DOM and any editor framework.

![Source, Visual, and Neovim send edits through a shared core to the Loro project](../images/architecture-editing.svg)

| Adapter | Native representation | Input to the editing core |
| --- | --- | --- |
| Source | CodeMirror transactions | Ordered batches of text changes |
| Visual | ProseMirror document and selection | Edits mapped to source ranges |
| Neovim | Buffer revisions and UTF-8 byte ranges | Edits translated to UTF-16 offsets |

The **project session** manages the live file tree, collaboration, presence and persistence. Within it, `DocumentSession` tracks per-file text revisions, applies transactions and manages undo history. Unmounting CodeMirror to enter Visual mode preserves that history.

**Validation precedes replication.** Visual and Neovim prepare edits against a specific source revision. Before writing, the core checks the file ID, text container, revision, base text and expected deletions. A stale plan fails before it can modify the document.

This distinction matters when ranges shift. Loro can merge two concurrent insertions, but it cannot infer which passage a command intended to replace if its offsets were already stale when submitted.

**Review state changes with the source.** A tracked edit updates the text and records inserted ranges and deleted fragments in the same transaction. Accepting removes the record. Rejecting removes the inserted text and restores the deleted fragments.

A passage comment stores two Loro cursors in the document. The cursors follow edits at the boundaries of the passage. The original quotation remains available if the range can no longer be resolved.

## Project data model

The `files` and `paths` maps share a stable file ID. Renaming `intro.md` to `opening.md` updates one path entry. The text container retains its identity, so comment anchors remain valid.

![A Loro document holds file text and metadata, while paths and asset digests point to files and object storage](../images/architecture-document.svg)

The `assets` map associates paths with content digests. The object store holds immutable blobs, allowing identical uploads to share storage. The remaining roots hold project settings (`meta`), tracked edits (`changes`) and comment positions (`anchors`).

PostgreSQL stores metadata, review records and a compressed document snapshot followed by an ordered update log. Periodic compaction limits the number of updates needed to reconstruct the current state. Trimming older history is a separate, irreversible operation.

## Synchronization and durability

Each project has a room that relays updates over WebSockets. Before reconnecting, the browser checks the document identity and current permissions. The server authorizes each operation. Readers and commenters receive the current source and assets without the CRDT history.

![Two editors exchange changes through the server room, with offline work joining and merging after reconnect](../images/architecture-sync.svg)

An editor sends `doc-open` with a version vector summarizing the operations it has applied. The server returns missing updates and, if necessary, a base snapshot. The client imports them and sends its outstanding operations relative to the server’s vector.

The server can relay edits before committing them to PostgreSQL. The protocol distinguishes three states.

- **Local persistence.** IndexedDB supports offline recovery in the same browser. Pending suggestions are stored separately from unrestricted edits.
- **Acknowledgement.** `doc-ack` retires transmitted sequence numbers. It cannot establish that all earlier edits are durable.
- **Commit.** `doc-durable` reports the committed version vector. The browser marks local work saved remotely once that vector covers the latest local edit.

## Execution and isolation

The browser captures the source tree, entry file and settings before collecting assets. WebAssembly renderers run in workers. The preview coordinator coalesces queued automatic previews and processes explicit **Compile Now** requests in order.

![Browser editors and WebAssembly renderers, local tools, and the authority-checking server run in separate places](../images/architecture-execution.svg)

**Document isolation.** The browser passes HTML or PDF output to a sandboxed frame on a separate origin. This isolates application credentials from authored scripts. The frame still permits outbound HTTPS requests.

**Local execution.** The desktop app delegates builds to Quarto, Calepin or latexmk on the author’s machine. A notebook preview can display saved results without executing code. An explicit run uses the local environment and its installed dependencies.

**Server trust.** The deployment handles authorization, synchronization and storage. It never compiles documents. The operator can read drafts, comments, identities and presence events. LibrePaper does not provide end-to-end encryption.
