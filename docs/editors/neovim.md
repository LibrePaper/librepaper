---
title: "Neovim"
---

The LibrePaper Neovim plugin opens a project in ordinary Neovim buffers. Edits
are live: collaborators see them as you type, without waiting for `:write`.

## Install

Install the [`librepaper` command](../cli.html#install) first. The Neovim
bridge is included in new releases of the command-line package and in the
desktop app. A desktop install therefore needs no Bun installation. On
macOS, the plugin also discovers the CLI inside LibrePaper.app in
`/Applications` or `~/Applications`.

Check that the installed CLI has the bridge command with
`librepaper bridge --help`.

With [lazy.nvim](https://github.com/folke/lazy.nvim), add:

```lua
{
  "LibrePaper/librepaper",
  opts = {},
}
```

With a native package layout, clone the repository directly into a `start`
package:

```sh
git clone https://github.com/LibrePaper/librepaper \
  ~/.local/share/nvim/site/pack/librepaper/start/librepaper
```

## Set up and sign in

The packaged CLI is the default bridge command. If it is not on PATH, point
the plugin at it explicitly:

```lua
require("librepaper").setup({
  cli = "/path/to/librepaper",
})
```

Sign in to LibrePaper's hosted service:

```vim
:LPSignIn https://app.librepaper.org
```

With no argument, `:LPSignIn` uses the saved server or asks for one. It opens
the device link in a browser and stores the CLI's normal origin-scoped token.
For a self-hosted deployment, replace the URL with its HTTP(S) origin. Use
`:LPSignOut` to sign out of every cached deployment.

## Open and edit a project

```vim
:LPProject open my-project-slug
:LPProject open
```

The second form opens the project picker. A project buffer is a live shared
buffer. Normal undo and redo use the project's local document history; `:w`
flushes edits and waits for durable server state, but is not required for
collaborators to see changes.

Useful project actions are:

```text
:LPProject status
:LPProject people
:LPProject history
:LPProject checkpoint
:LPProject follow [name]
:LPProject disconnect
:LPPreview
```

`:LPPreview` opens the project in a browser and follows the Neovim cursor when
it can map the source to the rendered page. `:LPProject follow [name]` follows
a browser collaborator; run it again to stop.

## Files and comments

`:LPFile` operates on text files in the current project:

```text
:LPFile add [path]
:LPFile rename [path]
:LPFile move [path]
:LPFile delete
:LPFile duplicate [path]
```

The bare commands open pickers: `:LPProject` chooses a project, `:LPFile`
chooses a file, and `:LPComment` lists comments in the quickfix window. In the
file picker, use Enter to open, `a` to add, `r` to rename, `m` to move, `d` to
delete, `y` to duplicate, `q` to quit, and `?` for help. Press Tab after a
command and a space to see command completion.

For comments, select text in Visual mode before `:LPComment add`:

```text
:LPComment add
:LPComment show
:LPComment reply
:LPComment resolve
:LPComment reopen
```

Use `]c` and `[c` to move between comments. In the comment window, `r` replies,
`R` toggles resolution, and `q` closes it.

## Offline edits and safety

When a connection drops, edits remain in the local session and are sent when
the bridge reconnects. Use `:LPProject status` to see the pending or offline
state and `:w` to flush before quitting; edits may remain pending until the
server confirms them. Do not edit the bridge's private local
mirror with a shell or another editor; make the change in the project buffer.

Never put project tokens in `:LPProject`, `:lua`, a committed Lua file, or a
shell command. Supply secrets through Neovim's environment instead.
