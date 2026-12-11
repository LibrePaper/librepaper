---
title: "knitr (Rnw)"
---

[knitr](https://yihui.org/knitr/) runs the R code in a `.Rnw` file and puts the results into LaTeX. A `.Rnw` file is LaTeX with R code chunks, which start with `<<label, options>>=` and end with `@`, and with inline `\Sexpr{}` values:

```latex
\documentclass{article}
\begin{document}

<<summary, echo=TRUE>>=
x <- c(2, 4, 6, 8)
mean(x)
@

The mean is \Sexpr{mean(x)}.

\end{document}
```

Editing works as it does for a LaTeX project. Visual mode is not offered for `.Rnw` files, and R chunks are shown as code.

## Desktop app

The browser cannot run R. The [LibrePaper desktop app](../desktop-app.html) runs knitr on your computer, with these installed there: R, the knitr package, and a TeX distribution with latexmk.

Install knitr in R with `install.packages("knitr")`.

**Settings → Tools → Programs** shows whether Rscript was found.

A host can [turn **Run code** off](../host/advanced.html#agents-and-local-builds) for a whole server; the button is then not shown.

## Run

Press **Run code** at the top of the editor. The first time, LibrePaper asks for a Run directory. Each press runs the whole document once, and **Stop** ends a run. Nothing runs when a document opens or while you type.

LibrePaper runs knitr on the document, then latexmk builds the PDF. The run's PDF shows plots, tables, printed output and `\Sexpr` values. It stays on screen until your next edit, and then the preview returns to the draft. A run produces PDF only.

Results are not stored or shared. Collaborators see the draft, and each person who wants the output runs the document on their own computer. knitr's own `cache=TRUE` chunk option still works on each computer.

## Run directory

The first time, LibrePaper asks for a Run directory: a folder on your computer with your data and scripts. It is never uploaded. Each person picks their own. The suggested folder is `~/LibrePaper/<project>`. To change it, use the **Run directory** item in the **Run code** menu, which shows the current folder.

knitr runs the chunks in the project's working copy on your computer. The contents of the Run directory are linked into it, so relative paths such as `read.csv("data/survey.csv")` find the files. Hidden files and folders in the Run directory are not linked. knitr writes its figures to `<name>_files/` and its cache to `<name>_cache/` beside the document, where `<name>` is the `.Rnw` file's name, so a `figure` or `cache` folder in your Run directory is left as it is.

The project's LaTeX source and resources are stored on the server, and anyone you share the project with can read them. Keep private data in your Run directory, not in the project.

## Preview

Between runs, the preview is the browser's draft, as PDF or HTML per the View menu. No code runs. In the draft:

- Chunk code is typeset as plain verbatim text. A chunk with `echo=FALSE` or `include=FALSE` is left out.
- Each `\Sexpr{}` is shown as a boxed `??`.

After a run, the preview shows the run's PDF, as described above.

## Common hurdles

**Rscript is not found.** The desktop app could not run R. Install R, then check **Settings → Tools → Programs**.

**knitr is not installed.** Run `install.packages("knitr")` in R, then press **Run code** again.

**A file is not found.** Code looks in your Run directory, through the working copy. Check that the file is there and that the path is relative to the top of the Run directory. Keep the `.Rnw` at the top of the project: in a subfolder, its code runs from that subfolder, so a file in the Run directory is one level up (`../data/survey.csv`).

## Not supported

- Child documents: the `child=` chunk option and `knit_child()`.
- `.Rtex` files.
- HTML output from a run. Only the run's PDF is shown.
- Clicking in the run's PDF to jump to the matching line of the `.Rnw`.

## Safety

knitr runs as you. It can read your files, use your packages and reach the internet. LibrePaper does not sandbox it. Code runs only when you press **Run code**. Every editor can change the code, so press **Run code** only on documents whose editors you trust.
