local M = {}

local buffers = {}
local files = {}
local root = nil
local request = nil
local status = nil
local on_write = nil
local write_autocmds = {}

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

local function byte_position(text, offset)
  local before = text:sub(1, offset)
  local row, last, at = 0, 0, 1
  while true do
    local newline = before:find("\n", at, true)
    if not newline then break end
    row, last, at = row + 1, newline, newline + 1
  end
  return row, #before - last
end

local function replacement_lines(text)
  if text == "" then return { "" } end
  local result, start = {}, 1
  while true do
    local at = text:find("\n", start, true)
    if not at then
      result[#result + 1] = text:sub(start)
      break
    end
    result[#result + 1] = text:sub(start, at - 1)
    start = at + 1
    if start > #text then
      result[#result + 1] = ""
      break
    end
  end
  return result
end

local function diff(old, new)
  local prefix = 0
  local limit = math.min(#old, #new)
  while prefix < limit and old:byte(prefix + 1) == new:byte(prefix + 1) do
    prefix = prefix + 1
  end
  local function continuation(byte)
    return byte and byte >= 0x80 and byte <= 0xbf
  end
  while prefix > 0 and (continuation(old:byte(prefix + 1)) or continuation(new:byte(prefix + 1))) do
    prefix = prefix - 1
  end
  local old_tail, new_tail = #old, #new
  while old_tail > prefix and new_tail > prefix and old:byte(old_tail) == new:byte(new_tail) do
    old_tail, new_tail = old_tail - 1, new_tail - 1
  end
  while old_tail < #old and continuation(old:byte(old_tail + 1)) do
    old_tail = old_tail + 1
    if new_tail < #new then new_tail = new_tail + 1 end
  end
  while new_tail < #new and continuation(new:byte(new_tail + 1)) do
    new_tail = new_tail + 1
    if old_tail < #old then old_tail = old_tail + 1 end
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

local function set_buffer_text(state, text)
  local buf = state.buf
  if not vim.api.nvim_buf_is_valid(buf) then return end
  local current_eol = state.eol
  pcall(function() current_eol = vim.bo[buf].eol end)
  local old_full = text_of(buf, current_eol)
  if old_full == text then
    pcall(function() vim.bo[buf].eol = text:sub(-1) == "\n" end)
    return
  end
  local old = old_full:sub(-1) == "\n" and old_full:sub(1, -2) or old_full
  local new = text:sub(-1) == "\n" and text:sub(1, -2) or text
  local start, finish, replacement = diff(old, new)
  local lines, eol = lines_for(text)
  local positions = cursor_positions(buf)
  state.applying = true
  if vim.api.nvim_buf_set_text then
    local start_row, start_col = byte_position(old, start)
    local end_row, end_col = byte_position(old, finish)
    vim.api.nvim_buf_set_text(buf, start_row, start_col, end_row, end_col, replacement_lines(replacement))
  else
    vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  end
  pcall(function() vim.bo[buf].eol = eol end)
  state.applying = false
  restore_cursors(positions, lines)
end

local function apply_text(state, text, revision)
  local buf = state.buf
  if not vim.api.nvim_buf_is_valid(buf) then return end
  local _, eol = lines_for(text)
  set_buffer_text(state, text)
  set_modified(buf, false)
  state.text, state.eol, state.rev = text, eol, revision or state.rev
end

local function rebase(base, desired, authoritative)
  if base == authoritative then return desired end
  local start, finish, replacement = diff(base, desired)
  if start == finish and replacement == "" then return authoritative end
  local remote_start, remote_finish, remote_replacement = diff(base, authoritative)
  if remote_finish <= start then
    local shift = #authoritative - #base
    start, finish = start + shift, finish + shift
  elseif remote_start < finish and remote_finish > start then
    -- Keep overlapping changes side by side instead of silently discarding
    -- the collaborator's bytes.
    local insert_at = remote_start + #remote_replacement
    return authoritative:sub(1, insert_at) .. replacement .. authoritative:sub(insert_at + 1)
  end
  start = math.max(0, math.min(#authoritative, start))
  finish = math.max(start, math.min(#authoritative, finish))
  return authoritative:sub(1, start) .. replacement .. authoritative:sub(finish + 1)
end

local function send_next(state)
  if state.edit_error or state.sending or state.reading or not state.queued then return end
  if not request then return end
  local desired = state.queued
  state.queued = nil
  local start, finish, replacement = diff(state.text, desired)
  if start == finish and replacement == "" then return end
  state.sending = true
  local sent_text, sent_rev = state.text, state.rev
  state.inflight, state.inflight_base = desired, sent_text
  request("edit", {
    file = state.id,
    rev = sent_rev,
    start = start,
    ["end"] = finish,
    text = replacement,
  }, function(result, err)
    state.sending = false
    local inflight, inflight_base = state.inflight, state.inflight_base
    state.inflight, state.inflight_base = nil, nil
    if err then
      state.queued = state.queued or desired
      -- An edit can race an edit from another client. Read the authoritative
      -- snapshot before retrying so byte offsets and revision agree again.
      local stale = tostring(err):lower():find("stale", 1, true)
        or tostring(err):lower():find("revision", 1, true)
        or tostring(err):lower():find("conflict", 1, true)
      if not stale then
        state.edit_error = err
        state.binding_changed = tostring(err):find("file binding changed", 1, true) ~= nil
      end
      if status then status("error", err) end
      if not stale then return end
      -- One rebase per attempt. The draft stays queued and in the buffer until
      -- the person types again or saves.
      if state.rebased then
        state.edit_error = err
        return
      end
      state.rebased = true
      state.reading = true
      request("read", { file = state.id }, function(snapshot, read_err)
        state.reading = false
        if not read_err and type(snapshot) == "table" then
          local authoritative_snapshot = snapshot.text or ""
          local desired_now = state.queued or desired
          local rebased = rebase(inflight_base or state.text, desired_now, authoritative_snapshot)
          state.text = authoritative_snapshot
          state.rev = tonumber(snapshot.rev) or state.rev
          state.eol = authoritative_snapshot:sub(-1) == "\n"
          set_buffer_text(state, rebased)
          state.queued = rebased
          send_next(state)
        else
          state.edit_error = read_err or "could not read file"
          if status then status("error", state.edit_error) end
        end
      end)
      return
    end
    if type(result) ~= "table" then return end
    state.rebased = false
    local returned_rev = tonumber(result.rev) or state.rev
    local authoritative = result.text or sent_text
    if state.remote and state.remote.rev >= returned_rev then
      authoritative, returned_rev = state.remote.text, state.remote.rev
    end
    state.remote = nil
    state.rev = math.max(state.rev, returned_rev)
    if state.queued then
      -- Rebase only the edit made after the request in flight. The reply
      -- already contains the in-flight edit; applying the full desired text
      -- would erase a collaborator's concurrent change.
      local rebased = rebase(inflight or authoritative, state.queued, authoritative)
      state.text = authoritative
      state.eol = authoritative:sub(-1) == "\n"
      set_buffer_text(state, rebased)
      state.queued = rebased
      send_next(state)
    else
      apply_text(state, authoritative, state.rev)
    end
    send_next(state)
  end)
end

local function on_lines(_, buf)
  local state = buffers[buf]
  if not state or state.applying or not vim.api.nvim_buf_is_valid(buf) then return end
  local current_eol = state.eol
  pcall(function() current_eol = vim.bo[buf].eol end)
  local raw_text = text_of(buf, current_eol)
  local new_text = raw_text:gsub("\r\n", "\n"):gsub("\r", "\n")
  if state.edit_error and not state.binding_changed and new_text ~= state.queued then
    state.edit_error = nil
    state.queued = nil
  end
  if new_text == state.text and not state.sending and not state.reading and not state.edit_error then
    if raw_text ~= new_text then
      -- on_lines runs under textlock, so normalize the display once it returns.
      local tick = vim.api.nvim_buf_get_changedtick(buf)
      vim.schedule(function()
        if buffers[buf] == state and state.text == new_text and not state.sending and not state.reading
          and not state.queued and not state.edit_error and vim.api.nvim_buf_get_changedtick(buf) == tick
          and text_of(buf, vim.bo[buf].eol) == raw_text then
          apply_text(state, new_text, state.rev)
        end
      end)
    end
    return
  end
  state.eol = current_eol
  state.queued = new_text
  state.rebased = false
  if status and not state.edit_error then status("pending") end
  send_next(state)
end

local function detach(buf)
  local state = buffers[buf]
  if state then state.detached = true end
  buffers[buf] = nil
end

local function attach(state)
  vim.bo[state.buf].buftype = "acwrite"
  buffers[state.buf] = state
  vim.api.nvim_buf_attach(state.buf, false, {
    on_lines = function(event, buf)
      if state.detached then return true end
      on_lines(event, buf)
    end,
    on_detach = function(_, buf) detach(buf) end,
  })
  if vim.keymap and vim.keymap.set then
    vim.keymap.set("n", "u", function() M.undo(state.id) end, {
      buffer = state.buf, silent = true, desc = "Undo LibrePaper edit",
    })
    vim.keymap.set("n", "<C-r>", function() M.redo(state.id) end, {
      buffer = state.buf, silent = true, desc = "Redo LibrePaper edit",
    })
  end
  vim.api.nvim_create_autocmd("BufWipeout", {
    buffer = state.buf,
    once = true,
    callback = function() detach(state.buf) end,
  })
  if on_write then
    local id = vim.api.nvim_create_autocmd("BufWriteCmd", {
      buffer = state.buf,
      callback = function(event) on_write(event.buf) end,
    })
    state.write_autocmd = id
    write_autocmds[#write_autocmds + 1] = id
  end
end

function M.setup(opts)
  opts = opts or {}
  root, request, status = opts.root, opts.request, opts.status
  on_write = opts.on_write or on_write
end

function M.reset()
  for _, id in ipairs(write_autocmds) do pcall(vim.api.nvim_del_autocmd, id) end
  write_autocmds = {}
  for buf, state in pairs(buffers) do
    if vim.api.nvim_buf_is_valid(buf) then vim.bo[buf].buftype = "" end
    state.detached = true
    for _, key in ipairs({ "u", "<C-r>", "[c", "]c" }) do
      pcall(vim.keymap.del, "n", key, { buffer = buf })
    end
  end
  buffers, files = {}, {}
  root = nil
end

function M.set_files(list)
  files = {}
  for _, item in ipairs(list or {}) do files[item.id] = item end
  for buf, state in pairs(buffers) do
    local item = files[state.id]
    if item then
      state.id, state.path = item.id, item.path
      local new_name = root and join_path(root, state.path) or state.path
      if vim.api.nvim_buf_is_valid(buf) and vim.api.nvim_buf_get_name(buf) ~= new_name then
        pcall(vim.api.nvim_buf_set_name, buf, new_name)
      end
    else
      -- Keep the buffer and its text (including unsent edits), but stop
      -- sending edits for a file that no longer exists remotely.
      state.detached = true
      buffers[buf] = nil
      if state.write_autocmd then
        pcall(vim.api.nvim_del_autocmd, state.write_autocmd)
        state.write_autocmd = nil
      end
      if vim.api.nvim_buf_is_valid(buf) then
        pcall(function() vim.bo[buf].buftype = "" end)
        for _, key in ipairs({ "u", "<C-r>", "[c", "]c" }) do pcall(vim.keymap.del, "n", key, { buffer = buf }) end
        -- Keep local text accessible while freeing the project path for a
        -- newly-created file with the same name.
        local name = vim.api.nvim_buf_get_name(buf)
        if name ~= "" then pcall(vim.api.nvim_buf_set_name, buf, name .. " (deleted)") end
      end
    end
  end
end

function M.file(buf)
  local state = buffers[buf]
  return state and state.id or nil
end

function M.flush(buf, callback)
  local state = buffers[buf]
  if not state then
    if callback then callback("buffer is not a LibrePaper file") end
    return
  end
  -- An explicit save can retry once after a transient error. Never replay
  -- a draft against a replacement file or retry from the polling loop.
  if state.edit_error and not state.binding_changed then
    state.edit_error = nil
    state.rebased = false
  end
  local done = callback or function() end
  local function wait_for_idle()
    if not buffers[buf] then return done("buffer was closed") end
    if state.edit_error then return done(state.edit_error) end
    if not state.sending and not state.reading and not state.queued then return done(nil) end
    send_next(state)
    vim.defer_fn(wait_for_idle, 10)
  end
  wait_for_idle()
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
    local buf = vim.fn.bufnr(name)
    if buf < 0 then
      buf = vim.api.nvim_create_buf(true, false)
      vim.api.nvim_buf_set_name(buf, name)
    elseif vim.bo[buf].modified then
      vim.notify("Save your local changes before opening this project file", vim.log.levels.ERROR)
      return
    elseif not vim.api.nvim_buf_is_loaded(buf) then
      vim.fn.bufload(buf)
    end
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
    pcall(function() vim.bo[buf].eol = eol end)
    pcall(vim.api.nvim_buf_call, buf, function() vim.cmd("filetype detect") end)
    state.applying = false
    set_modified(buf, false)
    attach(state)
    vim.api.nvim_set_current_buf(buf)
    if callback then callback(buf) end
  end)
end

function M.adopt(buf, item, callback)
  if not request or not item or item.kind == "asset" then
    if callback then callback("not a text file") end
    return
  end
  request("read", { file = item.id }, function(result, err)
    if err or type(result) ~= "table" then
      if callback then callback(err or "could not read file") end
      return
    end
    local text = result.text or ""
    local lines, eol = lines_for(text)
    local state = {
      buf = buf, id = item.id, path = item.path,
      rev = tonumber(result.rev) or 0, text = text, eol = eol, applying = true,
    }
    vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
    pcall(function() vim.bo[buf].eol = eol end)
    state.applying = false
    set_modified(buf, false)
    attach(state)
    if callback then callback(nil) end
  end)
end

function M.remote(file, text, revision)
  local state = M.state(file)
  if not state then return end
  revision = tonumber(revision) or state.rev
  if revision < state.rev then return end
  if state.sending or state.queued then
    state.remote = { text = text, rev = revision }
    -- Keep the local edit based on its original snapshot until the in-flight
    -- reply arrives. The reply handler performs a three-way rebase; replacing
    -- state.text here would turn a remote edit into a destructive overwrite.
    return
  end
  apply_text(state, text or "", revision)
end

local function history(method, file, callback)
  local state = M.state(file)
  if not state or not request then return end
  M.flush(state.buf, function(flush_err)
    if flush_err then
      if callback then callback(nil, flush_err) elseif status then status("error", flush_err) end
      return
    end
    request(method, { file = file }, function(result, err)
      if state.edit_error then
        if callback then callback(nil, state.edit_error) end
        return
      end
      if not err and result then apply_text(state, result.text or "", result.rev) end
      if callback then callback(result, err) end
    end)
  end)
end

function M.undo(file, callback)
  history("undo", file, callback)
end

function M.redo(file, callback)
  history("redo", file, callback)
end

return M
