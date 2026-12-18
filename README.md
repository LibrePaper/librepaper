# LibrePaper

Create or upload an HTML, Markdown, Org, Typst, LaTeX or Quarto project in the
browser, share a link to it, and collect comments and highlights in real time.

- Highlight passages, suggest edits, and comment on the text
- Multiple people can annotate simultaneously, with live updates
- Create, edit, review, share, and render projects in the browser
- Trivial to deploy: one static binary, on your laptop or on a small server
- Export a complete, independent project copy from the CLI

![The LibrePaper editor: LaTeX source on the left, the compiled paper with its figure, equation and table on the right.](docs/images/editor-latex.png)

## Try it

[Sign in](https://app.librepaper.org) with GitHub or Google and your account
starts with one tutorial project, the same walkthrough in Markdown, Typst,
HTML, LaTeX, Quarto and Org side by side. Open a file and drag across a sentence: a
comment box opens where you released.

## Install

Follow [the desktop app page](https://librepaper.org/desktop-app.html).

## Documentation

The manual lives at **[librepaper.org](https://librepaper.org)**: notebooks,
sharing and review, agents, the CLI, and self-hosting.
Its source is in [`docs/`](docs/), and `make site` builds it.

The Neovim integration is documented in [`editors/neovim/README.md`](editors/neovim/README.md).

The ordinary CLI covers `login`, `logout`, `list`, and one-shot `export`.
`admin` operates a deployment, and `mcp` serves a document's tools to an agent.

The desktop app can also keep scheduled ZIP copies of every project
available to your signed-in account, including shared projects. See the
[local backups guide](docs/backups.md).

```sh
librepaper export DOCUMENT ./paper-copy
```

An exported project is a snapshot copy. Editing it does not update the hosted
document.

- [What is LibrePaper](https://librepaper.org/what.html)
- [The desktop app](https://librepaper.org/desktop-app.html)
- [Self-hosting](https://librepaper.org/host/simple.html)
- [Privacy](https://librepaper.org/privacy.html)
- [Terms of service](https://librepaper.org/terms.html)
- [Building from source](https://librepaper.org/architecture/building.html)

## Credits

The visual markup layer in the source editor began as [codemirror-visual-markup](https://github.com/TeXlyre/codemirror-visual-markup) by Fares Abawi, under the MIT License. Its notice is kept in `web/src/lib/visual-markup/LICENSE`.

The typewriter photograph on the landing page is by [Annie Spratt](https://pixabay.com/users/anniespratt-5063125/), from [Pixabay](https://pixabay.com/photos/vintage-typewriter-2168174/).

## License

LibrePaper is distributed under the [MIT License](LICENSE).
