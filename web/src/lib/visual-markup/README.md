The visual markup library holds the token model and language tokenizers for
LaTeX, Typst, Markdown and Org. The task model uses the Markdown tokenizer,
and the LaTeX document index uses metadata.js. The golden token tool uses
the tokenizers directly. Source formatting commands live in emphasis.js
and editing-shortcuts.js in the parent directory.

facts.js, labels.js, metadata.js and typst-facts.js compute document facts such
as reference numbers, citations and titles.

The core and language modules began as a copy of
[codemirror-visual-markup](https://github.com/TeXlyre/codemirror-visual-markup)
by Fares Abawi, taken at commit 8a9f37ae1bb46bbcebdaf1602d396c5136e43005.
The MIT License notice is in LICENSE beside this file.
