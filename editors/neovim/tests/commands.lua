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

local function has_completion(command, expected)
  local values = vim.fn.getcompletion(command, "cmdline")
  for _, value in ipairs(values) do
    if value == expected then return true end
  end
  return false
end

local command_names = {}
for name in pairs(vim.api.nvim_get_commands({ builtin = false })) do
  if name:match("^LP") then command_names[#command_names + 1] = name end
end
table.sort(command_names)
assert(vim.deep_equal(command_names, {
  "LPComment", "LPFile", "LPPreview", "LPProject", "LPSignIn", "LPSignOut",
}), "the plugin must expose exactly the six LP commands: " .. vim.inspect(command_names))

assert(has_completion("LPProject ", "open"), "LPProject completion must include open")
assert(has_completion("LPProject ", "history"), "LPProject completion must include history")
assert(has_completion("LPFile ", "rename"), "LPFile completion must include rename")
assert(has_completion("LPComment ", "reopen"), "LPComment completion must include reopen")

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

-- Disconnect only tears down the bridge. It must not be an alias for the
-- account-wide CLI logout command (and remains safe when no bridge ran).
local before_disconnect = #lines()
vim.cmd("LPProject disconnect")
vim.wait(100)
assert(#lines() == before_disconnect, "LPProject disconnect must not invoke the CLI logout")

vim.fn.delete(root, "rf")
print("headless Neovim command regression passed")
vim.cmd("qa!")
