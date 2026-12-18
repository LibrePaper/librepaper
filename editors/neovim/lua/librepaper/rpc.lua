local M = {}

local state = {
  job = nil,
  next_id = 0,
  pending = {},
  line = "",
  on_notification = nil,
  on_exit = nil,
}

local function encode(value)
  if vim.json and vim.json.encode then
    return vim.json.encode(value)
  end
  return vim.fn.json_encode(value)
end

local function decode(value)
  if vim.json and vim.json.decode then
    return vim.json.decode(value)
  end
  return vim.fn.json_decode(value)
end

local function finish(id, result, err)
  local pending = state.pending[id]
  if not pending then return end
  state.pending[id] = nil
  pending(result, err)
end

local function frame(value)
  local ok, message = pcall(decode, value)
  if not ok or type(message) ~= "table" then return end

  if message.id ~= nil then
    if message.error ~= nil then
      finish(message.id, nil, tostring(message.error))
    else
      finish(message.id, message.result, nil)
    end
  elseif message.method and state.on_notification then
    state.on_notification(message.method, message.params)
  end
end

local function stdout(_, data)
  if not data then return end
  for _, chunk in ipairs(data) do
    if chunk ~= "" then
      state.line = state.line .. chunk
      while true do
        local newline = state.line:find("\n", 1, true)
        if not newline then break end
        local line = state.line:sub(1, newline - 1):gsub("\r$", "")
        state.line = state.line:sub(newline + 1)
        if line ~= "" then frame(line) end
      end
    end
  end
end

local function exited(_, code, signal)
  local message = "bridge exited"
  if code and code ~= 0 then message = ("bridge exited (%d)"):format(code) end
  if signal and signal ~= 0 then message = ("bridge stopped (%d)"):format(signal) end
  for id, callback in pairs(state.pending) do
    state.pending[id] = nil
    callback(nil, message)
  end
  state.job = nil
  state.line = ""
  if state.on_exit then state.on_exit(message) end
end

function M.start(command, opts)
  if state.job and state.job > 0 then return true end
  opts = opts or {}
  state.on_notification = opts.on_notification
  state.on_exit = opts.on_exit
  state.line = ""

  local ok, job = pcall(vim.fn.jobstart, command, {
    stdin = "pipe",
    stdout = "pipe",
    stderr = "pipe",
    on_stdout = stdout,
    on_exit = exited,
  })
  if not ok or not job or job <= 0 then
    state.job = nil
    return nil, "could not start LibrePaper bridge"
  end
  state.job = job
  return true
end

function M.request(method, params, callback)
  if not state.job or state.job <= 0 then
    if callback then callback(nil, "LibrePaper bridge is not running") end
    return nil
  end
  state.next_id = state.next_id + 1
  local id = state.next_id
  state.pending[id] = callback or function() end
  local payload = encode({ id = id, method = method, params = params or {} }) .. "\n"
  local ok = pcall(vim.fn.chansend, state.job, payload)
  if not ok then
    finish(id, nil, "could not write to LibrePaper bridge")
    return nil
  end
  return id
end

function M.stop()
  if state.job and state.job > 0 then
    pcall(vim.fn.jobstop, state.job)
  end
  state.job = nil
  state.line = ""
  for id, callback in pairs(state.pending) do
    state.pending[id] = nil
    callback(nil, "LibrePaper bridge disconnected")
  end
end

function M.running()
  return state.job ~= nil and state.job > 0
end

return M
