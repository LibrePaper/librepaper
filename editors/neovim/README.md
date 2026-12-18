# Neovim

The Neovim plugin opens a LibrePaper project in ordinary Neovim buffers. Edits
made in a project buffer are sent to the project session while you type, so
there is no save step for collaborators to see them. The bridge is supplied by
new LibrePaper CLI releases. Desktop packages include the CLI and
bridge, so packaged users do not need Bun; on macOS the plugin also discovers
the CLI inside LibrePaper.app in `/Applications` or `~/Applications`. See the
[CLI installation guide](../../docs/cli.md#install).

## Packaged installation

Install the plugin with your Neovim package manager. For lazy.nvim in this
monorepo, use:

```lua
{
  "LibrePaper/librepaper",
  opts = {},
}
```

With a native package layout, clone the repository into a `start` package:

```sh
git clone https://github.com/LibrePaper/librepaper \
  ~/.local/share/nvim/site/pack/librepaper/start/librepaper
```

Check the installed CLI with `librepaper bridge --help`.

The plugin defaults to the packaged `librepaper` command. If it is not on
PATH, set `cli` to its absolute path in `setup`.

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

The explicit `cmd` override is required for a source checkout: it runs the
bridge directly with Bun. The plugin starts one bridge for the project
session. Packaged users should omit `cmd`; use `cli` only when the packaged
CLI is not discoverable.

The bridge uses the LibrePaper CLI login by default. `:LPSignIn [server]`
selects and persists an HTTP(S) origin in Neovim's state directory. If the
server is omitted and none has been persisted, the command prompts for it. It
then displays the device link and code, opens the link in a browser, and uses
the CLI's normal origin-scoped token cache; tokens are never copied into
Neovim configuration.
If you prefer a different executable, pass `cli = "/path/to/librepaper"` to
`setup` (or a list such as `{ "/path/to/librepaper" }`).

If a project token is required, provide it through Neovim's environment rather
than putting it in `:LPProject`, `:lua`, a Lua file committed to the repository,
or a shell command. In particular, do not put secrets in Neovim's Ex history
or shell history.

## Project and file commands

Open a project by slug, or use the project picker:

```vim
:LPProject open my-project-slug
:LPProject open
```

`:LPProject [open SLUG|disconnect|status|people|follow [name]|history|checkpoint]`
provides project navigation, connection state, collaborators, history, and
checkpoints.

Press Tab after a command and a space to see its actions.
Bare `:LPProject` opens the project picker. Bare `:LPFile` opens the file
picker, and bare `:LPComment` lists comments in the quickfix window.

`:LPFile [add|rename|move|delete|duplicate] [destinationpath]` operates on
text files in the current project. The file picker uses Enter to open, `a` to
add, `r` to rename, `m` to move, `d` to delete, `y` to duplicate, `q` to quit,
and `?` to show help.

Project-buffer edits are live. Normal Neovim undo and redo use the project
session's local, document-wide Loro undo history. An undo can therefore affect
the most recent local edit in another project buffer. `:w` flushes outstanding
buffer edits and asks the bridge to wait for durable server state when the
connection is available. It is not required for collaborators to see an edit.
Editing the local mirror through a shell or another program is not imported
into the project automatically.

The bridge mirrors project files under its private local workspace. If an
external process changes a mirrored file, that change is preserved and the
bridge reports the conflict instead of overwriting it. Make the change in the
project buffer when it should become a project edit.

## Sign-in, sign-out, and preview

```vim
:LPSignIn [server]
:LPSignOut
:LPPreview
```

`:LPProject disconnect` closes the current project bridge but keeps cached
credentials. `:LPSignOut` requires
confirmation and runs the global CLI logout: it clears and attempts to revoke
every cached deployment sign-in, not just the selected server. It also closes
the current bridge. Mirrored buffers and unsent local edits remain in Neovim;
reconnect and reopen the project to continue.

When the connection is temporarily unavailable, local project edits remain in
the session and are sent when the bridge reconnects. `:LPProject status`
reports the offline or pending state until the server confirms the edits.
Opening a project requires a connection. Leave the bridge running while working offline and use
`:w` to flush the local copy before quitting.

`:LPPreview` opens the project in the browser. Sign in there separately. The
preview follows the Neovim cursor when it can map the source to the displayed
page. To follow a browser collaborator in the other direction, use
`:LPProject follow [name]`; run it again to stop.

## Comments

```vim
:LPComment add
:LPComment show
:LPComment reply
:LPComment resolve
:LPComment reopen
```

Select text in Visual mode before `:LPComment add`. The other actions apply to
the comment at the cursor.

Use `]c` and `[c` to move between comments. In the comment window, use `r` to
reply, `R` to toggle resolution, and `q` to close.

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

## Development checks

From the repository root, install the web dependencies and run the editor unit
tests from the `web` directory:

```sh
cd web
bun install --frozen-lockfile
bun run i18n
node --test editors/edits.test.mjs
```

The deployment acceptance test needs a debug binary, disposable PostgreSQL,
Chromium, Bun, and Neovim. It signs into a throwaway deployment, opens the
same project in Chromium and Neovim, edits from both sides, and records a
history label:

```sh
LIBREPAPER_TEST_POSTGRES_URL=postgres://... \
LIBREPAPER_TEST_BINARY=../target/debug/librepaper \
node --test editors/bridge.integration.test.mjs
```

The test creates a temporary database and project and removes both when it
finishes. It does not use or modify the credentials, projects, or files in the
normal Neovim session.
