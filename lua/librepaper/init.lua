-- Keep the repository root directly usable as a Neovim package.  The
-- implementation lives with the other editor assets; adding that runtime
-- directory here also makes its sibling modules available to require().
local source = debug.getinfo(1, "S").source:sub(2)
local root = vim.fn.fnamemodify(source, ":h:h:h")
local runtime = root .. "/editors/neovim"

if vim.fn.isdirectory(runtime) ~= 1 then
  error("LibrePaper Neovim runtime is missing: " .. runtime)
end

vim.opt.rtp:prepend(runtime)
return dofile(runtime .. "/lua/librepaper/init.lua")
