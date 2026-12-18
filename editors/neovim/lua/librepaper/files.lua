local M = {}

local buffer = require("librepaper.buffer")
local picker = nil
local actions = { add = true, rename = true, move = true, delete = true, duplicate = true }

local function project_files(list)
  local result = {}
  for _, item in ipairs(list or {}) do
    if item.kind ~= "asset" then result[#result + 1] = item end
  end
  table.sort(result, function(a, b) return (a.path or a.id) < (b.path or b.id) end)
  return result
end

local function current_file(list)
  local lp = require("librepaper")
  local id = lp.file()
  for _, item in ipairs(list or {}) do
    if item.id == id then return item end
  end
  local state = id and buffer.state(id)
  if state then return { id = id, path = state.path, kind = "text" } end
end

local function close_picker()
  if picker and vim.api.nvim_win_is_valid(picker.win) then vim.api.nvim_win_close(picker.win, true) end
  picker = nil
end

local function show_help()
  vim.notify("LibrePaper files: Enter open, a add, r rename, m move, d delete, y duplicate, q close, ? help")
end

local function show(list)
  close_picker()
  list = project_files(list)
  local buf = vim.api.nvim_create_buf(false, true)
  local lines = {}
  for _, item in ipairs(list) do lines[#lines + 1] = item.path or tostring(item.id) end
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  local width = 0
  for _, line in ipairs(lines) do width = math.max(width, vim.fn.strdisplaywidth(line)) end
  width = math.max(1, math.min(math.max(30, width + 4), 100, vim.o.columns - 4))
  local height = math.max(1, math.min(#lines, 18, vim.o.lines - 4))
  local win = vim.api.nvim_open_win(buf, true, {
    relative = "editor", row = math.floor((vim.o.lines - height) / 2) - 1,
    col = math.floor((vim.o.columns - width) / 2),
    width = width, height = height, style = "minimal", border = "rounded",
    title = " LibrePaper files · ? help ", title_pos = "center",
  })
  picker = { buf = buf, win = win, list = list }
  vim.bo[buf].bufhidden = "wipe"
  vim.bo[buf].modifiable = false
  local opts = { buffer = buf, silent = true, nowait = true }
  vim.keymap.set("n", "q", close_picker, opts)
  vim.keymap.set("n", "<Esc>", close_picker, opts)
  vim.keymap.set("n", "?", show_help, opts)
  vim.keymap.set("n", "<CR>", function()
    local item = picker.list[vim.api.nvim_win_get_cursor(0)[1]]
    close_picker()
    if item then buffer.open(item) end
  end, opts)
  for key, action in pairs({ a = "add", r = "rename", m = "move", d = "delete", y = "duplicate" }) do
    vim.keymap.set("n", key, function()
      local row = vim.api.nvim_win_get_cursor(0)[1]
      M.run(action, nil, picker.list, picker.list[row])
    end, opts)
  end
end

local function destination(action)
  local labels = { add = "New file path: ", rename = "New path: ", move = "Destination path: ", duplicate = "Duplicate path: " }
  local value = vim.fn.input(labels[action] or "Path: ")
  return value ~= "" and value or nil
end

function M.pick(list)
  show(list)
end

function M.run(action, path, list, selected)
  local lp = require("librepaper")
  if action == nil then return lp.files() end
  if not actions[action] then return vim.notify("LibrePaper: unknown file action " .. tostring(action), vim.log.levels.ERROR) end
  list = list or {}
  local item = selected or current_file(list)
  if action ~= "add" and not item then return vim.notify("LibrePaper: current buffer is not a project file", vim.log.levels.ERROR) end
  if action == "delete" then
    if vim.fn.confirm("Delete " .. (item.path or "file") .. "?", "&Delete\n&Cancel", 2) ~= 1 then return end
  elseif not path then
    path = destination(action)
    if not path then return end
  end
  lp.rpc("file", { action = action, file = item and item.id or nil, path = path }, function(result, err)
    if err then return vim.notify("LibrePaper: " .. tostring(err), vim.log.levels.ERROR) end
    if type(result) ~= "table" then return end
    local updated = type(result.files) == "table" and result.files or {}
    buffer.set_files(updated)
    if action == "add" and type(result.file) == "table" then
      close_picker()
      buffer.open(result.file)
    elseif picker then
      show(updated)
    end
  end)
end

return M
