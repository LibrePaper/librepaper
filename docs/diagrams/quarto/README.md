These Typst sources draw the diagrams in `docs/notebooks/quarto.md`. They are not published; the SVGs in `docs/images/` are.
Regenerate each one from the repository root, for example:
`typst compile --format svg docs/diagrams/quarto/where-things-live.typ docs/images/quarto-where-things-live.svg`
Do the same for `how-a-run-works.typ` and `dropbox-folder.typ`. They need the Inter font installed and the fletcher 0.5.8 package (fetched on first compile).
