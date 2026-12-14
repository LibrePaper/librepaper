These Typst sources draw the diagrams in `docs/notebooks/quarto.md`. They are not published; the SVGs in `docs/images/` are.
Regenerate each one from the repository root:

- `directories.typ` to `docs/images/quarto-directories.svg`
- `directories-narrow.typ` to `docs/images/quarto-directories-narrow.svg`
- `dropbox-folder.typ` to `docs/images/quarto-dropbox-folder.svg`

For example: `typst compile --format svg docs/diagrams/quarto/directories.typ docs/images/quarto-directories.svg`

`common.typ` holds the shared colours, icon loader, tree drawing and card functions. They need the Inter font installed and the fletcher 0.5.8 package (fetched on first compile). The icons in `icons/` are from Lucide (ISC, lucide-static 1.91.0; licence as in `web/src/styles/lucide-LICENSE.txt`).
