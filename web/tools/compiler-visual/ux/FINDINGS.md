# Visual editing audit

## Retest after the editing fixes

All 490 cases passed in Chromium with the render cache enabled. The runner recorded no page errors. This includes all 54 previous misses across 19 interactions. The five equation moves ran serially to keep clipboard operations independent. A separate retry in each format waited 1.5 seconds after creating a bullet before typing. All five kept the text in the new item.

The tests cover moving a standalone equation to an empty paragraph in the same editor. They do not establish cross-document clipboard support. Multi-paragraph replacements require verified plain paragraphs. Filling a blank table cell requires an unambiguous source row anchored by another cell. See the [runner notes](README.md) for what each assertion covers.

## Original results before the fixes

The Chromium audit covered 490 cases across 113 interactions on LibrePaper commit `91a2dc0d9`. The formats were Markdown, Quarto, Typst, LaTeX and HTML. The cases cover different operations in each format, so raw pass counts are not directly comparable. These are scripted observations in one browser. A failed expectation can indicate a missing feature, a deliberately protected range or a regression. Check the saved source before judging an edit by its appearance.

436 cases passed and 54 missed an expectation. Every case reached the editor. The 54 misses span 19 distinct interactions.

| Cases passed | Markdown | Quarto | Typst | LaTeX | HTML |
|---|---:|---:|---:|---:|---:|
| Prose | 19/22 | 21/22 | 19/22 | 19/22 | 19/22 |
| Styles | 18/20 | 20/20 | 18/20 | 16/20 | 17/20 |
| Blocks | 19/22 | 18/22 | 19/22 | 19/22 | 19/22 |
| Tables | 16/17 | 17/17 | 16/17 | 16/17 | 16/17 |
| Equations, functions and macros | 15/16 | 15/16 | 26/29 | 17/19 | 2/5 |
| Total | 87/97 | 91/97 | 98/110 | 87/100 | 73/86 |

Use the IDs in the [audit runner](README.md) to reproduce individual cases. Timing includes automation and waits. These counts describe the selected tasks and do not estimate the frequency of failures in real documents.

## 1. LaTeX loses keystrokes inside a macro

Define `\newcommand{\region}[1]{\textbf{#1}}`. Select Harbour in the rendered `\region{Harbour}` and type Coast. Both the original run and a serial retry saved only `\region{C}` (`macro-argument`). Preserve ownership of the insertion point inside the argument after the first keystroke. Keep repeated expansions read-only, as in the passing `macro-repeated-argument` case.

## 2. Starting a list can send typing to the wrong paragraph

At the end of a paragraph followed by another paragraph, press Enter, click **Bulleted list** and type `Beta`. HTML prepends the text to the following paragraph. Markdown, LaTeX and Typst lose the input. Quarto inserts ordinary prose. Pausing for 1.5 seconds does not resolve the problem.

Keep the blank paragraph's source position through the toolbar action. Create an editable empty item there and preserve its caret through rendering. Verify both neighboring paragraphs remain unchanged.

## 3. Existing empty table cells reject typing

Click a cell that starts empty and type. Only Quarto accepts the input. Clearing a populated cell and typing again works. Give an initially empty cell the same insertion point as a cleared cell, using verified cell boundaries.

## 4. Edits across paragraphs do nothing

Paste two paragraphs or select text across a paragraph break and delete it. Only Quarto applies these edits. Plan a single source replacement spanning the selected blocks, preserving the unselected ends and native paragraph separators.

## 5. Moving an equation leaves a blank line

Select a standalone equation, press Ctrl+X, press Enter after `Later.` and press Ctrl+V. In all five formats the original stays in place and the new line stays blank. Support copying the complete native equation and deleting it only after the clipboard write succeeds. Restore it as a block on paste.

## 6. Combining styles produces inconsistent results

Only Quarto applied bold across a selection containing an italic or bold word. Applying italic just to the subscript inside a bold phrase failed in LaTeX, as did bolding a word in a link label. Switching subscript to superscript in HTML nests both. Split marks at selection edges, preserve surrounding styles and make the two script styles mutually exclusive.

## 7. Keyboard editing needs attention

Tab and Shift+Tab leave list nesting unchanged. Quarto also leaves a bullet unchanged when Numbered list is chosen. Add indent and outdent commands for list items. For Backspace after a combining acute accent, delete the preceding grapheme as one unit and verify the surrounding text survives.

## 8. Formula overlays and function recognition

Inline and display equation edits passed in four formats. Clicking authored HTML MathML opened no overlay. Use the authored element range for an explicit source edit.

Typst accepted `#lorem(3)`, `#lorem(123)` and `#lorem(0)`. It escaped the hash when typing `#calc.sqrt(81)` or `#str(calc.sqrt(81))`. The same compiler rendered both as 9 when supplied as native source. The recognition rule in `src/lib/compiler-visual/host.js` accepts a single identifier and digits. Use compiler validation for more complex expressions.
