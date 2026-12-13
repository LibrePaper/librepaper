---
title: "Quarto"
---

[Quarto](https://quarto.org) turns a Markdown file with R, Python or Julia code into a report, slides or a PDF. LibrePaper also supports [Calepin](calepin.html), a notebook engine for Typst documents.

<div class="callout">

**Where things live**

- The document (`.qmd`, `.bib`, images and `_quarto.yml`) is in the LibrePaper project, on the server. Everyone you invite can read it.
- Your data and scripts stay in your **Run directory**, a folder on your computer. It is never uploaded. Each coauthor picks their own copy.
- Code runs on your computer, in the desktop app, only when you press **Run code**. The browser never runs code.
- The server keeps only the results you choose to publish. See [Publish results](#publish-results).

</div>

## How a run works

When you press **Run code**, the desktop app writes the project's files into a working folder, then links each entry of your Run directory into it at the same relative path. The top of the Run directory lines up with the top of the project.

```
Project (server)         Run directory (your computer)
├── sections/            ├── data/
│   └── paper.qmd        │   └── survey.csv
└── figures/             └── R/
    └── map.png              └── helpers.R
```

Quarto sees one combined folder with `sections/`, `figures/`, `data/` and `R/`. When a path exists in both places, the project copy wins for Markdown, and LibrePaper reports the clash. Identical copies are not reported.

Your code runs with the Run directory itself as its working folder, so it sees only the Run directory, never project files. Markdown is resolved from the `.qmd`'s folder in the combined folder, so it sees both.

Downloading the document as HTML, PDF or DOCX also runs the code when a Run directory is set.

## Paths

Code paths start at the top of the Run directory. Markdown paths (images, links and `{{< include >}}`) start at the folder of the `.qmd`, as usual.

For a `.qmd` at the top of the project, the two are the same. For `sections/paper.qmd`, they differ:

````markdown
```{r}
survey <- read.csv("data/survey.csv")
```

![Where we sampled](../figures/map.png)
````

The code reads `data/survey.csv` from the top of the Run directory. The image `figures/map.png` is in the project, so Markdown reaches it with `../figures/map.png`.

Some things are not linked into the combined folder, so Markdown cannot use them from the Run directory: hidden files and folders, `_quarto.yml` and similar Quarto config, and folders Quarto generates (`*_files`, `*_cache`, `_freeze`, `_site`).

## Tutorial

1. Install the [LibrePaper desktop app](../desktop-app.html), Quarto, and R or Python. A web page cannot run code.
2. Open your Quarto document and press **Run code** at the top of the editor. The first time, LibrePaper asks for a Run directory: the suggested `~/LibrePaper/<project>`, or a folder you already have.
3. Put your data and scripts in the Run directory, such as `data/survey.csv`, and read them with `read.csv("data/survey.csv")`. Then press **Run code** again.

A host can [turn **Run code** off](../host/advanced.html#agents-and-local-builds) for a whole server; the button is then not shown.

Each press of **Run code** runs the whole document once. **Stop** ends a run. Nothing runs when a document opens or while you type. To change the folder, open the menu beside **Run code** and choose **Run directory**, which shows the current folder's name.

You can preview HTML, RevealJS slides or PDF. Word (DOCX) is download only. LibrePaper handles one document, not whole websites or books.

## What collaborators see

Readers without the desktop app see the browser draft: your code without output. No code runs in it. Once someone publishes results, the published output appears under each cell.

After a run to HTML, each cell's output sits under it. Output is faded once that cell's code changes, and **Run code** shows how many cells have changed.

If a run's output cannot be matched to the code cells, such as inline values like `` `r mean(x)` ``, the run's own page is shown until your next edit. A run to PDF is shown as the PDF until your next edit.

### Publish results

**Publish results** is a tick box in the menu beside **Run code**. It is on by default, and each person sets it for each project. Only runs to HTML publish results.

While it is on, each run sends the output of your last run (tables, figures, printed values) to the server, replacing the previous results. Collaborators see it under each code cell in their own browser draft, even without your data or the desktop app. Inline values are not published.

Published results include the figures your code drew. They count against the document owner's storage. To delete them, go to **Settings → Account → Account storage**, then **Storage by document**, and choose **Delete shared results**.

## Dropbox tutorial

A team shares its scripts and data through a Dropbox folder that everyone on the team has. Any sync service works the same way.

```
harvest/
├── R/
│   └── helpers.R
├── data/
│   └── survey.csv
└── figures/
    └── map.png
```

1. One person puts the scripts and data in a Dropbox folder, shares it, and makes the Quarto project in LibrePaper, inviting the team. Leave the `.qmd` out of the folder: LibrePaper already shares the document.
2. Each person opens the document, presses **Run code** and chooses their own copy of `harvest` when asked. This is done once per computer.
3. Write code paths from the top of that folder. Write Markdown paths from the `.qmd`'s folder; they are the same when the `.qmd` is at the top of the project (see [Paths](#paths)).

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
| A picture you upload, such as a diagram or a logo | The LibrePaper project | Use `![](img/diagram.png)` in Markdown. Code cannot read it. |
| A file already in your Run directory | Your computer | Markdown and code can both use it. Coauthors need their own copy. |
| A plot your code draws in a cell | Your run's output | It appears under the cell. There is no file to manage. Published results carry it to collaborators. |

## Troubleshooting

**Quarto is not found.** **Settings → Tools** shows Quarto as Not found when the desktop app cannot run it. The app looks on PATH and in the copy that Positron or RStudio bundles. See [How the app finds your tools](../desktop-app.html#how-the-app-finds-your-tools) for the folders and for how to point the app at another Quarto. Press **Rescan** after installing.

**Code cannot find a file.** Code only sees the Run directory, not the project's files, and LibrePaper says so when a run fails for that reason. An image that code reads, such as one loaded with `knitr::include_graphics()`, must be in the Run directory. Paths in code start at the top of the Run directory, not at the `.qmd`. See [Paths](#paths).

**Output is stale after data changed.** With `cache: true`, Quarto reuses a cell's output until its code changes, and does not notice a data file that changed. Choose **Run without cache** in the menu beside **Run code** to recompute every cached cell once. With R (knitr), make the cache follow the file by adding `#| cache.extra: !expr tools::md5sum("data/survey.csv")` to the cell.

**Including a file your code writes.** Quarto reads `{{< include >}}` before code runs, so the included file is picked up from the next run.

**Coauthors keep data in different places.** Let the path come from a variable, with the shared layout as the default:

```r
data_root <- Sys.getenv("HARVEST_DATA", "data")
survey <- read.csv(file.path(data_root, "survey.csv"))
```

A coauthor whose data lives elsewhere sets `HARVEST_DATA=/path/to/their/data` in their own `~/.Renviron`. Everyone else uses `data`.

**Windows network drives.** A Run directory on a network drive cannot be linked: code runs there, but Markdown does not see its files.

## Safety

Quarto runs as you. It can read your files, use your packages and reach the internet. LibrePaper does not limit it. Code runs when you press **Run code**, and when you download the document as HTML, PDF or DOCX while a Run directory is set. Every editor can change the code, so press **Run code** only on documents whose editors you trust.

Agents connected to this project can run its code chunks in your Run directory while the LibrePaper window is open. Code you share through Dropbox or Git runs on every coauthor's computer, so share scripts only with people you trust.
