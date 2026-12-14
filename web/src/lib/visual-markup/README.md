The visual markup library is the shared token model, the widgets and the
language tokenizers that the paper view (lib/paper) draws with. It no longer
draws a layer of its own: every visual format (Markdown, Quarto, Org, Typst and
LaTeX) is drawn by the paper view.

- core/ and languages/ tokenize LaTeX, Typst, Markdown and Org sources. The
  formatting toolbar (formatting.js, format-tools.js), the task model and the
  document index read them too.
- view/ and markup.ts hold the widgets (math, images, figures, pills) and the
  reveal logic the paper view reuses; markup.css and visual-markup.css style them.
- facts.js, labels.js, metadata.js and typst-facts.js compute reference
  numbers, citations and titles.

core/, languages/, view/, markup.ts and markup.css began as a copy of
[codemirror-visual-markup](https://github.com/TeXlyre/codemirror-visual-markup)
by Fares Abawi, taken at commit 8a9f37ae1bb46bbcebdaf1602d396c5136e43005 and
changed a great deal since. That code is under the MIT License; its notice is
in LICENSE beside this file.
