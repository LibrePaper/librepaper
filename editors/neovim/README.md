# Neovim

The Neovim plugin opens a LibrePaper project in ordinary Neovim buffers. Edits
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

The bridge uses the LibrePaper CLI login by default. Select the deployment
before logging in. `LPServer` stores only the HTTP(S) origin in Neovim's state
directory, so it applies to future `LP` list/open requests without changing a
project that is already open:

```vim
:LPServer https://example.org
:LPLogin
```

`:LPLogin` runs `librepaper login --server URL` with argument-based server
selection, displays the device link and code, opens the link in a browser, and
offers the project picker after sign-in succeeds. It uses the CLI's normal
origin-scoped token cache; tokens are never copied into Neovim configuration.
If you prefer a different executable, pass `cli = "/path/to/librepaper"` to
`setup` (or a list such as `{ "/path/to/librepaper" }`).

If a project token is required, provide it through Neovim's environment rather
than putting it in `:LP`, `:lua`, a Lua file committed to the repository, or a
shell command. In particular, do not put secrets in Neovim's Ex history or
shell history.

## Open and edit a project

Use a slug or a project URL that contains no credentials.

```vim
:LP my-project-slug
```

With no argument, `:LP` opens the project picker. Choose a project and then a text file to open it in a normal buffer. `LPFiles` selects another project file:

```vim
:LPFiles
```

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

## Connection and preview commands

```vim
:LPServer      " show the selected deployment origin
:LPLogin       " sign in to the selected deployment
:LPLogout      " sign out of every cached CLI deployment
:LPStatus      " show synced, pending, offline, or error
:LPPreview     " open the returned browser preview URL
:LPDisconnect  " close the project bridge
```

`:LPDisconnect` only closes the current project bridge. `:LPLogout` is broader:
the CLI logout command clears and attempts to revoke every cached deployment
sign-in, not just the selected server, and then closes the current bridge.
Mirrored project buffers and their unsent local edits remain in Neovim after
either command; reconnect and reopen the project to continue. The logout
confirmation does not affect an inherited `LIBREPAPER_TOKEN` environment
variable.

When the connection is temporarily unavailable, local project edits remain in
the session and are sent when the bridge reconnects. `LPStatus` reports the
offline or pending state until the server confirms the edits. Opening a project
requires a connection. Leave the bridge running while working offline and use
`:w` to flush the local copy before quitting.

`:LPPreview` opens the project in the browser. Sign in there separately.
A server with the preview integration follows the Neovim cursor when it can
map the source to the displayed page. To jump back, use `:LPPeople` to
select the browser collaborator or `:LPFollow` to follow their cursor.
Run `:LPFollow` again to stop.

## Review and history

```vim
:LPComments    " place comment marks and refresh the comment list
:LPComment     " comment on the selected source range
:LPCommentShow " show the comment at the cursor
:LPReply       " reply to the comment at the cursor
:LPResolve     " resolve the comment at the cursor
:LPPeople      " list collaborators and their cursors
:LPFollow      " follow a collaborator's cursor
:LPHistory     " browse named history entries
:LPDiff        " open the history/diff view
:LPCheckpoint  " name the current document revision
```

Use `]c` and `[c` to move between comments. In the comment window, use
`r` to reply, `R` to toggle resolution and `q` to close. Select text in
Visual mode before invoking `:LPComment`.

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
