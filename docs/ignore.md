---
title: "Ignoring files during sync"
---

Use **Ignore** in the **Sync** panel to keep files out of both Pull and Push. For example, you can keep a folder of reference papers in Dropbox without importing the PDFs into your project. Ignoring a file that already synced leaves both copies in place. Remove the rule and check for changes to compare the copies again.

## Edit the rules

Connect a [Dropbox folder](dropbox.html) or a [Git repository](git.html). Open **Ignore** and edit `.librepaperignore`. A blank editor lets you start a new file. Choose **Revert** to discard unsaved edits or **Save** to apply them. Review the updated comparison under **Sync** before transferring files.

You can also edit the file directly. Put it at the top of the selected Dropbox folder or the root of the repository. LibrePaper skips copies in subfolders. The rules stay with the target and the file itself stays out of the LibrePaper project.

- **Dropbox** saves the file immediately in the selected folder. Anyone sharing that folder can see the change.
- **Managed Git repository** creates a local commit when you save in the panel. Push the commit to share it with others.
- **Local Git checkout** leaves the edit in the working tree. Commit it yourself to include it in the repository's history.

## Syntax and examples

Use one pattern per line, as in a `.gitignore` file. Blank lines and lines starting with `#` are comments or spacing. Use forward slashes even on Windows.

```gitignore
# Keep generated files out of the project
build/
/paper.pdf

# Keep only the overview among the PDFs in articles
articles/*.pdf
!articles/overview.pdf
```

- `build/` skips directories named `build` at any depth. A trailing slash limits a rule to directories.
- `/paper.pdf` skips only the file at the root. Without the leading slash, `paper.pdf` also matches files in subfolders.
- `articles/*.pdf` matches PDFs directly inside `articles`. A single `*` stays within a path component. Use `articles/**/*.pdf` to include nested folders in the rule.
- `!articles/overview.pdf` makes an exception to the preceding rule. The last matching rule wins. To keep one file inside a directory, match its contents with a pattern such as `articles/*` so LibrePaper can still enter the directory.

Git also applies its own exclusions. An exception here cannot make LibrePaper accept an unsupported file type or override Git's exclusions.
