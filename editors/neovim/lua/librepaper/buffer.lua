local M = {}

local buffers = {}
local files = {}
local root = nil
local request = nil
local status = nil

local function join_path(a, b)
  if vim.fs and vim.fs.joinpath then return vim.fs.joinpath(a, b) end
  return (a:gsub("/$", "") .. "/" .. b:gsub("^/", ""))
end

local function lines_for(text)
  local eol = text:sub(-1) == "\n"
  local body = eol and text:sub(1, -2) or text
  if body == "" then return { "" }, eol end
  local lines = {}
  local start = 1
  while true do
    local at = body:find("\n", start, true)
    if not at then
      lines[#lines + 1] = body:sub(start)
      break
    end
    lines[#lines + 1] = body:sub(start, at - 1)
    start = at + 1
  end
  return lines, eol
end

local function text_of(buf, eol)
  local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
  local text = table.concat(lines, "\n")
  if eol then text = text .. "\n" end
  return text
end

local function diff(old, new)
  local prefix = 0
  local limit = math.min(#old, #new)
  while prefix < limit and old:byte(prefix + 1) == new:byte(prefix + 1) do
    prefix = prefix + 1
  end
  local old_tail, new_tail = #old, #new
  while old_tail > prefix and new_tail > prefix and old:byte(old_tail) == new:byte(new_tail) do
    old_tail, new_tail = old_tail - 1, new_tail - 1
  end
  return prefix, old_tail, new:sub(prefix + 1, new_tail)
end

local function set_modified(buf, value)
  pcall(function() vim.bo[buf].modified = value end)
end

local function cursor_positions(buf)
  local positions = {}
  for _, win in ipairs(vim.api.nvim_list_wins()) do
    if vim.api.nvim_win_get_buf(win) == buf then
      positions[#positions + 1] = { win = win, pos = vim.api.nvim_win_get_cursor(win) }
    end
  end
  return positions
end

local function restore_cursors(positions, lines)
  for _, item in ipairs(positions) do
    if vim.api.nvim_win_is_valid(item.win) then
      local line = math.max(1, math.min(item.pos[1], #lines))
      local maxcol = #lines[line] or 0
      local col = math.min(item.pos[2], maxcol)
      pcall(vim.api.nvim_win_set_cursor, item.win, { line, col })
    end
  end
end

local function apply_text(state, text, revision)
  local buf = state.buf
  if not vim.api.nvim_buf_is_valid(buf) then return end
  local lines, eol = lines_for(text)
  local positions = cursor_positions(buf)
  state.applying = true
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  pcall(function() vim.bo[buf].eol = eol end)
  state.applying = false
  restore_cursors(positions, lines)
  set_modified(buf, false)
  state.text, state.eol, state.rev = text, eol, revision or state.rev
end

local function send_next(state)
  if state.sending or not state.queued then return end
  if not request then return end
  local desired = state.queued
  state.queued = nil
  local start, finish, replacement = diff(state.text, desired)
  if start == finish and replacement == "" then return end
  state.sending = true
  local sent_text, sent_rev = state.text, state.rev
  request("edit", {
    file = state.id,
    rev = sent_rev,
    start = start,
    ["end"] = finish,
    text = replacement,
  }, function(result, err)
    state.sending = false
    if err then
      -- Keep the edit in the queue. A reconnect or a later remote snapshot
      -- will provide the revision needed to retry it.
      state.queued = desired
      if status then status("error", err) end
      return
    end
    if type(result) ~= "table" then return end
    state.rev = tonumber(result.rev) or state.rev
    local authoritative = result.text or sent_text
    if state.queued then
      -- The user's newer edit stays in the native buffer. Rebase it on the
      -- authoritative snapshot returned for the edit that just completed.
      state.text = authoritative
      state.eol = authoritative:sub(-1) == "\n"
      send_next(state)
    else
      apply_text(state, authoritative, state.rev)
    end
    send_next(state)
  end)
end

local function on_lines(buf)
  local state = buffers[buf]
  if not state or state.applying or not vim.api.nvim_buf_is_valid(buf) then return end
  local current_eol = state.eol
  pcall(function() current_eol = vim.bo[buf].eol end)
  local new_text = text_of(buf, current_eol)
  if new_text == state.text then return end
  state.eol = current_eol
  state.queued = new_text
  send_next(state)
end

local function detach(buf)
  local state = buffers[buf]
  if state then state.detached = true end
  buffers[buf] = nil
end

local function attach(state)
  buffers[state.buf] = state
  vim.api.nvim_buf_attach(state.buf, false, {
    on_lines = on_lines,
    on_detach = function(buf) detach(buf) end,
  })
  vim.api.nvim_create_autocmd("BufWipeout", {
    buffer = state.buf,
    once = true,
    callback = function() detach(state.buf) end,
  })
end

function M.setup(opts)
  opts = opts or {}
  root, request, status = opts.root, opts.request, opts.status
end

function M.reset()
  buffers, files = {}, {}
  root = nil
end

function M.set_files(list)
  files = {}
  for _, item in ipairs(list or {}) do files[item.id] = item end
end

function M.file(buf)
  local state = buffers[buf]
  return state and state.id or nil
end

function M.state(file)
  for _, state in pairs(buffers) do
    if state.id == file then return state end
  end
end

function M.open(item, callback)
  if not item or item.kind == "asset" then
    if callback then callback(nil, "not a text file") end
    return
  end
  local existing = M.state(item.id)
  if existing and vim.api.nvim_buf_is_valid(existing.buf) then
    vim.api.nvim_set_current_buf(existing.buf)
    if callback then callback(existing.buf) end
    return existing.buf
  end
  if not request then
    if callback then callback(nil, "LibrePaper bridge is not running") end
    return
  end
  request("read", { file = item.id }, function(result, err)
    if err or type(result) ~= "table" then
      if callback then callback(nil, err or "could not read file") end
      return
    end
    local text = result.text or ""
    local path = item.path or tostring(item.id)
    local name = root and join_path(root, path) or path
    local buf = vim.api.nvim_create_buf(true, false)
    local state = {
      buf = buf,
      id = item.id,
      path = path,
      rev = tonumber(result.rev) or 0,
      text = text,
      eol = text:sub(-1) == "\n",
      applying = true,
    }
    local lines, eol = lines_for(text)
    state.eol = eol
    vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
    pcall(vim.api.nvim_buf_set_name, buf, name)
    pcall(function() vim.bo[buf].eol = eol end)
    pcall(vim.api.nvim_buf_call, buf, function() vim.cmd("filetype detect") end)
    state.applying = false
    set_modified(buf, false)
    attach(state)
    vim.api.nvim_set_current_buf(buf)
    if callback then callback(buf) end
  end)
end

function M.remote(file, text, revision)
  local state = M.state(file)
  if not state then return end
  revision = tonumber(revision) or state.rev
  if revision < state.rev then return end
  state.rev = revision
  if state.sending or state.queued then
    state.remote = { text = text, rev = revision }
    return
  end
  apply_text(state, text or "", revision)
end

function M.undo(file, callback)
  local state = M.state(file)
  if not state or not request then return end
  request("undo", { file = file }, function(result, err)
    if not err and result then apply_text(state, result.text or "", result.rev) end
    if callback then callback(result, err) end
  end)
end

function M.redo(file, callback)
  local state = M.state(file)
  if not state or not request then return end
  request("redo", { file = file }, function(result, err)
    if not err and result then apply_text(state, result.text or "", result.rev) end
    if callback then callback(result, err) end
  end)
end

return M
