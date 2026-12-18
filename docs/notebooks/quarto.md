---
title: "Quarto"
---

<p class="lead">Edit Quarto documents live with your coauthors.<br>Run R and Python locally, with your own data and packages.</p>

LibrePaper lets you write a [Quarto](https://quarto.org) document together with your coauthors. Everyone edits the same `.qmd`, in the browser or the desktop app, and sees each change and the preview as they type. Code can be executed from the LibrePaper desktop app, which uses your own Quarto, R or Python, and your own data, on your computer. Generated figures and results are published automatically, and your coauthors see live updates.

## Edit text on the web

Collaborators without the desktop app edit in the browser. They see text, math and code, with the last [published](#publish-results) results under each cell.

<img src="../images/quarto-edit-web.png" alt="A Quarto document in LibrePaper. The source on the left has two R code cells, a table of mtcars counts and a scatter plot of mpg against horsepower. The preview on the right shows the text, each cell's code, the table it printed and the plot.">

## Run code locally

In the desktop app, **Run code** runs the document's R or Python on your computer, with your own data and packages, and shows the output in the preview. To set it up:

1. Install the [desktop app](../desktop-app.html), Quarto, and R or Python.
2. Put your data and scripts in a folder. This is your Run directory.
3. Press **Run code** and choose that folder.

<img src="../images/quarto-run-code.png" width="320" alt="The editor toolbar with the Visual mode switch and the Run code button, with its menu arrow beside it.">

Each press runs the whole document. Output appears under each cell and fades when its code changes. **Stop** ends a run.

Downloading as HTML, PDF or DOCX also runs the code.

<div class="warning" role="note">
<p class="warning-title">Warning</p>
<p><strong>Run code</strong> runs whatever code is in the document, on your computer, as you. It can read your files, use your packages and reach the internet; the Run directory is not a sandbox. Code also runs when you download with a Run directory set, and when a connected agent runs a chunk. Every editor can change the code, so run only documents whose editors you trust.</p>
</div>

### Run directory

The Run directory is the folder on your computer that holds your scripts and data. Your code runs there and reads its files from there. LibrePaper never uploads it.

- Each project has its own, chosen once on each computer. The first time you press **Run code**, the app suggests `~/LibrePaper/<project>`. Use it or choose another folder.
- To change it, choose **Run directory** in the menu beside **Run code**.
- If the folder is moved or deleted, the menu says it is missing. Choose it again.
- Each coauthor chooses their own copy. See [Sync code and data](#sync-code-and-data).

### Two directories, one rendering environment

The files you share and the files your code uses live apart. A run brings them together on your computer.

<picture>
<source media="(max-width: 640px)" srcset="../images/quarto-directories-narrow.svg">
<img src="../images/quarto-directories.svg" alt="The LibrePaper directory on the server holds paper.qmd, references.bib, _quarto.yml and figures/map.png, shared with collaborators. The Run directory on your computer holds data/survey.csv and R/helpers.R, which are not uploaded. The desktop app copies the first and links the second into one rendering environment on your computer, which Quarto renders to HTML, PDF or DOCX.">
</picture>

### Relative paths

Write paths from the top of the project, as if both directories were one folder. The exception: code reads only from the Run directory, so `figures/map.png` works in Markdown but not in code.

````markdown
---
title: "Harvest survey"
bibliography: references.bib
---

```{r}
source("R/helpers.R")
survey <- read.csv("data/survey.csv")
```

We surveyed `r nrow(survey)` farms [@smith2020].

![Where we sampled](figures/map.png)
````

For a `.qmd` in a subfolder, see [Nested documents](#nested-documents).

### Publish results

**Publish results**, in the menu beside **Run code**, is on by default. Each run to HTML then sends its tables, figures and printed values (not inline values) to the server, and collaborators see them under each cell.

Published results show what your code made from your data, and count against the document owner's storage. Delete them in **Settings → Account → Account storage → Storage by document → Delete shared results**.

## Live preview

The preview has two modes. Choose one in **Settings → Rendering → Quarto → Preview shows**.

<img src="../images/quarto-preview-settings.png" width="560" alt="The Quarto section of Settings, Rendering. Default preview is set to PDF and Preview shows is set to Quarto output.">

- **Live draft**, the default, is drawn by the browser. It updates instantly as you type, needs no run, and looks the same for every coauthor, in the browser or the desktop app. It shows your last run's output under each cell, in LibrePaper's own style. The browser cannot run Quarto, so your format's template and extensions do not apply.
- **Quarto output** shows the page Quarto made on your last **Run code**, exactly as Quarto rendered it: your format, template, extensions and every YAML option. It is the document you will submit or share. It stays while you edit, until you run again.

**Quarto output** needs the desktop app. In the browser, the preview is always the live draft.

## YAML preamble

The [live preview](#live-preview) supports a large but incomplete set of Quarto's YAML options, such as `title`, `bibliography` or `toc` at the top of the preamble. It ignores everything under `format:`.

To take full advantage of Quarto's options, set `format:` to a format that produces an HTML or PDF document. Then, in **Settings → Rendering → Quarto**, set **Preview shows** to [**Quarto output**](#live-preview), and **Default preview** to HTML or PDF to match your format. The preview then shows the page Quarto made, with every option applied.

```yaml
title: "Harvest survey"
format:
  typst:
    papersize: a4
```

Quarto uses the options of one format at a time: `html` for HTML, the first PDF format the document names for PDF (`pdf`, `typst` or an [extension](#extensions)'s), and `docx` for Word.

## Quarto command

**Run code** and downloads call Quarto with the commands in **Settings → Rendering → Quarto**, one each for HTML, PDF and DOCX. By default, they follow [the YAML preamble](#yaml-preamble).

Changing a command overrides this: it runs exactly as written, for every Quarto document on this computer, whatever their YAML says. Reset it to go back to the default.

## Sync code and data

Each coauthor needs their own copy of the scripts and data.

### Dropbox or another sync service

1. Share a Dropbox folder with your scripts and data (not the `.qmd`).
2. Each person picks their copy as the Run directory.
3. Edits sync; the next run uses them.

Make the folder available offline.

### Git

1. Each person picks their clone as the Run directory.
2. Commit, push and pull as usual. Runs use the files on disk, whatever the branch.

To edit the `.qmd` in your own editor too, [connect the project to the repository](../git.html#connect-a-repository). See the [Git guide](../git.html).

## What goes into the project

| Way in | Included | Left out |
|---|---|---|
| Upload of a folder or zip | `.qmd`, `.md`, `.bib`, `.csl`, `.yml`, `.css`, images, `.lua` filters | Scripts (`.R`, `.py`, `.jl`), data such as `.csv`, rendered output, generated folders |
| [Git sync](../git.html#what-syncs) | Files the project accepts, including data such as `.csv` | Scripts, and files excluded with `.gitignore` or the `-librepaper` attribute |

To include a file an upload leaves out, list it in `.librepaper-share.json` at the top of the folder:

```json
{"include": ["data/public.csv"]}
```

## Extensions

[Quarto extensions](https://quarto.org/docs/extensions/) give a document a new look: a journal's template, your institution's report style, or your own Typst design. **Run code** uses them, so the PDF you get from LibrePaper is the one the extension makes.

To use one:

1. Put the extension in an `_extensions/<name>/` folder next to the document, with its `_extension.yml`.
2. Name its format in the document's YAML:

   ```yaml
   format:
     myext-typst: default
   ```

3. In **Settings → Rendering → Quarto**, set **Default preview** to **PDF** and **Preview shows** to [**Quarto output**](#live-preview).
4. Press **Run code**.

The preview now shows the PDF your extension made, and keeps it while you edit. Press **Run code** again to update it.

If you changed the Quarto PDF command, your extension is not used: see [Quarto command](#quarto-command).

If your YAML lists more than one format, Quarto adds an "Other Formats" list of links to HTML output. Those files are not made here, so the links lead nowhere. Hide them with `format-links: false`.

## Troubleshooting

**Quarto is not found.** **Settings → Tools** shows what the desktop app found on PATH and in Positron's or RStudio's bundled copy. Install Quarto or [point the app to it](../desktop-app.html#how-the-app-finds-your-tools), then press **Rescan**.

**The PDF or HTML file is not in my folder.** A run renders in the desktop app's own folder, not in the project or the Run directory. To save the file, choose **File → Download PDF**, **Download HTML** or **Download DOCX**, which also runs the code.

**Code cannot find a file.** Code reads only from the Run directory, including images loaded with `knitr::include_graphics()`. See [Relative paths](#relative-paths).

**Output is stale after data changed.** With `cache: true`, Quarto does not notice a changed data file. Choose **Run without cache** in the menu beside **Run code**, or in R add `#| cache.extra: !expr tools::md5sum("data/survey.csv")` to the cell.

**An included file is one run behind.** Quarto reads `{{< include >}}` before code runs, so a file your code writes is included from the next run.

**Coauthors keep data in different places.** Read the location from a variable:

```r
data_root <- Sys.getenv("HARVEST_DATA", "data")
survey <- read.csv(file.path(data_root, "survey.csv"))
```

A coauthor sets `HARVEST_DATA=/path/to/their/data` in their `~/.Renviron`; everyone else gets `data`.

**Windows network drives.** The desktop app cannot link files from a Run directory on a network drive. Code still runs, but Markdown does not see those files, such as figures or included files. Use a folder on a local disk.

## Files and paths

### What the Run directory leaves out

The rendering environment leaves out hidden files and folders in the Run directory, Quarto configuration such as `_quarto.yml`, and generated folders (`*_files`, `*_cache`, `_freeze`, `_site`). Your code can still read them, but Quarto ignores a `_quarto.yml` there: keep it in the project.

The rendering environment persists between runs, so Quarto's caches and `_freeze` survive.

### Conflicting files

When a path exists in both directories, Markdown uses the LibrePaper directory's copy and LibrePaper reports the conflict (identical copies are not reported). Code still reads the Run directory's copy.

### Nested documents

In `sections/paper.qmd`, Markdown paths start at `sections/`; code paths still start at the top of the Run directory:

````markdown
```{r}
survey <- read.csv("data/survey.csv")
```

![Map](../figures/map.png)
````
