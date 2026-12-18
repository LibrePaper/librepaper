if vim.g.loaded_librepaper then return end
vim.g.loaded_librepaper = 1

require("librepaper").setup()
