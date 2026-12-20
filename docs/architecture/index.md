---
title: "Architecture"
---

## The editing workspace

Each project is a Loro document. The browser and Neovim each open their own session. Both use the same editing code to check changes against the current text.

![Source, Visual, and Neovim use the shared editing core to change a Loro project](../images/architecture-editing.svg)

## Storage and history

The server checks permissions and relays edits. Readers receive the current text and assets without the edit history.

- **The browser** stores pending suggestions separately from ordinary edits.
- **PostgreSQL** stores project metadata, the edit log and review records.
- **Object storage** keeps figures and other files by content digest.

Comments follow a file’s ID through renames. Tracked edits appear in the source immediately and stay open for review.

## Preview and builds

Each request captures the source, entry file and settings. While a build runs, only the latest automatic preview waits. **Compile Now** requests run in order.

![Captured inputs feed automatic and manual previews in an isolated frame, while Run and export use separate captured inputs](../images/architecture-preview.svg)

Browser workers render previews with WebAssembly. A sandboxed frame on a separate origin displays the result. Document scripts can still contact external sites.

The desktop app runs Quarto, Calepin and latexmk on the author’s machine. The server never compiles documents.
