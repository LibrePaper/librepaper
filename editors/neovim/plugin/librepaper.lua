if vim.g.loaded_librepaper then return end
vim.g.loaded_librepaper = 1

local librepaper = require("librepaper")
librepaper.setup()
pcall(function() require("librepaper.ui").setup() end)
librepaper._install_commands()
