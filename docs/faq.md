---
title: "FAQ"
---

## How do I move a project from Overleaf?

1. In Overleaf, open the project and choose File > Download > Download as source (.zip). This saves a ZIP of every file.
2. In LibrePaper, choose New project > Upload files and drop the ZIP on the page. Folders are kept. If the archive has one wrapper folder, LibrePaper removes it by default; untick the box to keep it.

The browser compiler has pdfLaTeX, XeLaTeX and LuaLaTeX. The engine is chosen in this order: the **LaTeX engine** setting (Settings > Rendering), a `% !TEX program = xelatex` line, then the packages the document loads. Automatic gives LuaLaTeX to documents that use LuaTeX-only packages or `\directlua`, and XeLaTeX to documents that use `fontspec` unless the engine is set to LuaLaTeX. BibTeX and Biber run on their own, so upload the `.bib` files with the rest of the project.

Unsupported file types are skipped and listed after the upload. Only the files come across. Overleaf comments, tracked changes and history do not.

## How do I try TeXyoN?

Choose **TeXyoN (experimental)** under **Settings > Rendering > LaTeX engine**, then select PDF preview. This browser preference applies to your LaTeX documents. Choose **Automatic** to return to the default compiler.

The live preview displays SVG pages. Use **Show in preview** to find a source line or double-click a page to jump back to the source. Live SVG pages do not support text selection or text search. Compile manually to view the complete PDF. Downloading a PDF also builds the complete document when needed.

TeXyoN is based on XeTeX. Its bibliography support uses a separate XeLaTeX pass, which can make the first preview slower. LibrePaper runs BibTeX, Biber or MakeIndex as needed and passes the resulting files to TeXyoN. Compile manually to refresh generated bibliography references and the index. TeXyoN is experimental, and documents that require pdfTeX or LuaTeX features may not compile.

TeXyoN’s engine (`texyon.wasm`) and initial data pack (`texyon-pack.tar.gz`) are pinned in `assets.lock` and fetched from `wasm/<sha256>/<file>` on the asset mirror. Its JavaScript worker ships with the web app.

Missing package files are downloaded directly from the third-party service `bundles.texyon.org` using HTTP range requests for package data. That service receives those requests and normal connection metadata. Your project files are not uploaded. Compilation takes place in your browser.

The integration uses npm `@texyon/wasm` version `0.4.0`. Its JavaScript wrapper is MIT licensed. The WebAssembly engine is AGPL-3.0-or-later. The corresponding upstream release source and licence files are available at [TeXyoN wasm-v0.4.0](https://github.com/texyon-org/texyon/tree/wasm-v0.4.0).

## How do I use my own fonts in LaTeX and Typst?

- Upload `.ttf` or `.otf` files into the project. A `fonts/` folder keeps them out of the way.
- Typst: name the family. Font files anywhere in the project are found.

  ```typst
  #set text(font: "Fira Sans")
  ```

- LaTeX: use `fontspec` and name the file. `fontspec` switches the project to XeLaTeX, unless the engine is set to LuaLaTeX. Fonts are found by file name only, not by family name. Drop `Path=` when the font file sits next to the file that loads it.

  ```latex
  \setmainfont{FiraSans-Regular.otf}[Path=fonts/, BoldFont=FiraSans-Bold.otf]
  ```

Uploaded fonts work the same way under LuaLaTeX, by file name with `fontspec`. pdfLaTeX cannot use `.ttf` or `.otf` files. `.woff` and `.woff2` files are for HTML, and Typst and LaTeX cannot read them. HTML previews use LibrePaper's own fonts, so use the PDF view to see yours. Everyone who can open the project, read links included, downloads the font files, so check that the font licence allows that.

## How much does it cost to run LibrePaper?

Very little. The key architectural decision in this software is that document compilation happens in the client's browser using WebAssembly. That dramatically reduces the server load, such that I (Vincent) can keep librepaper.org running free for everyone. Currently, I am not taking donations. My approximate costs, in US dollars, are:

| Item | Cost |
|---|---|
| Virtual server: app, database, web server | $10 to $15 a month |
| Object storage for user files | $0.008 per GB a month |
| Object storage for the asset mirror: renderers, fonts, LaTeX | $0.008 per GB a month |
| Object storage for hourly backups, plus a replica | $0.008 per GB a month; about 7 times the size of the live data, for three months of history and a replica |
| Network: downloads and storage requests | free |
| macOS app signing and notarization | $99 a year |
| Windows app signing | about $120 a year |
| Domains | about $25 a year |
| Mail | free |
| Code hosting, releases, container images, desktop builds | free |
| Sign-in | free |
| TLS certificates | free |
| Backup monitoring | free |
| Admin access | free |
| **Total** | **about $25 to $40 a month** |

Each account can currently store 100 MB of files. If LibrePaper gets very popular and costs get out of hand, I might accept donations, on a non-profit basis. No feature will ever be gated. The software will always be open source and self-hostable.
