-- Headless acceptance harness. The JavaScript deployment test supplies the
-- server, slug and token; this file deliberately uses the public plugin API
-- instead of reaching into the bridge process.
local runtime = vim.env.LIBREPAPER_NVIM_RUNTIME
assert(runtime and runtime ~= "", "LIBREPAPER_NVIM_RUNTIME is required")
vim.opt.rtp:prepend(runtime)
vim.cmd("runtime plugin/librepaper.lua")

local lp = require("librepaper")
-- LPFiles uses the normal Neovim picker. Keep the acceptance run headless
-- while still exercising that public command and the values it presents.
vim.ui.select = function(items, _, on_choice)
  on_choice(items and items[1])
end
lp.setup({
  cmd = { vim.env.LIBREPAPER_BUN or "bun", vim.env.LIBREPAPER_BRIDGE },
})

local unrelated = vim.fn.tempname()
local handle = assert(io.open(unrelated, "w"))
handle:write("ordinary Neovim file\n")
handle:close()
local read_handle = assert(io.open(unrelated, "r"))
assert(read_handle:read("*a") == "ordinary Neovim file\n")
read_handle:close()
assert(os.remove(unrelated))

vim.cmd("LP " .. vim.env.LIBREPAPER_NEVIM_SLUG)

local function wait_for(predicate, message)
  assert(vim.wait(30000, predicate, 50), message)
end

local entries
lp.rpc("files", {}, function(result, err)
  assert(not err, err)
  entries = result
end)
wait_for(function() return lp.project() ~= nil and entries and #entries > 0 end, "Neovim did not open the project")
local entry = entries[1]
assert(entry and entry.kind == "text", "Neovim did not list a text file")

local buffer
wait_for(function()
  for _, candidate in ipairs(vim.api.nvim_list_bufs()) do
    if lp.file(candidate) == entry.id then
      buffer = candidate
      return true
    end
  end
  return false
end, "Neovim did not create a project buffer")

vim.api.nvim_buf_set_lines(buffer, 0, -1, false, {
  "# Bridge acceptance",
  "",
  "The source was changed from headless Neovim.",
})

local observed = false
lp.rpc("read", { file = entry.id }, function(result, err)
  assert(not err, err)
  observed = result and result.text and result.text:find("headless Neovim", 1, true) ~= nil
end)
wait_for(function() return observed end, "Neovim buffer edit did not reach the bridge")
assert(lp.status() ~= "error", "Neovim bridge entered an error state")
print("headless Neovim bridge acceptance passed")
vim.cmd("qa!")
