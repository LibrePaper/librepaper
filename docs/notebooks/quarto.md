---
title: "Quarto"
---

Write and collaborate on executable documents with [Quarto](https://quarto.org). LibrePaper shares your document with collaborators while your R, Python or Julia code runs on your own computer. Your data, scripts and computing environment stay local.

Working with Typst instead? See [Calepin](calepin.html).

## Two directories, one document

LibrePaper separates the files you share with collaborators from the files your code uses. When you run a document, the desktop app brings them together on your computer.

<picture>
<source media="(max-width: 640px)" srcset="../images/quarto-directories-narrow.svg">
<img src="../images/quarto-directories.svg" alt="The LibrePaper directory on the server holds paper.qmd, references.bib, _quarto.yml and figures/map.png, shared with collaborators. The Run directory on your computer holds data/survey.csv and R/helpers.R, stored locally. The desktop app copies the first and links the second into one rendering environment on your computer, which Quarto renders to HTML, PDF or DOCX.">
</picture>

The tops of the two directories line up, so you write relative paths as if they were one folder. In `paper.qmd`, the code reads `R/helpers.R` and `data/survey.csv` from the Run directory, and the Markdown shows `figures/map.png` from the LibrePaper directory:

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

## Running your code

Select a Run directory and press **Run code**. The desktop app assembles the rendering environment, and your code runs on your computer with the Run directory as its working directory. You use your own data, scripts, packages and computing environment without uploading them.

1. Install the [LibrePaper desktop app](../desktop-app.html), Quarto, and R or Python. A web page cannot run code.
2. Put your data and scripts in a folder on your computer, such as `data/survey.csv`. This folder becomes your Run directory.
3. Open your Quarto document and press **Run code** at the top of the editor. The first time, LibrePaper asks for a Run directory: choose your folder, or accept the suggested `~/LibrePaper/<project>` and move your files there.

A host can [turn **Run code** off](../host/advanced.html#agents-and-local-builds) for a whole server; the button is then not shown.

Each press of **Run code** runs the whole document once. **Stop** ends a run. Nothing runs when a document opens or while you type. To change the folder, open the menu beside **Run code** and choose **Run directory**, which shows the current folder's name.

You can preview HTML, RevealJS slides or PDF. Word (DOCX) is download only. LibrePaper handles one document, not whole websites or books.

## Referencing files

Code and Markdown resolve relative paths differently.

- **Code** paths start at the top of the Run directory. Code reads your data and scripts, not files from the LibrePaper directory.
- **Markdown** paths start at the document's folder in the rendering environment, so they can use files from either directory.

For a `.qmd` in a subfolder, see [Nested documents](#nested-documents).

## Rendering and exporting

When a Run directory is set, downloading the document as HTML, PDF or DOCX also runs your code on your computer.

## What collaborators see

Readers without the desktop app see the browser draft: your code without output. No code runs in it. Once someone publishes results, the published output appears under each cell.

After a run to HTML, each cell's output sits under it. Output is faded once that cell's code changes, and **Run code** shows how many cells have changed.

If a run's output cannot be matched to the code cells, such as inline values like `` `r mean(x)` ``, the run's own page is shown until your next edit. A run to PDF is shown as the PDF until your next edit.

### Publish results

**Publish results** is a tick box in the menu beside **Run code**. It is on by default, and each person sets it for each project. Only runs to HTML publish results.

While it is on, each run sends the output of your last run (tables, figures, printed values) to the server, replacing the previous results. Collaborators see it under each code cell in their own browser draft, even without your data or the desktop app. Inline values are not published.

Your data files are not uploaded, but published results include the figures, tables and printed values your code produced from them. They count against the document owner's storage. To delete them, go to **Settings → Account → Account storage**, then **Storage by document**, and choose **Delete shared results**.

## Dropbox tutorial

A team shares its scripts and data through a Dropbox folder that everyone on the team has. That folder is each person's Run directory. Any sync service works the same way.

![The harvest folder holds R/helpers.R, data/survey.csv and figures/map.png.](../images/quarto-dropbox-folder.svg)

1. One person puts the scripts and data in a Dropbox folder, shares it, and makes the Quarto project in LibrePaper, inviting the team. Leave the `.qmd` out of the folder: LibrePaper already shares the document.
2. Each person opens the document, presses **Run code** and chooses their own copy of `harvest` when asked. This is done once per computer.
3. Write code paths from the top of that folder. Write Markdown paths from the `.qmd`'s folder; they are the same when the `.qmd` is at the top of the project (see [Referencing files](#referencing-files)).

````markdown
```{r}
source("R/helpers.R")
survey <- read.csv("data/survey.csv")
```

![Where we sampled](figures/map.png)
````

4. Edit the scripts in any editor. Dropbox sends the changes, and each person's next run uses them.

Nobody writes a path to their own computer into the paper. Mark the folder as available offline, or your code may wait for a file Dropbox keeps online only.

## Git tutorial

The scripts and data are in a Git repository, and each coauthor has a clone.

1. Clone the repository, or use the clone you already have.
2. Open the document, press **Run code** and choose your clone when asked.
3. Write code paths from the top of the repository, such as `source("R/helpers.R")`.
4. Change scripts, commit and push as usual. Coauthors run `git pull`. LibrePaper reads the folder as it is on disk, whatever branch is checked out.

### The paper in your own editor

To write the `.qmd` in RStudio, Positron or VS Code, connect the project to the same repository in the [Git panel](../git.html#the-git-panel) and use **Send project changes** and **Get repository changes**. The `librepaper pull` and `librepaper push` commands do the same from a terminal.

## What goes into the project

The project is what the server keeps and everyone you invite can read. Scripts and most data stay out of it.

| Way in | What goes in | What stays out |
|---|---|---|
| Upload of a folder or zip | `.qmd`, `.md`, `.bib`, `.csl`, `.yml`, `.css`, images and `.lua` filters | Scripts (`.R`, `.py`, `.jl`), data such as `.csv`, rendered output and generated folders |
| Git sync | Files the project accepts, including data such as `.csv` | Scripts, and files excluded with `.gitignore` or the `-librepaper` attribute |

To share a file from an upload anyway, list it in `.librepaper-share.json` at the top of the folder:

```json
{"include": ["data/public.csv"]}
```

Scripts uploaded before this rule are hidden, but **File → Download** still includes them. For Git, see [What syncs](../git.html#what-syncs).

## Figures

| The figure | Where it is | What to expect |
|---|---|---|
| A picture you upload, such as a diagram or a logo | The LibrePaper directory | Use `![](img/diagram.png)` in Markdown. Code cannot read it. |
| A file already in your Run directory | Your computer | Markdown and code can both use it. Coauthors need their own copy. |
| A plot your code draws in a cell | Your run's output | It appears under the cell. There is no file to manage. Published results carry it to collaborators. |

## Troubleshooting

**Quarto is not found.** **Settings → Tools** shows Quarto as Not found when the desktop app cannot run it. The app looks on PATH and in the copy that Positron or RStudio bundles. See [How the app finds your tools](../desktop-app.html#how-the-app-finds-your-tools) for the folders and for how to point the app at another Quarto. Press **Rescan** after installing.

**Code cannot find a file.** Relative paths in code start at the top of the Run directory, and the project's files are not at those paths. LibrePaper says so when a run fails for that reason. An image that code reads, such as one loaded with `knitr::include_graphics()`, must be in the Run directory. See [Referencing files](#referencing-files).

**Output is stale after data changed.** With `cache: true`, Quarto reuses a cell's output until its code changes, and does not notice a data file that changed. Choose **Run without cache** in the menu beside **Run code** to recompute every cached cell once. With R (knitr), make the cache follow the file by adding `#| cache.extra: !expr tools::md5sum("data/survey.csv")` to the cell.

**Including a file your code writes.** Quarto reads `{{< include >}}` before code runs, so the included file is picked up from the next run.

**Coauthors keep data in different places.** Let the path come from a variable, with the shared layout as the default:

```r
data_root <- Sys.getenv("HARVEST_DATA", "data")
survey <- read.csv(file.path(data_root, "survey.csv"))
```

A coauthor whose data lives elsewhere sets `HARVEST_DATA=/path/to/their/data` in their own `~/.Renviron`. Everyone else uses `data`.

**Windows network drives.** Links fail on a network drive. See [Technical details](#technical-details).

## Safety

Quarto runs as you. It can read anything your user account can, use your packages and reach the internet. The Run directory is its working directory, not a sandbox, and LibrePaper does not limit it. Code runs when you press **Run code**, and when you download the document as HTML, PDF or DOCX while a Run directory is set. Every editor can change the code, so press **Run code** only on documents whose editors you trust.

Agents connected to this project can run its code chunks in your Run directory while the LibrePaper window is open.

## Technical details

<details>
<summary>Assembly, conflicting files and nested documents</summary>

### How the rendering environment is assembled

The desktop app writes the files of the LibrePaper directory into the document's rendering environment, then links each entry of the Run directory into it at the same relative path, so the tops of the two directories line up. The rendering environment persists between runs, so Quarto's caches and `_freeze` survive.

Some things are not linked, so Markdown cannot use them from the Run directory: hidden files and folders, `_quarto.yml` and similar Quarto config, and folders Quarto generates (`*_files`, `*_cache`, `_freeze`, `_site`).

On a Windows network drive, links fail: code runs, but Markdown does not see Run directory files.

### Conflicting files

When the same relative path exists in both directories, Markdown uses the LibrePaper directory's copy and LibrePaper reports the conflict. Identical copies are not reported. Code still resolves relative paths from the Run directory.

### Nested documents

For `sections/paper.qmd`, Markdown paths are relative to `sections/`, so a top-level figure is reached with `../figures/map.png`, while code still reads `data/survey.csv` from the top of the Run directory:

````markdown
```{r}
survey <- read.csv("data/survey.csv")
```

![Map](../figures/map.png)
````

</details>
