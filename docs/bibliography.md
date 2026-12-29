---
title: "Bibliography"
---

Every format reads its references from a BibTeX file, usually `references.bib`. LaTeX, Typst, Markdown, Quarto and Org can all cite from the same file, so one `.bib` serves a whole project.

## Add references

- Your own file: upload a `.bib` exported from a reference manager, or type entries in the editor.
- DOI: in **Insert > Citation**, choose DOI and paste a DOI or a `doi.org` link. The entry is fetched from doi.org and added to your `.bib`.
- Zotero: in the [desktop app](desktop-app.html), choose Zotero to search your library. Zotero must be running, with "Allow other applications on this computer to communicate with Zotero" turned on in its Advanced settings.

A DOI or a Zotero item already in the `.bib` is reused, not added twice. When the project has several `.bib` files, an "Add to" list picks the one that receives the entry.

## Cite

**Insert > Citation** lists your references, one per line. Tick one or more and choose Insert. The dialog can be resized and remembers the last source you used.

You can also type the citation: `\cite{` in LaTeX, or `@` in the other formats, then pick a key from the completion list. A key that is missing from the bibliography is underlined. Hover over a key to see its entry. In a `.bib` file, the editor also marks an entry that is not closed, a missing comma between fields, an entry with no citation key, and a key used by more than one entry.

## In the preview

In the HTML preview of a Markdown, Quarto or LaTeX document, hover over a citation to see its full entry, and click it to jump to the reference list. Markdown and Quarto citations link to their entries by default, in exported files too; add `link-citations: false` to the front matter to turn the links off.

## Where the bibliography is declared

| Format | Declaration |
|---|---|
| LaTeX | `\addbibresource{references.bib}` or `\bibliography{references}` |
| Typst | `#bibliography("references.bib")` |
| Markdown, Quarto | `bibliography: references.bib` in the front matter |
| Org | `#+BIBLIOGRAPHY: references.bib` |

If a document has no declaration, the first DOI or Zotero import adds one. In a Markdown or Quarto project with several files, a chapter uses the bibliography declared in its own front matter, then in the main file, then (Quarto) in `_quarto.yml`.

## Agents

[Agents](agents.html) add references with the `reference_from_doi` tool, which returns the entry as published rather than one the agent writes itself. For items in the user's Zotero library, they search with `reference_search_zotero` and then fetch the entry with `reference_from_zotero`. Both Zotero tools read the local Zotero desktop app.
