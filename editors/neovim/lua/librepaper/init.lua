local rpc = require("librepaper.rpc")
local buffer = require("librepaper.buffer")

local M = {}
local configured = false
local options = {}
local project_state = nil
local active_server = nil
local files_cache = {}
local current_status = "offline"
local ui
local server_loaded = false
local configured_server = nil
local login_job = nil
local commands_installed = false

local function show_error(message)
  if not message then return end
  if vim.notify then
    local level = vim.log and vim.log.levels and vim.log.levels.ERROR or 4
    vim.notify(tostring(message), level)
  end
end

local function show_info(message)
  if not message then return end
  if vim.notify then
    local level = vim.log and vim.log.levels and vim.log.levels.INFO or 2
    vim.notify("LibrePaper: " .. tostring(message), level)
  else
    print("LibrePaper: " .. tostring(message))
  end
end

local function trim(value)
  return tostring(value or ""):gsub("^%s+", ""):gsub("%s+$", "")
end

local function validate_server(value)
  local raw = trim(value)
  local scheme, authority = raw:match("^(https)://([^/?#]+)/?$")
  if not scheme then scheme, authority = raw:match("^(http)://([^/?#]+)/?$") end
  if not scheme or not authority or authority:find("@", 1, true) or authority:find("%s") then
    return nil, "server must be an HTTP(S) origin, such as https://librepaper.example.org"
  end
  return scheme:lower() .. "://" .. authority
end

local function server_state_path()
  return vim.fn.stdpath("state") .. "/librepaper/server"
end

local function load_server()
  if server_loaded then return configured_server end
  server_loaded = true
  local ok, lines = pcall(vim.fn.readfile, server_state_path())
  if ok and type(lines) == "table" and lines[1] then
    configured_server = validate_server(lines[1])
  end
  if not configured_server then
    configured_server = validate_server(options.server or vim.env.LIBREPAPER_SERVER)
  end
  return configured_server
end

local function current_server()
  return load_server()
end

local function set_server(value)
  local origin, err = validate_server(value)
  if not origin then return nil, err end
  local path = server_state_path()
  local directory = vim.fn.fnamemodify(path, ":h")
  if vim.fn.mkdir(directory, "p") ~= 1 and vim.fn.isdirectory(directory) ~= 1 then
    return nil, "could not create Neovim state directory"
  end
  local ok, write_err = pcall(vim.fn.writefile, { origin }, path)
  if not ok then return nil, tostring(write_err) end
  server_loaded = true
  configured_server = origin
  return origin
end

local function open_external(url)
  if vim.ui and vim.ui.open then
    local ok, err = pcall(vim.ui.open, url)
    if ok and err ~= false then return true end
  end
  local ok = pcall(vim.fn.jobstart, { "xdg-open", url }, { detach = true })
  return ok
end

local function server_from_url(value)
  local origin = tostring(value or ""):match("^(https://[^/]+)")
    or tostring(value or ""):match("^(http://[^/]+)")
  return origin and validate_server(origin) or nil
end

local function cli_command()
  if type(options.cli) == "table" then
    local command = {}
    for _, part in ipairs(options.cli) do command[#command + 1] = part end
    return command
  end
  if options.cli then return { options.cli } end

  local on_path = vim.fn.exepath("librepaper")
  if on_path and on_path ~= "" then return { on_path } end
  if vim.fn.has("mac") == 1 or vim.fn.has("macunix") == 1 then
    local applications = vim.fn.expand("~/Applications/LibrePaper.app/Contents/MacOS/librepaper")
    if vim.fn.executable(applications) == 1 then return { applications } end
    local system = "/Applications/LibrePaper.app/Contents/MacOS/librepaper"
    if vim.fn.executable(system) == 1 then return { system } end
  end
  return nil, "LibrePaper CLI not found; install librepaper or set setup({ cli = ... })"
end

local function resolved_cli()
  local command, err = cli_command()
  if err then return nil, err end
  if #command == 0 or not command[1] or command[1] == "" then
    return nil, "LibrePaper CLI is empty; set setup({ cli = ... })"
  end
  if vim.fn.executable(command[1]) ~= 1 then
    return nil, "LibrePaper CLI is missing or not executable: " .. tostring(command[1])
  end
  return command
end

local function login_output(stream, data, browser_opened)
  stream.buffer = stream.buffer or ""
  for index, chunk in ipairs(data or {}) do
    stream.buffer = stream.buffer .. tostring(chunk or "")
    if chunk == "" or index < #(data or {}) then
      local line = stream.buffer:gsub("\r", "")
      stream.buffer = ""
      if line ~= "" and line:gsub("%.", "") ~= "" then
        vim.schedule(function() show_info(line) end)
        if not browser_opened.value then
          local url = line:match("^%s+Open%s+(https://[^%s%]%),;]+)")
            or line:match("^%s+Open%s+(http://[^%s%]%),;]+)")
          if url then
            browser_opened.value = true
            vim.schedule(function() open_external(url) end)
          end
        end
      end
    end
  end
end

local function notify(method, params)
  if method == "status" then
    current_status = params and params.state or current_status
    if current_status == "error" then show_error(params.message) end
    if ui and ui.notify then ui.notify(method, params) end
  elseif method == "changed" then
    if params and params.file then buffer.remote(params.file, params.text or "", params.rev) end
  elseif method == "files" or method == "filesChanged" then
    local files = nil
    if type(params) == "table" and type(params.files) == "table" then files = params.files end
    if type(params) == "table" and type(params.items) == "table" then files = params.items end
    if not files and type(params) == "table" and #params > 0 then files = params end
    if type(files) == "table" then
      files_cache = files
      buffer.set_files(files_cache)
    end
    if ui and ui.notify then ui.notify(method, params) end
  elseif ui and ui.notify then
    ui.notify(method, params)
  end
end

local function disconnected(message)
  project_state = nil
  active_server = nil
  files_cache = {}
  current_status = "offline"
  buffer.reset()
  if ui and ui.notify then ui.notify("status", { state = "offline", message = message }) end
end

local function modified_project_buffers()
  for _, bufnr in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_valid(bufnr) and buffer.file(bufnr) then
      local modified = false
      pcall(function() modified = vim.bo[bufnr].modified end)
      if modified then return true end
    end
  end
  return false
end

local function confirm_project_disconnect(action)
  if not modified_project_buffers() then return true end
  local answer = vim.fn.confirm(
    "LibrePaper has modified project buffers. " .. action .. " will preserve them locally.",
    "&Continue\n&Cancel",
    2
  )
  return answer == 1
end

local function disconnect_bridge()
  rpc.close()
  disconnected("disconnected")
end

local function command_default()
  local command, err = resolved_cli()
  if not command then return nil, err end
  command[#command + 1] = "bridge"
  return command
end

local function ensure_started()
  if rpc.running() then return true end
  local command, command_err
  if options.cmd then
    command = options.cmd
  else
    command, command_err = command_default()
  end
  if not command then
    current_status = "error"
    if ui and ui.notify then ui.notify("status", { state = "error", message = command_err }) end
    show_error(command_err)
    return nil, command_err
  end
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
  params = params or {}
  if (method == "list" or method == "open") and params.server == nil then
    params = vim.tbl_extend("force", { server = current_server() }, params)
  end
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
  require("librepaper.files").pick(files_cache)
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
      if opts.server then
        server_loaded = false
        configured_server = nil
      end
    end
    return M
  end
  configured = true
  options = opts or {}
  server_loaded = false
  local ok, loaded = pcall(require, "librepaper.ui")
  if ok then
    ui = loaded
    ui.setup()
  end
  buffer.setup({ request = request, on_write = save_buffer, status = function(kind, message)
    current_status = kind
    if ui and ui.notify then ui.notify("status", { state = kind, message = message }) end
  end })
  M._install_commands()
  return M
end

function M.open(slug, callback)
  M.setup()
  local target_server = current_server()
  local ok, err = ensure_started()
  if not ok then if callback then callback(nil, err) end; return end
  if project_state and not slug then
    if callback then callback(project_state) end
    return
  end
  if project_state and project_state.slug == slug
      and (not target_server or not active_server or target_server == active_server) then
    if callback then callback(project_state) end
    return
  end
  if project_state and slug and project_state.slug
      and (project_state.slug ~= slug or (target_server and active_server and target_server ~= active_server)) then
    if not confirm_project_disconnect("Switching servers/projects") then
      local message = "kept the current LibrePaper project open"
      show_error(message)
      if callback then callback(nil, message) end
      return
    end
    buffer.reset()
    project_state = nil
    active_server = nil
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
    active_server = target_server or project_state.server or server_from_url(project_state.url)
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

function M.server()
  return current_server()
end

function M.set_server(value)
  local origin, err = set_server(value)
  if not origin then
    show_error(err)
    return nil, err
  end
  print("LibrePaper server: " .. origin)
  return origin
end

function M.login()
  M.setup()
  if login_job and login_job > 0 then
    show_error("a LibrePaper login is already in progress")
    return
  end
  local server = current_server()
  if not server then
    show_error("set a server first with :LPSignIn https://librepaper.example.org")
    return
  end
  local browser_opened = { value = false }
  local browser_streams = { stdout = {}, stderr = {} }
  local command, command_err = resolved_cli()
  if not command then show_error(command_err); return end
  command[#command + 1] = "login"
  command[#command + 1] = "--server"
  command[#command + 1] = server
  local ok, job = pcall(vim.fn.jobstart, command, {
    stdin = "null",
    stdout = "pipe",
    stderr = "pipe",
    on_stdout = function(_, data) login_output(browser_streams.stdout, data, browser_opened) end,
    on_stderr = function(_, data) login_output(browser_streams.stderr, data, browser_opened) end,
    on_exit = function(_, code)
      login_job = nil
      vim.schedule(function()
        if code == 0 then
          show_info("signed in to " .. server)
          if current_server() == server then choose_project()
          else show_info("server selection changed; run :LPProject to choose a project") end
        else
          show_error("librepaper login failed (exit " .. tostring(code) .. ")")
        end
      end)
    end,
  })
  if not ok or not job or job <= 0 then
    show_error("could not start librepaper login")
    return
  end
  login_job = job
  show_info("starting sign-in for " .. server)
end

function M.logout()
  M.setup()
  local answer = vim.fn.confirm(
    "LibrePaper logout signs out of every cached CLI server. Continue?",
    "&Logout\n&Cancel",
    2
  )
  if answer ~= 1 then return end
  if not confirm_project_disconnect("Logging out") then return end
  local command, command_err = resolved_cli()
  if not command then show_error(command_err); return end
  disconnect_bridge()
  command[#command + 1] = "logout"
  local logout_streams = { stdout = {}, stderr = {} }
  local no_browser = { value = true }
  local ok, job = pcall(vim.fn.jobstart, command, {
    stdin = "null",
    stdout = "pipe",
    stderr = "pipe",
    on_stdout = function(_, data) login_output(logout_streams.stdout, data, no_browser) end,
    on_stderr = function(_, data) login_output(logout_streams.stderr, data, no_browser) end,
    on_exit = function(_, code)
      vim.schedule(function()
        if code == 0 then show_info("signed out of cached CLI servers")
        else show_error("librepaper logout failed (exit " .. tostring(code) .. ")") end
      end)
    end,
  })
  if not ok or not job or job <= 0 then show_error("could not start librepaper logout") end
end

function M.project()
  return project_state
end

function M.disconnect()
  if not confirm_project_disconnect("Disconnecting") then return false end
  disconnect_bridge()
  return true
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
  if commands_installed then return end
  commands_installed = true
  local project_actions = { "open", "status", "disconnect", "people", "follow", "history", "checkpoint" }
  local file_actions = { "add", "rename", "move", "delete", "duplicate" }
  local function complete_from(values, arglead)
    local matches = {}
    for _, value in ipairs(values) do
      if value:sub(1, #arglead) == arglead then matches[#matches + 1] = value end
    end
    return matches
  end
  local function action_completion(values)
    return function(arglead, cmdline, cursorpos)
      local before_cursor = cmdline:sub(1, cursorpos)
      if before_cursor:match("%S+%s+%S+%s") then return {} end
      return complete_from(values, arglead)
    end
  end
  vim.api.nvim_create_user_command("LPProject", function(opts)
    local action = opts.fargs[1]
    local argument = #opts.fargs > 1 and table.concat(opts.fargs, " ", 2) or nil
    if not action or action == "" then return choose_project() end
    if action == "open" then
      if not argument or argument == "" then return choose_project() end
      return M.open(argument, function(_, open_err)
        if not open_err then M.files() else show_error(open_err) end
      end)
    elseif action == "status" then
      return print(M.status())
    elseif action == "disconnect" then
      return M.disconnect()
    elseif action == "people" then
      return ui and ui.people_picker and ui.people_picker()
    elseif action == "follow" then
      return ui and ui.follow and ui.follow(argument)
    elseif action == "history" then
      return ui and ui.history and ui.history()
    elseif action == "checkpoint" then
      return ui and ui.checkpoint and ui.checkpoint()
    end
    show_error("unknown LPProject action: " .. action)
  end, {
    nargs = "*",
    complete = action_completion(project_actions),
  })
  vim.api.nvim_create_user_command("LPFile", function(opts)
    local action = opts.fargs[1]
    local path = #opts.fargs > 1 and table.concat(opts.fargs, " ", 2) or nil
    require("librepaper.files").run(action, path)
  end, {
    nargs = "*",
    complete = action_completion(file_actions),
  })
  vim.api.nvim_create_user_command("LPSignIn", function(opts)
    local server = trim(opts.args)
    if server ~= "" then
      local origin, err = M.set_server(server)
      if not origin then return show_error(err) end
    elseif not current_server() then
      if not vim.ui or not vim.ui.input then return show_error("a server is required") end
      return vim.ui.input({ prompt = "LibrePaper server: " }, function(value)
        if not value or trim(value) == "" then return end
        local origin, err = M.set_server(value)
        if not origin then return show_error(err) end
        M.login()
      end)
    end
    M.login()
  end, { nargs = "?" })
  vim.api.nvim_create_user_command("LPSignOut", function() M.logout() end, {})
  vim.api.nvim_create_user_command("LPPreview", function() M.preview() end, {})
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
