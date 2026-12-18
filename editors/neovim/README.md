# Neovim

The Neovim plugin opens a Librepaper project in ordinary Neovim buffers. Edits
made in a project buffer are sent to the project session while you type, so
there is no save step for collaborators to see them. The bridge is
`web/editors/bridge.mjs`, run with Bun over JSON-lines stdio.

## Local checkout

Install the web dependencies and compile the message catalogue once:

```sh
cd /path/to/librepaper/web
bun install --frozen-lockfile
bun run i18n
```

Add the Neovim runtime directory and point the plugin at the bridge:

```lua
local repo = vim.fn.expand("~/src/librepaper")
vim.opt.rtp:prepend(repo .. "/editors/neovim")
require("librepaper").setup({
  cmd = { "bun", repo .. "/web/editors/bridge.mjs" },
})
```

The default command is the bridge under the repository's `web` directory, so
`cmd` is only needed when the checkout is elsewhere or Bun needs a custom
invocation. The plugin starts one bridge for the project session.

The bridge uses the Librepaper CLI login by default. Select the deployment
before logging in:

```sh
export LIBREPAPER_SERVER="https://example.org"
librepaper login
```

If a project token is required, provide it through Neovim's environment rather
than putting it in `:LP`, `:lua`, a Lua file committed to the repository, or a
shell command. In particular, do not put secrets in Neovim's Ex history or
shell history.

## Open and edit a project

Use a slug or paste a project link:

```vim
:LP my-project-slug
```

With no argument, `:LP` opens the project picker. The first text file is shown
in a normal buffer. `LPFiles` selects another project file:

```vim
:LPFiles
```

Project-buffer edits are live. Normal Neovim undo and redo use the project
session's local, document-wide Loro undo history; an undo can therefore affect
the most recent local edit in another project buffer. `:w` flushes outstanding
buffer edits and asks the bridge to wait for durable server state when the
connection is available; it is not required for collaborators to see an edit.
Editing the local mirror through a shell or another program is not imported
into the project automatically.

The bridge mirrors project files under its private local workspace. If an
external process changes a mirrored file, that change is preserved and the
bridge reports the conflict instead of overwriting it. Make the change in the
project buffer when it should become a project edit.

## Connection and preview commands

```vim
:LPStatus      " show synced, pending, offline, or error
:LPPreview     " open the returned browser preview URL
:LPDisconnect  " close the project bridge
```

When the connection is temporarily unavailable, local project edits remain in
the session and are sent when the bridge reconnects. `LPStatus` reports the
offline or pending state; it does not mean the server has durably received the
edits until the state returns to synced. `LPPreview` requires a compatible
Librepaper server that supplies a safe preview URL; a deployment without that
support cannot be followed from Neovim.

## Lua API

```lua
local lp = require("librepaper")
lp.open("my-project-slug")
print(vim.inspect(lp.project()))
print(lp.status())
```

The plugin exposes `setup(opts)`, `open(slug?)`, `files()`,
`rpc(method, params, callback)`, `file(bufnr)`, `jump(file_id, byte_offset)`,
`status()`, and `project()`. `jump` takes a zero-based UTF-8 byte offset.
