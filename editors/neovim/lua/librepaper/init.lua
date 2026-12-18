local rpc = require("librepaper.rpc")
local buffer = require("librepaper.buffer")

local M = {}
local configured = false
local options = {}
local project_state = nil
local files_cache = {}
local current_status = "offline"
local ui

local function notify(method, params)
  if method == "status" then
    current_status = params and params.state or current_status
    if ui and ui.notify then ui.notify(method, params) end
  elseif method == "changed" then
    if params and params.file then buffer.remote(params.file, params.text or "", params.rev) end
  elseif method == "filesChanged" then
    files_cache = {}
  elseif ui and ui.notify then
    ui.notify(method, params)
  end
end

local function disconnected(message)
  project_state = nil
  current_status = "offline"
  buffer.reset()
  if ui and ui.notify then ui.notify("status", { state = "offline", message = message }) end
end

local function command_default()
  local source = debug.getinfo(1, "S").source:sub(2)
  local root = vim.fn.fnamemodify(source, ":h:h:h:h:h")
  return { "bun", root .. "/web/editors/bridge.mjs" }
end

local function ensure_started()
  if rpc.running() then return true end
  local command = options.cmd or command_default()
  local ok, err = rpc.start(command, { on_notification = notify, on_exit = disconnected })
  if not ok then
    current_status = "error"
    if ui and ui.notify then ui.notify("status", { state = "error", message = err }) end
    return nil, err
  end
  return true
end

local function request(method, params, callback)
  local ok, err = ensure_started()
  if not ok then
    if callback then callback(nil, err) end
    return nil
  end
  return rpc.request(method, params, callback)
end

local function display_files(list)
  files_cache = list or {}
  buffer.set_files(files_cache)
  if #files_cache == 0 then return end
  if not vim.ui or not vim.ui.select then return end
  local choices = {}
  for _, file in ipairs(files_cache) do
    choices[#choices + 1] = file
  end
  vim.ui.select(choices, {
    prompt = "LibrePaper files",
    format_item = function(item) return item.path or tostring(item.id) end,
  }, function(choice)
    if choice then buffer.open(choice) end
  end)
end

function M.setup(opts)
  if configured then return M end
  configured = true
  options = opts or {}
  local ok, loaded = pcall(require, "librepaper.ui")
  if ok then ui = loaded end
  buffer.setup({ request = request, status = function(kind, message)
    current_status = kind
    if ui and ui.notify then ui.notify("status", { state = kind, message = message }) end
  end })
  return M
end

function M.open(slug, callback)
  M.setup()
  local ok, err = ensure_started()
  if not ok then if callback then callback(nil, err) end; return end
  current_status = "pending"
  request("open", { slug = slug }, function(result, request_err)
    if request_err then
      current_status = "error"
      if callback then callback(nil, request_err) end
      return
    end
    project_state = result or {}
    buffer.setup({
      root = project_state.root,
      request = request,
      status = function(kind, message)
        current_status = kind
        if ui and ui.notify then ui.notify("status", { state = kind, message = message }) end
      end,
    })
    current_status = "synced"
    if callback then callback(project_state) end
  end)
end

function M.files(callback)
  M.setup()
  request("files", {}, function(result, err)
    if not err and type(result) == "table" then
      display_files(result)
    end
    if callback then callback(result, err) end
  end)
end

function M.rpc(method, params, callback)
  M.setup()
  return request(method, params or {}, callback)
end

function M.file(bufnr)
  return buffer.file(bufnr or vim.api.nvim_get_current_buf())
end

function M.jump(file_id, byte_offset)
  local state = buffer.state(file_id)
  if not state then return nil, "file is not open" end
  vim.api.nvim_set_current_buf(state.buf)
  local text = state.text or ""
  local offset = math.max(0, math.min(tonumber(byte_offset) or 0, #text))
  local before = text:sub(1, offset)
  local line = 1
  for _ in before:gmatch("\n") do line = line + 1 end
  local last = before:match(".*\n(.*)$") or before
  pcall(vim.api.nvim_win_set_cursor, 0, { line, #last })
  return true
end

function M.status()
  return current_status
end

function M.project()
  return project_state
end

function M.disconnect()
  rpc.stop()
  disconnected("disconnected")
end

function M.preview()
  if not project_state or not project_state.url then return nil, "no project is open" end
  if vim.ui and vim.ui.open then
    vim.ui.open(project_state.url)
  else
    vim.fn.jobstart({ "xdg-open", project_state.url }, { detach = true })
  end
  return project_state.url
end

function M._install_commands()
  vim.api.nvim_create_user_command("LP", function(opts)
    M.open(opts.args ~= "" and opts.args or nil, function() M.files() end)
  end, { nargs = "?" })
  vim.api.nvim_create_user_command("LPFiles", function() M.files() end, {})
  vim.api.nvim_create_user_command("LPDisconnect", function() M.disconnect() end, {})
  vim.api.nvim_create_user_command("LPPreview", function() M.preview() end, {})
  vim.api.nvim_create_user_command("LPStatus", function() print(M.status()) end, {})
end

return M
