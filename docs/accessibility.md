---
title: "Accessibility"
---

This page is about making the documents you write accessible to readers who use screen readers or other assistive technology. An accessible PDF is a *tagged* PDF: it carries a structure tree (headings, paragraphs, lists, tables, and figures with alternative text) and a document language. HTML is accessible when it uses real headings, alt text and table headers. What you can get depends on the format.

| Format | PDF |
|---|---|
| LaTeX | Tagged with LuaLaTeX and the LaTeX tagging project |
| Typst | Tagged. PDF/UA check on your own computer |
| Markdown | Tagged, through Pandoc and Typst |
| Quarto | Tagged in the browser. PDF/UA check with the desktop app |

## Check in LibrePaper

To check each PDF preview against PDF/UA-1, turn on the **Check PDF accessibility** tick box in **Settings → Rendering → Accessibility**. It is off by default, and the setting is kept for you in this browser. The check covers LaTeX previews and Typst previews that show as PDF. It runs in your browser, with [page](https://github.com/JosephBARBIERDARNAL/page), an open-source PDF/UA validator.

PDF accessibility findings appear in their own collapsible **PDF accessibility** section in Issues. The PDF is still shown. Expand a finding for its technical rule details. Markdown and Quarto previews are HTML, so they are not checked, and neither are their PDF downloads.

- Similar failures may be grouped. Expand a finding to see each distinct rule record, including its page when the validator provides one.
- It does not test the two rules about claiming PDF/UA conformance: the PDF/UA identifier in the metadata and showing the document title in the viewer. Every tagged PDF that does not claim PDF/UA fails them, so they are left out.
- If the check takes more than 10 seconds, it stops with a warning.

## Every format

- Give every image alternative text that says what it shows. A decorative image gets empty alt text.
- Use headings in order, without skipping levels. Do not use bold text as a heading.
- Give tables a header row.
- Set the document title and language.
- Do not convey meaning by colour alone.
- Describe a chart's main point in the text or caption.

## LaTeX

LuaLaTeX tagged PDF support is available through the LaTeX tagging project. Enable tagging and declare the document language and PDF version before `\documentclass`:

```latex
\DocumentMetadata{
  lang=en,
  pdfversion=1.7,
  tagging=on,
}
\documentclass{article}
```

Use semantic headings and provide alternative text for figures. Support depends on the packages used. Check the resulting PDF with the accessibility checker and inspect its tag tree.

## Typst

LibrePaper compiles Typst with Typst 0.15 in the browser. Every Typst PDF LibrePaper makes is tagged. This example sets the title, the language, the alternative text of an image, and a table header:

```typst
#set document(title: "Survey results", author: "Ada Lovelace")
#set text(lang: "en")

#figure(
  image("sales.png", alt: "Bar chart: sales doubled between 2023 and 2025."),
  caption: [Sales by year.],
)

#table(
  columns: 2,
  table.header[Year][Sales],
  [2023], [10],
  [2025], [20],
)
```

- `document(title:)` gives the PDF its title.
- `text(lang:)` gives the PDF its language.
- `alt:` on `image` gives the image its alternative text.
- `table.header` marks header cells, so a screen reader announces them with each cell.

Use real headings (`= Heading`), not large bold text.

Typst can also check a PDF against PDF/UA-1, the accessibility standard for PDF. That check is a compiler option, not something a document can turn on, and the browser build does not enable it. To check on your own computer, run `typst compile --pdf-standard ua-1 main.typ`. The compile fails with an error that names what is missing, for example an image without alt text. To check the PDF in LibrePaper, turn on the [Check PDF accessibility](#check-in-librepaper) tick box instead, which reports the failures but not their source line. See [Typst's accessibility guide](https://typst.app/docs/guides/accessibility/).

## Markdown

The preview and the HTML download are HTML. Write alt text in the image syntax, use `#` headings in order, and give pipe tables a header row:

```markdown
![Bar chart: sales doubled between 2023 and 2025.](sales.png)
```

Set `title` and `lang` in the front matter:

```yaml
---
title: "Survey results"
lang: en
---
```

The PDF download goes through Pandoc, which converts the Markdown to Typst, and then Typst compiles it, so the PDF is tagged. Pandoc carries the alt text, the `title`, the `lang` and table header rows over into the Typst source. No PDF/UA check runs in the browser.

The DOCX download is made by Pandoc from the HTML rendering, so alt text and headings carry over.

## Quarto

In the browser, Quarto is handled like Markdown and uses the same alt-text syntax. For a figure made by a code chunk, add `fig-alt` next to `fig-cap`:

```{r}
#| fig-cap: "Sales by year."
#| fig-alt: "Bar chart: sales doubled between 2023 and 2025."
plot(sales)
```

The PDF goes through Pandoc and Typst, as Markdown does, and is tagged. No PDF/UA check runs in the browser.

In the [desktop app](desktop-app.html), with a Run directory set, Quarto builds the PDF on your computer with `quarto render --to pdf`, which uses LaTeX. Quarto has a `pdf-standard` option: `ua-1` applies to Typst output and `ua-2` to LaTeX output. To check a Typst PDF against PDF/UA-1, set this in the document:

```yaml
---
format:
  typst:
    pdf-standard: ua-1
---
```

To use it in the desktop app, change the Quarto **PDF command** in **Settings → Rendering** to render `--to typst`. In the browser, `pdf-standard` is ignored. Quarto documents the option in its [Typst format reference](https://quarto.org/docs/reference/formats/typst.html).

## Check a PDF

Open the PDF in a reader that shows its tag tree, or run it through a checker such as [veraPDF](https://verapdf.org) for PDF/UA. LibrePaper's [Check PDF accessibility](#check-in-librepaper) tick box checks each PDF preview as you work, but veraPDF remains the reference for a full audit.
