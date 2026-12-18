local rpc = require("librepaper.rpc")
local buffer = require("librepaper.buffer")

local M = {}
local configured = false
local options = {}
local project_state = nil
local files_cache = {}
local current_status = "offline"
local ui

local function show_error(message)
  if not message then return end
  if vim.notify then
    local level = vim.log and vim.log.levels and vim.log.levels.ERROR or 4
    vim.notify(tostring(message), level)
  end
end

local function notify(method, params)
  if method == "status" then
    current_status = params and params.state or current_status
    if current_status == "error" then show_error(params.message) end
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
  files_cache = {}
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
    show_error(err)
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
    if file.kind == "text" then choices[#choices + 1] = file end
  end
  vim.ui.select(choices, {
    prompt = "LibrePaper files",
    format_item = function(item) return item.path or tostring(item.id) end,
  }, function(choice)
    if choice then buffer.open(choice) end
  end)
end

local function choose_project()
  request("list", {}, function(result, err)
    if err or type(result) ~= "table" then
      if ui and ui.notify then ui.notify("status", { state = "error", message = err }) end
      show_error(err or "could not list LibrePaper projects")
      return
    end
    if not vim.ui or not vim.ui.select then return end
    vim.ui.select(result, {
      prompt = "LibrePaper projects",
      format_item = function(item) return item.title or item.slug end,
    }, function(choice)
      if choice then
        M.open(choice.slug, function(_, open_err)
          if not open_err then M.files() else show_error(open_err) end
        end)
      end
    end)
  end)
end

local function save_buffer(buf)
  local finished, failure = false, nil
  buffer.flush(buf, function(err) failure = err; finished = true end)
  vim.wait(5000, function() return finished end, 10)
  if not finished then return show_error("timed out waiting for LibrePaper edits") end
  if failure then return show_error(failure) end
  finished, failure = false, nil
  request("save", {}, function(_, err) failure = err; finished = true end)
  vim.wait(5000, function() return finished end, 10)
  if not finished then show_error("timed out saving LibrePaper project")
  elseif failure then show_error(failure)
  else pcall(function() vim.bo[buf].modified = false end) end
end

function M.setup(opts)
  if configured then
    if opts and not rpc.running() then
      for key, value in pairs(opts) do options[key] = value end
    end
    return M
  end
  configured = true
  options = opts or {}
  local ok, loaded = pcall(require, "librepaper.ui")
  if ok then ui = loaded end
  buffer.setup({ request = request, on_write = save_buffer, status = function(kind, message)
    current_status = kind
    if ui and ui.notify then ui.notify("status", { state = kind, message = message }) end
  end })
  return M
end

function M.open(slug, callback)
  M.setup()
  local ok, err = ensure_started()
  if not ok then if callback then callback(nil, err) end; return end
  if project_state and (not slug or project_state.slug == slug) then
    if callback then callback(project_state) end
    return
  end
  if project_state and slug and project_state.slug and project_state.slug ~= slug then
    buffer.reset()
    project_state = nil
    request("close", {}, function() M.open(slug, callback) end)
    return
  end
  current_status = "pending"
  request("open", { slug = slug }, function(result, request_err)
    if request_err then
      current_status = "error"
      if ui and ui.notify then ui.notify("status", { state = "error", message = request_err }) end
      show_error(request_err)
      if callback then callback(nil, request_err) end
      return
    end
    if type(result) ~= "table" then
      current_status = "error"
      local message = "LibrePaper returned no project"
      if ui and ui.notify then ui.notify("status", { state = "error", message = message }) end
      show_error(message)
      if callback then callback(nil, message) end
      return
    end
    project_state = result or {}
    buffer.setup({
      root = project_state.root,
      request = request,
      on_write = save_buffer,
      status = function(kind, message)
        current_status = kind
        if ui and ui.notify then ui.notify("status", { state = kind, message = message }) end
        if kind == "error" then show_error(message) end
      end,
    })
    if callback then callback(project_state) end
  end)
end

function M.files(callback)
  M.setup()
  request("files", {}, function(result, err)
    if err then show_error(err) end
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
  if not state then
    local function open_from_list(list)
      for _, item in ipairs(list or {}) do
        if item.id == file_id then
          buffer.open(item, function(buf, open_err)
            if not open_err then M.jump(file_id, byte_offset) end
          end)
          return
        end
      end
    end
    if #files_cache > 0 then open_from_list(files_cache)
    else request("files", {}, function(result, err)
      if not err then files_cache = result or {}; buffer.set_files(files_cache); open_from_list(files_cache) end
    end) end
    return true
  end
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
  rpc.close()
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
    if opts.args == "" then
      choose_project()
    else
      M.open(opts.args, function(_, open_err)
        if not open_err then M.files() else show_error(open_err) end
      end)
    end
  end, { nargs = "?" })
  vim.api.nvim_create_user_command("LPFiles", function() M.files() end, {})
  vim.api.nvim_create_user_command("LPDisconnect", function() M.disconnect() end, {})
  vim.api.nvim_create_user_command("LPPreview", function() M.preview() end, {})
  vim.api.nvim_create_user_command("LPStatus", function() print(M.status()) end, {})
  vim.api.nvim_create_autocmd("VimLeavePre", {
    callback = function() if rpc.running() then rpc.close() end end,
  })
  vim.api.nvim_create_autocmd("BufReadPost", {
    callback = function(event)
      if not project_state or not project_state.root then return end
      local name = vim.api.nvim_buf_get_name(event.buf)
      local root = project_state.root:gsub("/$", "")
      local prefix = root .. "/"
      if name:sub(1, #prefix) ~= prefix then return end
      local relative = name:sub(#prefix + 1)
      local function adopt(list)
        for _, item in ipairs(list or {}) do
          if item.path == relative then
            buffer.adopt(event.buf, item)
            return
          end
        end
      end
      if #files_cache > 0 then adopt(files_cache)
      else request("files", {}, function(result, err)
        if not err then files_cache = result or {}; buffer.set_files(files_cache); adopt(files_cache) end
      end) end
    end,
  })
end

return M
