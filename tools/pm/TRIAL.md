# Visual editor availability

The Reader uses compiler-backed Visual editing for Markdown, Typst, LaTeX, HTML and Org. Only Quarto uses the source-based V2 ProseMirror host. Turning tracking on keeps the same editor mounted.

The saved Editor preference sets the initial mode. Switching **Source / Visual** in the editor pane changes the current session. Visual edits are saved as native source.

From `web/`, run `node tests/e2e/visual-trial-browser.mjs` against a built server to exercise the mode switch, exact edits and undo. Run `LIBREPAPER_TRACKING_ONLY=1 node tests/e2e/visual-review-browser.mjs` for tracked acceptance and rejection.
