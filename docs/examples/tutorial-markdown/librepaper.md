---
bibliography: references.bib
bibliography-style: apa
---

# Learn LibrePaper with Markdown

![The LibrePaper icon](librepaper-icon.png)

*The LibrePaper icon, loaded as a relative project asset.*

Welcome to LibrePaper. Edit this sentence in the browser and watch the preview update. Your Markdown source, comments, highlights, and labels travel with the document.

This project holds the same tutorial in every format LibrePaper edits. Open `librepaper.typ`, `librepaper.tex`, `librepaper.html` or `librepaper.qmd` from the file list to see how each one works. They share `librepaper-icon.png` and `references.bib`.

## Source and preview

This file is Markdown. LibrePaper renders it to HTML in the browser. The server synchronizes and stores the source; it does not compile the document. The command-line project export copies source and assets; it does not render documents or export comments.

## A small scientific example

For a sample of size $n$, the standard error of a mean is

$$
SE = \frac{s}{\sqrt{n}}.
$$

A formula is a rule a machine can be made to follow, the point Ada Lovelace made when she described the Analytical Engine weaving algebraic patterns [@lovelace1843]. Type `@` in the editor to cite another entry from `references.bib`.

[Read the rendering guide in this project](sections/rendering.md). Markdown has no include directive, so a normal link is its portable multi-file equivalent.

The icon above is a relative project asset. Change the caption, then make a label so a collaborator can compare the edit with the previous version.

## What Markdown adds

Markdown keeps prose close to the source. It also supports fenced code, tables, links, and inline math without a preamble:

```r
mean(c(2, 4, 6, 8))
```

Try changing the four values and leave a comment on this paragraph.

Checklist for a first session:

- [x] Open this file in the browser
- [ ] Change the caption of the icon
- [ ] Change the four values in the R code block
- [ ] Leave a comment on the paragraph above the checklist

## Working with other clients

The browser editor is enough for writing and reading. A one-shot `librepaper export DOCUMENT ./paper-copy` creates an independent local copy of the project source and assets. Readers render the Markdown document in their browser and need no local toolchain.

## References
