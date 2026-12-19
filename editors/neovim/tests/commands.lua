-- Headless regression coverage for the Neovim connection commands. The sign-in
-- command talks to a stand-in executable, so this never opens device approval
-- or touches the user's real token cache.
local runtime = vim.env.LIBREPAPER_NVIM_RUNTIME
assert(runtime and runtime ~= "", "LIBREPAPER_NVIM_RUNTIME is required")
vim.opt.rtp:prepend(runtime)
local lp = require("librepaper")
local root = vim.fn.tempname()
vim.fn.mkdir(root, "p")
local cli = root .. "/librepaper"
local log = root .. "/cli.log"
vim.fn.writefile({
  "#!/bin/sh",
  "printf '%s\\n' \"$@\" >> \"$LIBREPAPER_NVIM_CLI_LOG\"",
  "exit 0",
}, cli)
vim.fn.setfperm(cli, "rwxr-xr-x")

-- Keep every credential and state lookup inside this disposable directory.
vim.env.XDG_STATE_HOME = root .. "/state"
vim.env.XDG_CONFIG_HOME = root .. "/config"
vim.env.LIBREPAPER_NVIM_CLI = cli
vim.env.LIBREPAPER_CLI = cli
vim.env.LIBREPAPER_NVIM_CLI_LOG = log
vim.env.LIBREPAPER_SERVER = nil
local server_state = vim.fn.stdpath("state") .. "/librepaper/server"
vim.fn.mkdir(vim.fn.fnamemodify(server_state, ":h"), "p")
vim.fn.writefile({ "https://old.example" }, server_state)

-- The monorepo plugin is allowed to load after setup has already happened.
-- Loading the runtime plugin calls setup again, so this also covers the
-- startup idempotence guarantee.
lp.setup({ cli = cli })
assert(lp.server() == "https://app.librepaper.org", "old server preference must be ignored")
vim.cmd("runtime plugin/librepaper.lua")

local function lines()
  local ok, value = pcall(vim.fn.readfile, log)
  return ok and value or {}
end

local function wait_for(predicate, message)
  assert(vim.wait(5000, predicate, 20), message)
end

local function assert_args(expected, message)
  assert(vim.deep_equal(lines(), expected), message .. ": " .. vim.inspect(lines()))
end

local function assert_completion(command, expected, message)
  local values = vim.fn.getcompletion(command, "cmdline")
  assert(vim.deep_equal(values, expected), message .. ": " .. vim.inspect(values))
end

local command_names = {}
for name in pairs(vim.api.nvim_get_commands({ builtin = false })) do
  if name:match("^LP") then command_names[#command_names + 1] = name end
end
table.sort(command_names)
assert(vim.deep_equal(command_names, {
  "LPComment", "LPFile", "LPPreview", "LPProject", "LPSignIn", "LPSignOut",
}), "the plugin must expose exactly the six LP commands: " .. vim.inspect(command_names))

assert_completion("LPProject ", { "open", "status", "web" },
  "LPProject completion must expose the project actions")
assert_completion("LPFile ", { "add", "rename", "move", "delete" },
  "LPFile completion must expose the file actions")
assert_completion("LPComment ", { "add", "show", "reply", "resolve", "reopen" },
  "LPComment completion must expose the comment actions")

-- The default bridge is the packaged CLI's bridge subcommand. Start it once
-- through the same stub and then clear that startup record before checking the
-- exact login/logout argv below.
local bridge_done = false
lp.rpc("list", {}, function(_, err) bridge_done = true end)
wait_for(function()
  return bridge_done and vim.deep_equal(lines(), { "bridge" })
end, "default bridge command did not invoke the configured CLI")
vim.fn.writefile({}, log)
-- Keep the remainder of this command-surface test isolated from the bridge
-- process; the default command itself was covered immediately above.
lp.setup({ cmd = { "true" } })

local server = "https://example.test"
local public_server = "https://app.librepaper.org"
local notifications = {}
vim.notify = function(message) notifications[#notifications + 1] = tostring(message) end

-- An old release may have left a server preference behind. Bare sign-in must
-- ignore it and use the public deployment instead.
vim.cmd("LPSignIn " .. server)
wait_for(function()
  return vim.deep_equal(lines(), { "login", "--server", server })
end, "LPSignIn did not invoke the configured CLI for the selected server")
assert_args({ "login", "--server", server }, "LPSignIn arguments")
wait_for(function()
  for _, message in ipairs(notifications) do
    if message:find("signed in to " .. server, 1, true) then return true end
  end
  return false
end, "LPSignIn did not finish before the next login")

vim.fn.writefile({}, log)
vim.cmd("LPSignIn")
wait_for(function()
  return vim.deep_equal(lines(), { "login", "--server", public_server })
end, "bare LPSignIn did not target the public server")
assert_args({ "login", "--server", public_server }, "bare LPSignIn arguments")
wait_for(function()
  for _, message in ipairs(notifications) do
    if message:find("signed in to " .. public_server, 1, true) then return true end
  end
  return false
end, "bare LPSignIn did not finish before logout")

-- Explicit URLs are session-only; a sign-in must not create a Neovim server
-- preference (and must not rewrite one left by an older plugin release).
assert(vim.fn.readfile(server_state)[1] == "https://old.example",
  "LPSignIn must not create or rewrite a server preference")
vim.fn.writefile({}, log)
local before_cancel = #lines()
vim.fn.confirm = function() return 2 end
vim.cmd("LPSignOut")
vim.wait(100)
assert(#lines() == before_cancel, "cancelled LPSignOut must not invoke the CLI")

vim.fn.confirm = function() return 1 end
vim.cmd("LPSignOut")
wait_for(function()
  return vim.deep_equal(lines(), { "logout" })
end, "accepted LPSignOut did not invoke the configured CLI")
assert_args({ "logout" }, "LPSignOut arguments")

local buffer = require("librepaper.buffer")
local normalized
local replacement, normalize_reply
buffer.setup({
  root = root,
  request = function(method, params, reply)
    if method == "read" then
      reply({ text = "old\n", rev = 1 })
    elseif method == "edit" then
      assert(not normalize_reply, "expected one normalized edit")
      replacement = params.text
      normalize_reply = reply
    end
  end,
})
buffer.open({ id = "normalized", path = "normalized.tex" }, function(buf) normalized = buf end)
vim.api.nvim_buf_set_lines(normalized, 0, -1, false, { "old\r" })
wait_for(function()
  return vim.api.nvim_buf_get_lines(normalized, 0, -1, false)[1] == "old"
end, "a CR-only change must be normalized locally")
assert(not normalize_reply and not vim.bo[normalized].modified,
  "a CR-only change must not send an edit or leave the buffer modified")
vim.api.nvim_buf_set_lines(normalized, 0, -1, false, { "new\r" })
assert(replacement == "new", "the replacement must exclude the CR before the retained LF")
normalize_reply({ text = "new\n", rev = 2 })
assert(vim.deep_equal(vim.api.nvim_buf_get_lines(normalized, 0, -1, false), { "new" }),
  "the normalized edit must preserve a single line")

-- A transient rejection stops the current flush. A later explicit save
-- retries the same draft once without requiring another keystroke.
normalize_reply = nil
vim.api.nvim_buf_set_lines(normalized, 0, -1, false, { "retry" })
local first_error
buffer.flush(normalized, function(err) first_error = err end)
normalize_reply(nil, "temporarily unavailable")
wait_for(function() return first_error == "temporarily unavailable" end, "flush did not stop")
normalize_reply = nil
local retried = false
buffer.flush(normalized, function(err) assert(not err, err); retried = true end)
assert(replacement == "retry" and normalize_reply, "save did not retry the draft")
normalize_reply({ text = "retry\n", rev = 3 })
wait_for(function() return retried end, "explicit save did not complete")

-- A replaced file binding must leave the local draft recoverable and block
-- history requests while the edit is pending and after it fails.
local binding_error = "file binding changed. Copy your draft before reopening the file."
local edit_reply
local edits = 0
local history = 0
buffer.setup({
  root = root,
  request = function(method, _, reply)
    if method == "read" then
      reply({ text = "original\n", rev = 1 })
    elseif method == "edit" then
      edits = edits + 1
      edit_reply = reply
    elseif method == "undo" or method == "redo" then
      history = history + 1
    end
  end,
})
local managed
buffer.open({ id = "draft", path = "draft.tex" }, function(buf) managed = buf end)
assert(managed, "could not open the managed buffer")
vim.api.nvim_buf_set_lines(managed, 0, -1, false, { "local draft" })
local undo_error, flush_error
buffer.undo("draft", function(_, err) undo_error = err end)
assert(history == 0, "history must wait for the pending edit")
buffer.flush(managed, function(err) flush_error = err end)
edit_reply(nil, binding_error)
wait_for(function() return flush_error == binding_error and undo_error == binding_error end,
  "flush and undo must report the binding error")
assert(vim.deep_equal(vim.api.nvim_buf_get_lines(managed, 0, -1, false), { "local draft" }),
  "the local draft must survive a binding change")
vim.api.nvim_buf_set_lines(managed, 0, -1, false, { "updated local draft" })
buffer.undo("draft")
buffer.redo("draft")
local second_error
buffer.flush(managed, function(err) second_error = err end)
assert(second_error == binding_error and edits == 1 and history == 0,
  "a failed binding must block later edits, flush retries, and history requests")
assert(vim.bo[managed].modified, "the unsent draft must stay marked modified")

vim.fn.delete(root, "rf")
print("headless Neovim command regression passed")
vim.cmd("qa!")
