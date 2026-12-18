---
title: "Neovim"
---

The LibrePaper Neovim plugin opens live project buffers. Collaborators see
your edits as you type.

## Install

The [desktop app](../desktop-app.html) includes the CLI and editor bridge.
It can stay closed while you work. On macOS the plugin also looks inside
`/Applications/LibrePaper.app` and `~/Applications/LibrePaper.app`.

Without the desktop app, [install the CLI](../cli.html#install).
Neither option requires Bun. The Linux bridge requires glibc. If an older CLI reports an unknown `bridge`
command, update it.

Add this plugin specification to [lazy.nvim](https://github.com/folke/lazy.nvim).

```lua
{ "LibrePaper/librepaper", opts = {} }
```

Alternatively, install a native package on Linux or macOS.

```sh
git clone https://github.com/LibrePaper/librepaper \
  ~/.local/share/nvim/site/pack/librepaper/start/librepaper
```

## Sign in

Restart Neovim and run `:LPSignIn` to sign in to `https://app.librepaper.org`.
For a self-hosted server, use `:LPSignIn https://paper.example.org`.
Neovim does not save your server choice. Running `:LPSignIn` without a URL
always returns to the hosted service.

Approve the code in your browser, then choose a project and a text file.

If the plugin cannot find the CLI, set its path in your Neovim configuration.

```lua
require("librepaper").setup({ cli = "/path/to/librepaper" })
```

## Use

Type a command followed by a space and press Tab to see its actions.

| Command | What it does |
| --- | --- |
| `:LPProject` | Choose a project. Actions include `open SLUG`, `status`, `people`, `follow [name]`, `history`, `checkpoint`, and `disconnect`. |
| `:LPFile` | Choose a file or use `add`, `rename`, `move`, `duplicate`, or `delete`. Destination paths are relative to the project. |
| `:LPComment` | List comments in quickfix. Select text in Visual mode for `add`. At a comment, use `show`, `reply`, `resolve`, or `reopen`. |
| `:LPPreview` | Open the browser preview. It follows your cursor where source mapping is available. |
| `:LPSignIn [server]` | Sign in to the public server, or use a URL for this session. |
| `:LPSignOut` | Confirm sign-out from all cached CLI servers. |

In the file picker, Enter opens, `a` adds, `r` renames, `m` moves, `d` deletes,
`y` duplicates, `q` quits, and `?` shows help. Jump between comments with
`]c` and `[c`. In a thread, `r` replies, `R` toggles resolution, and `q` closes it.

Use `:LPProject follow` to follow a collaborator's cursor. Run it again to stop.

Project edits are live. `:w` flushes outstanding edits, but they can remain
pending until the server confirms them. `:LPProject status` reports synced,
offline, or pending state. `:LPProject disconnect` closes the bridge and keeps
credentials. Keep the bridge open while offline so pending edits can sync.
