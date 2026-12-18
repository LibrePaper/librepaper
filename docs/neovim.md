# Neovim

The Neovim plugin keeps a project open in a normal Neovim buffer while the
Librepaper web editor and other collaborators continue to receive the same
edits. The plugin starts `web/editors/bridge.mjs` over JSON-lines stdio; Bun is
the only runtime dependency.

## Install

The plugin is included in the `dev` branch. With `lazy.nvim`:

```lua
{
  "librepaper/librepaper",
  branch = "dev",
  dir = vim.fn.stdpath("data") .. "/librepaper",
  config = function()
    require("librepaper").setup()
  end,
}
```

For a local checkout, point `dir` at the repository's `editors/neovim`
directory instead:

```lua
require("librepaper").setup({
  cmd = { "bun", vim.fn.expand("~/src/librepaper/web/editors/bridge.mjs") },
})
```

`cmd` is optional when the plugin is installed in the repository. Otherwise
set it to the absolute path of the bridge. The bridge uses the current
Librepaper CLI login by default. For a project agent token, set
`LIBREPAPER_SERVER` and `LIBREPAPER_TOKEN` in Neovim's environment.

## Workflow

Open a project by slug (or paste its project link):

```vim
:LP my-project-slug
```

The first text file opens in a buffer and the local project directory is
available from `require("librepaper").project()`. `LPFiles` selects another
file; `LPPreview` opens the project's browser preview. Normal buffer edits,
undo, and redo are synchronized. The plugin keeps revisions serialized per
buffer, so an edit from the browser is applied before the next local edit.

Useful commands are:

```vim
:LPFiles       " choose a project file
:LPPreview     " open the safe preview URL
:LPStatus      " show synced, pending, offline, or error
:LPDisconnect  " close the bridge and buffers' project session
```

The Lua API is intentionally small:

```lua
local lp = require("librepaper")
lp.open("my-project-slug")
print(vim.inspect(lp.project()))
print(lp.status())
```

`lp.rpc(method, params, callback)` is available for integrations that need a
raw bridge operation. `lp.file(bufnr)` returns the project file id for a
buffer, and `lp.jump(file_id, byte_offset)` opens a file at a zero-based UTF-8
byte offset.

## Development checks

From the repository root, install the web dependencies and run the editor unit
tests from the `web` directory:

```sh
cd web
bun install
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
