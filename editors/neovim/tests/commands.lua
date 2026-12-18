-- Headless regression coverage for the Neovim connection commands. The login
-- command talks to a stand-in executable, so this never opens device approval
-- or touches the user's real token cache.
local runtime = vim.env.LIBREPAPER_NVIM_RUNTIME
assert(runtime and runtime ~= "", "LIBREPAPER_NVIM_RUNTIME is required")
vim.opt.rtp:prepend(runtime)
vim.cmd("runtime plugin/librepaper.lua")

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

-- Keep the bridge stub separate from the CLI recorder. An accidental picker
-- refresh cannot start a real Bun process or append fake bridge frames to the
-- CLI log used for the exact argument assertions below.
lp.setup({ cli = { cli }, cmd = { "/bin/true" } })

local server = "https://example.test"
vim.cmd("LPServer " .. server)
vim.cmd("LPLogin")
wait_for(function()
  return vim.deep_equal(lines(), { "login", "--server", server })
end, "LPLogin did not invoke the configured CLI for the selected server")
assert_args({ "login", "--server", server }, "LPLogin arguments")

local before_cancel = #lines()
vim.fn.confirm = function() return 2 end
vim.cmd("LPLogout")
vim.wait(100)
assert(#lines() == before_cancel, "cancelled LPLogout must not invoke the CLI")

vim.fn.confirm = function() return 1 end
vim.cmd("LPLogout")
wait_for(function()
  return vim.deep_equal(lines(), { "login", "--server", server, "logout" })
end, "accepted LPLogout did not invoke the configured CLI")
assert_args({ "login", "--server", server, "logout" }, "LPLogout arguments")

-- Disconnect only tears down the bridge. It must not be an alias for the
-- account-wide CLI logout command (and remains safe when no bridge ran).
local before_disconnect = #lines()
vim.cmd("LPDisconnect")
vim.wait(100)
assert(#lines() == before_disconnect, "LPDisconnect must not invoke the CLI logout")

vim.fn.delete(root, "rf")
print("headless Neovim command regression passed")
vim.cmd("qa!")
