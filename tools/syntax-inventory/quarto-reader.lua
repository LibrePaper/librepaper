-- Parse a document with Quarto's own Markdown reader, outside a Quarto render.
-- Plain Pandoc reads ```{r} cells as inline code and shortcodes as text.
-- validate.mjs sets QUARTO_SHARE to the installation's share directory.
local share = os.getenv("QUARTO_SHARE")
package.path = share .. "/pandoc/datadir/?.lua;" .. share .. "/filters/?.lua;" .. package.path

-- Render parameters do not exist here, so every lookup gives its default.
function param(_, default) return default end

local readqmd = require("readqmd")

function Reader(inputs, opts)
  return readqmd.readqmd(tostring(inputs), opts)
end
