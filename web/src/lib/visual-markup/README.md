The task model and token golden tool use `tokenizeMarkdown` from
`languages/markdown/tree.ts`. It maps the shared Pandoc-Markdown Lezer tree
to tokens with source ranges. The LaTeX document
index uses metadata.js to extract plain-text titles and author lists.

Source formatting commands live in emphasis.js and editing-shortcuts.js
in the parent directory.

The core and language modules began as a copy of
[codemirror-visual-markup](https://github.com/TeXlyre/codemirror-visual-markup)
by Fares Abawi, taken at commit 8a9f37ae1bb46bbcebdaf1602d396c5136e43005.
The MIT License notice is in LICENSE beside this file.
