-- The Neovim-facing part of LibrePaper.  The transport deliberately knows
-- nothing about windows or buffers.  This module keeps that policy in one
-- place and only uses Neovim's built-in primitives, so the plugin remains
-- useful without telescope, nui, or another UI dependency.

local M = {}

local api = vim.api
local fn = vim.fn

local remote_ns = api.nvim_create_namespace("librepaper.remote")
local comment_ns = api.nvim_create_namespace("librepaper.comments")

local state = {
  ready = false,
  comments = {},
  people = {},
  following = nil,
  presence_timer = nil,
  managed_buffers = {},
  files = {},
  jumping = false,
}
M.state = state

local function present(value)
  return value ~= nil and value ~= vim.NIL
end

local function text_value(value, fallback)
  return type(value) == "string" and value or (fallback or "")
end

local function first_present(...)
  for index = 1, select("#", ...) do
    local value = select(index, ...)
    if present(value) then return value end
  end
end

local function comment_id(comment)
  local id = comment and first_present(comment.id, comment.comment_id)
  return present(id) and id or nil
end

local function notify(msg)
  vim.schedule(function()
    vim.notify("LibrePaper: " .. tostring(msg), vim.log.levels.INFO)
  end)
end

local function call(method, params, callback)
  local ok, lp = pcall(require, "librepaper")
  if not ok or type(lp.rpc) ~= "function" then
    if callback then callback(nil, "LibrePaper is not connected") end
    return
  end
  -- The plugin is loaded by Vim's runtime before LP opens a project.  Do not
  -- wake the bridge (or create pending requests) merely because UI setup ran.
  if type(lp.project) == "function" and not lp.project() then
    if callback then callback(nil, "No LibrePaper project is open") end
    return
  end
  lp.rpc(method, params or {}, callback or function(_, err)
    if err then notify(err) end
  end)
end

local function file_id(buf)
  local ok, lp = pcall(require, "librepaper")
  if not ok or type(lp.file) ~= "function" then return nil end
  local ok_id, id = pcall(lp.file, buf or api.nvim_get_current_buf())
  return ok_id and id or nil
end

local function buffer_for_file(id)
  if not present(id) then return nil end
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_valid(buf) and api.nvim_buf_is_loaded(buf) and file_id(buf) == id then
      return buf
    end
  end
end

local function managed_buffer(buf)
  return state.managed_buffers[buf] or file_id(buf)
end

local function file_entry(id)
  if type(state.files) ~= "table" then return nil end
  for _, item in ipairs(state.files) do if type(item) == "table" and item.id == id then return item end end
end

local function jump_to(file, offset)
  if not present(file) or not present(offset) then return end
  local ok, lp = pcall(require, "librepaper")
  if not ok or type(lp.jump) ~= "function" then return end
  state.jumping = true
  pcall(lp.jump, file, offset)
  vim.defer_fn(function() state.jumping = false end, 120)
end

local function text_lines(buf)
  return api.nvim_buf_get_lines(buf, 0, -1, true)
end

local function line_bytes(buf, line)
  local lines = text_lines(buf)
  return #(lines[line + 1] or "")
end

local function byte_offset(buf, row, col)
  local lines = text_lines(buf)
  local offset = 0
  for i = 1, math.max(0, row) do offset = offset + #(lines[i] or "") + 1 end
  return offset + math.max(0, col)
end

local function position_for_offset(buf, offset)
  offset = math.max(0, tonumber(offset) or 0)
  local lines = text_lines(buf)
  local at = 0
  for row, line in ipairs(lines) do
    local width = #line
    if offset <= at + width then return row - 1, offset - at end
    at = at + width + 1
  end
  local row = math.max(0, #lines - 1)
  return row, #(lines[row + 1] or "")
end

local function utf16_byte_offset(text, wanted)
  local units, bytes = 0, 0
  wanted = tonumber(wanted) or 0
  while bytes < #text and units < wanted do
    local first = text:byte(bytes + 1)
    local size = first < 0x80 and 1 or (first < 0xe0 and 2 or (first < 0xf0 and 3 or 4))
    local next_units = units + (size == 4 and 2 or 1)
    if next_units > wanted then break end
    units, bytes = next_units, bytes + size
  end
  return bytes
end

local function unopened_position(comment, filename)
  if not filename or filename == "" then return 0, 0 end
  local ok, lines = pcall(fn.readfile, filename)
  if not ok or type(lines) ~= "table" then return 0, 0 end
  local full = table.concat(lines, "\n")
  local attachment = type(comment.attachment) == "table" and comment.attachment
    or (type(comment.anchor) == "table" and comment.anchor)
  local utf = attachment and attachment.resolved_range_utf16
  local offset = type(utf) == "table" and utf16_byte_offset(full, utf[1]) or 0
  local before = full:sub(1, offset)
  local line = 0
  for _ in before:gmatch("\n") do line = line + 1 end
  local last = before:match(".*\n(.*)$") or before
  return line, #last
end

-- Attachments use UTF-16 columns in the HTTP room protocol.  Convert only at
-- the edge; extmarks and the edit protocol use UTF-8 byte offsets.
local function range_of_comment(comment, buf)
  local attachment = type(comment.attachment) == "table" and comment.attachment
    or (type(comment.anchor) == "table" and comment.anchor)
    or (type(comment.source) == "table" and comment.source)
  if not attachment then return nil end
  local source = type(attachment.source) == "table" and attachment.source or attachment
  local start = first_present(source.start, source.from, source.start_byte)
  local finish = first_present(source["end"], source.to, source.end_byte)
  if start and finish then return tonumber(start), tonumber(finish) end
  local utf = first_present(attachment.resolved_range_utf16, source.resolved_range_utf16)
  if type(utf) == "table" and #utf >= 2 then
    local full = table.concat(text_lines(buf), "\n")
    return utf16_byte_offset(full, utf[1]), utf16_byte_offset(full, utf[2])
  end
  return nil
end

local function comment_file(comment)
  local a = type(comment.attachment) == "table" and comment.attachment
    or (type(comment.anchor) == "table" and comment.anchor)
    or (type(comment.source) == "table" and comment.source)
    or {}
  local s = type(a.source) == "table" and a.source or a
  local id = first_present(a.resolved_file_id, s.file_id, s.file, comment.file_id)
  return present(id) and id or nil
end

local function clear_comment_marks()
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_valid(buf) and managed_buffer(buf) then
      api.nvim_buf_clear_namespace(buf, comment_ns, 0, -1)
    end
  end
end

local function mark_comment(comment)
  local id = comment_id(comment)
  if not id then return end
  state.comments[id] = comment
  local fid = comment_file(comment)
  local buf = buffer_for_file(fid)
  if not buf then return end
  local start, finish = range_of_comment(comment, buf)
  if not start then return end
  local row, col = position_for_offset(buf, start)
  local end_row, end_col = position_for_offset(buf, finish or start)
  local text = text_value(first_present(comment.body, comment.text), "Comment")
  local marker = api.nvim_buf_set_extmark(buf, comment_ns, row, col, {
    id = tonumber(comment.extmark_id),
    end_row = end_row,
    end_col = end_col,
    hl_group = comment.resolved == true and "LPCResolvedRange" or "LPCCommentRange",
    right_gravity = false,
    end_right_gravity = true,
    virt_text = {{"  " .. text:gsub("\n.*", " …"), comment.resolved == true and "Comment" or "DiagnosticInfo"}},
    virt_text_pos = "eol",
  })
  api.nvim_buf_set_extmark(buf, comment_ns, row, 0, {
    id = marker + 100000,
    sign_text = comment.resolved == true and "·" or "▎",
    sign_hl_group = comment.resolved == true and "Comment" or "DiagnosticInfo",
  })
  state.managed_buffers[buf] = true
end

local function render_comments(items)
  clear_comment_marks()
  state.comments = {}
  if type(items) ~= "table" then return end
  local rows = first_present(items.comments, items.items, items)
  if type(rows) ~= "table" then return end
  for _, comment in ipairs(rows) do
    if type(comment) == "table" then mark_comment(comment) end
  end
  for _, buf in ipairs(api.nvim_list_bufs()) do
    if api.nvim_buf_is_valid(buf) and managed_buffer(buf) then
      vim.keymap.set("n", "]c", function() M.next_comment(1) end, {buffer = buf, silent = true, desc = "Next LibrePaper comment"})
      vim.keymap.set("n", "[c", function() M.next_comment(-1) end, {buffer = buf, silent = true, desc = "Previous LibrePaper comment"})
    end
  end
end

local function current_comment()
  local buf, row = api.nvim_get_current_buf(), api.nvim_win_get_cursor(0)[1] - 1
  local fid = file_id(buf)
  local found
  for id, comment in pairs(state.comments) do
    if comment_file(comment) == fid then
      local start, finish = range_of_comment(comment, buf)
      if start then
        local first = position_for_offset(buf, start)
        local last = position_for_offset(buf, finish or start)
        if row >= first and row <= last then found = comment end
      end
    end
  end
  return found
end

function M.next_comment(direction)
  local buf, fid = api.nvim_get_current_buf(), file_id(api.nvim_get_current_buf())
  local candidates = {}
  for _, comment in pairs(state.comments) do
    if comment_file(comment) == fid then
      local start = range_of_comment(comment, buf)
      if start then candidates[#candidates + 1] = {offset = start, comment = comment} end
    end
  end
  table.sort(candidates, function(a, b)
    if direction > 0 then return a.offset < b.offset end
    return a.offset > b.offset
  end)
  if #candidates == 0 then notify("No comments in this file") return end
  local here = byte_offset(buf, api.nvim_win_get_cursor(0)[1] - 1, api.nvim_win_get_cursor(0)[2])
  local chosen = candidates[1]
  for _, candidate in ipairs(candidates) do
    if (direction > 0 and candidate.offset > here) or (direction < 0 and candidate.offset < here) then chosen = candidate break end
  end
  local row, col = position_for_offset(buf, chosen.offset)
  api.nvim_win_set_cursor(0, {row + 1, col})
  M.show_comment(chosen.comment)
end

function M.show_comment(comment)
  comment = comment or current_comment()
  if not comment then notify("No comment at the cursor") return end
  local lines = {}
  local author = text_value(first_present(comment.creator, comment.author_name, comment.author, comment.name), "Comment")
  lines[#lines + 1] = author .. (comment.resolved == true and " (resolved)" or "")
  lines[#lines + 1] = string.rep("─", math.max(8, #lines[1]))
  for line in text_value(comment.body, "(highlight)"):gmatch("[^\n]*") do
    if line ~= "" then lines[#lines + 1] = line end
  end
  local replies = type(comment.replies) == "table" and comment.replies or {}
  for _, reply in ipairs(replies) do
    local reply_author = text_value(reply.creator or reply.author_name or reply.author or reply.name, "Reply")
    lines[#lines + 1] = ""
    lines[#lines + 1] = reply_author .. ":"
    for line in text_value(reply.body, ""):gmatch("[^\n]*") do
      if line ~= "" then lines[#lines + 1] = "  " .. line end
    end
  end
  local reply = function() M.reply(comment) end
  local resolve = function() M.resolve(comment, comment.resolved ~= true) end
  local w = math.min(80, math.max(30, (vim.o.columns or 80) - 8))
  local h = math.min(14, #lines + 3)
  local buf = api.nvim_create_buf(false, true)
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  api.nvim_buf_set_option(buf, "modifiable", false)
  local win = api.nvim_open_win(buf, true, {relative = "cursor", row = 1, col = 1, width = w, height = h, style = "minimal", focusable = true, zindex = 50, border = "rounded", title = " LibrePaper comment ", title_pos = "center"})
  vim.keymap.set("n", "q", function() if api.nvim_win_is_valid(win) then api.nvim_win_close(win, true) end end, {buffer = buf, silent = true})
  vim.keymap.set("n", "r", reply, {buffer = buf, silent = true, desc = "Reply to comment"})
  vim.keymap.set("n", "R", resolve, {buffer = buf, silent = true, desc = "Resolve comment"})
end

local function visual_range()
  local buf = api.nvim_get_current_buf()
  local mode = fn.mode()
  local active = mode == "v" or mode == "V"
  local a = fn.getpos(active and "v" or "'<")
  local b = fn.getpos(active and "." or "'>")
  if a[2] == 0 or b[2] == 0 then return nil end
  local start_row, end_row = a[2] - 1, b[2] - 1
  local function character_width(row, zero_col)
    local line = (api.nvim_buf_get_lines(buf, row, row + 1, true)[1] or "")
    local first = line:byte(zero_col + 1)
    if not first or first < 0x80 then return first and 1 or 0 end
    if first < 0xe0 then return 2 end
    if first < 0xf0 then return 3 end
    return 4
  end
  local start_col = a[3] - 1
  local end_col = b[3] - 1 + character_width(end_row, b[3] - 1)
  if start_row > end_row or (start_row == end_row and start_col > end_col) then
    local old_start_row, old_start_col = start_row, start_col
    start_row, start_col = end_row, b[3] - 1
    end_row, end_col = old_start_row, old_start_col + character_width(old_start_row, old_start_col)
  end
  if (active and mode or fn.visualmode()) == "V" then
    start_col, end_col = 0, line_bytes(buf, end_row)
  end
  local from, to = byte_offset(buf, start_row, start_col), byte_offset(buf, end_row, end_col)
  local all = table.concat(text_lines(buf), "\n")
  return {buf = buf, file = file_id(buf), start = from, ["end"] = to, exact = all:sub(from + 1, to)}
end

function M.comment_selection()
  local selection = visual_range()
  if not selection or not selection.file then notify("Select a range in a LibrePaper text file") return end
  vim.ui.input({prompt = "Comment: "}, function(body)
    if not body or body == "" then return end
    call("comment", {file = selection.file, start = selection.start, ["end"] = selection["end"], exact = selection.exact, body = body, source = {file_id = selection.file, start = selection.start, ["end"] = selection["end"]}}, function(result, err)
      if err then notify(err) elseif result then call("comments", {}, function(page, read_err) if not read_err then render_comments(page) end end) end
    end)
  end)
end

function M.reply(comment)
  comment = comment or current_comment()
  if not comment then notify("No comment at the cursor") return end
  vim.ui.input({prompt = "Reply: "}, function(body)
    if body and body ~= "" then call("reply", {comment_id = comment_id(comment), body = body}, function(result, err)
      if err then notify(err) elseif result then call("comments", {}, function(page, read_err) if not read_err then render_comments(page) end end) end
    end) end
  end)
end

function M.resolve(comment, resolved)
  comment = comment or current_comment()
  if not comment then notify("No comment at the cursor") return end
  call("resolve", {comment_id = comment_id(comment), resolved = resolved ~= false}, function(result, err)
    if err then notify(err) elseif result then call("comments", {}, function(page, read_err) if not read_err then render_comments(page) end end) end
  end)
end

function M.refresh_comments(result)
  if type(result) == "table" and type(result.comment) == "table" and not result.comments and not result.items then
    call("comments", {}, function(page, err)
      if not err then render_comments(page) end
    end)
  else
    render_comments(result)
  end
end

local function remote_name(person)
  local name = first_present(person.name, person.display_name, person.username, person.email)
  return type(name) == "string" and name ~= "" and name or "remote"
end

local function render_remote(person)
  local id = first_present(person.id, person.user_id, person.presence_id)
  local fid = first_present(person.file, person.file_id)
  local buf = buffer_for_file(fid)
  local offset = first_present(person.offset, person.byte_offset, person.cursor)
  if not present(id) or not buf or type(offset) ~= "number" then return end
  local row, col = position_for_offset(buf, offset)
  state.managed_buffers[buf] = true
  local label = " " .. remote_name(person)
  api.nvim_buf_set_extmark(buf, remote_ns, row, col, {
    virt_text = {{"▏", "LPCursor"}}, virt_text_pos = "inline",
  })
  api.nvim_buf_set_extmark(buf, remote_ns, row, col, {id = tonumber(person.extmark_id), virt_text = {{label, "LPCursor"}}, virt_text_pos = "eol", hl_mode = "combine"})
  local end_offset = first_present(person.selection_end, person.end_offset)
  if type(end_offset) == "number" and end_offset ~= offset then
    row, col = position_for_offset(buf, math.min(offset, end_offset))
    end_offset = math.max(offset, end_offset)
    local er, ec = position_for_offset(buf, end_offset)
    api.nvim_buf_set_extmark(buf, remote_ns, row, col, {end_row = er, end_col = ec, hl_group = "LPRemoteSelection", right_gravity = false})
  end
end

function M.refresh_presence(items)
  state.people = {}
  for _, buf in ipairs(api.nvim_list_bufs()) do if api.nvim_buf_is_valid(buf) and managed_buffer(buf) then api.nvim_buf_clear_namespace(buf, remote_ns, 0, -1) end end
  local people = type(items) == "table" and first_present(items.participants, items.people, items.presence, items.users, items) or {}
  if type(people) ~= "table" then return end
  for _, person in ipairs(people) do
    local id = first_present(person.id, person.user_id, person.presence_id)
    if present(id) then state.people[#state.people + 1] = person; render_remote(person) end
  end
  if state.following then
    for _, person in ipairs(state.people) do
      local id = first_present(person.id, person.user_id, person.presence_id)
      local fid = first_present(person.file, person.file_id)
      local offset = first_present(person.offset, person.byte_offset, person.cursor)
      if id == state.following and present(fid) and present(offset) then
        jump_to(fid, offset)
        break
      end
    end
  end
end

function M.people_picker(should_follow)
  local people = state.people
  if #people == 0 then
    call("presence", {}, function(result, err)
      if err then notify(err); return end
      M.refresh_presence(result)
      if #state.people == 0 then notify("No other participants are connected") else M.people_picker(should_follow) end
    end)
    return
  end
  local labels = {}
  for _, person in ipairs(people) do labels[#labels + 1] = remote_name(person) .. "  [" .. text_value(person.status, "online") .. "]" end
  vim.ui.select(labels, {prompt = "LibrePaper people"}, function(_, index)
    local person = index and people[index]
    if not person then return end
    local fid = first_present(person.file, person.file_id)
    local offset = first_present(person.offset, person.byte_offset, person.cursor)
    if present(fid) and present(offset) then jump_to(fid, offset) end
    if should_follow then state.following = first_present(person.id, person.user_id, person.presence_id) end
  end)
end

function M.follow(name)
  if state.following then state.following = nil; notify("Stopped following") return end
  if name and name ~= "" and #state.people == 0 then
    call("presence", {}, function(result, err)
      if err then notify(err); return end
      M.refresh_presence(result)
      if #state.people == 0 then notify("No other participants are connected") else M.follow(name) end
    end)
    return
  end
  if name and name ~= "" then
    for _, person in ipairs(state.people) do
      if remote_name(person):lower() == name:lower() then
        state.following = first_present(person.id, person.user_id, person.presence_id)
        local fid = first_present(person.file, person.file_id)
        local offset = first_present(person.offset, person.byte_offset, person.cursor)
        if present(fid) and present(offset) then jump_to(fid, offset) end
        return
      end
    end
    notify("Participant not found: " .. name)
    return
  end
  M.people_picker(true)
end

function M.quickfix_comments()
  local entries = {}
  for _, comment in pairs(state.comments) do
    local fid = comment_file(comment)
    local buf = buffer_for_file(fid)
    local item = file_entry(fid)
    if buf or item then
      local start = buf and range_of_comment(comment, buf) or nil
      local row, col = 0, 0
      if buf then row, col = position_for_offset(buf, start or 0) end
      local ok, lp = pcall(require, "librepaper")
      local project = ok and lp.project() or nil
      local item_path = item and text_value(item.path, "") or ""
      local filename = buf and api.nvim_buf_get_name(buf) or ((project and project.root and item_path ~= "") and (project.root .. "/" .. item_path) or (item_path ~= "" and item_path) or tostring(fid or "LibrePaper"))
      if not buf then row, col = unopened_position(comment, filename) end
      entries[#entries + 1] = {
        bufnr = buf,
        filename = filename,
        lnum = row + 1,
        col = col + 1,
        text = text_value(comment.body, "(highlight)"):gsub("\n.*", " …"),
        type = comment.resolved == true and "I" or "W",
      }
    end
  end
  table.sort(entries, function(a, b)
    local afile, bfile = text_value(a.filename), text_value(b.filename)
    if afile ~= bfile then return afile < bfile end
    return (tonumber(a.lnum) or 0) < (tonumber(b.lnum) or 0)
  end)
  fn.setqflist({}, " ", {title = "LibrePaper comments", items = entries})
  vim.cmd("copen")
end

function M.refresh_files(items)
  local list = type(items) == "table" and first_present(items.files, items.items, items) or {}
  state.files = type(list) == "table" and list or {}
end

local function history_text(result, item)
  if type(result) ~= "table" then return nil end
  if type(result.text) == "string" then return result.text end
  if type(result.texts) == "table" then
    local path = item and item.path
    if path and type(result.texts[path]) == "string" then return result.texts[path] end
    return nil
  end
  if type(result.files) == "table" then
    local fid = item and first_present(item.file, item.file_id)
    local f = fid and result.files[fid] or result.files[1]
    if type(f) == "table" then return f.text or f.source end
  end
end

function M.history()
  call("history", {}, function(result, err)
    if err then notify(err); return end
    local rows = type(result) == "table" and first_present(result.labels, result.versions, result.history, result.items, result) or {}
    if type(rows) ~= "table" or #rows == 0 then notify("No history available"); return end
    local labels = {}
    for _, item in ipairs(rows) do
      if type(item) == "table" then labels[#labels + 1] = text_value(first_present(item.label, item.name, item.message, item.sha, item.id), "version") end
    end
    vim.ui.select(labels, {prompt = "LibrePaper history"}, function(_, index)
      local item = index and rows[index]
      if not item then return end
      call("historyRead", {sha = first_present(item.sha, item.id, item.version)}, function(snapshot, e)
        if e then notify(e); return end
        local current_buf = api.nvim_get_current_buf()
        local current_file = file_id(current_buf)
        local current_entry = file_entry(current_file)
        local current_path = current_entry and current_entry.path
        if not current_path then
          local ok, lp = pcall(require, "librepaper")
          local project = ok and lp.project() or nil
          local name = api.nvim_buf_get_name(current_buf)
          if project and project.root and name:sub(1, #project.root) == project.root then current_path = name:sub(#project.root + 2) end
        end
        local text = history_text(snapshot, {path = current_path, file = current_file})
        if not text then notify("That history entry has no source text"); return end
        local current = api.nvim_get_current_buf()
        local original_win = api.nvim_get_current_win()
        local old = api.nvim_buf_get_name(current)
        vim.cmd("vnew")
        local view = api.nvim_get_current_buf()
        api.nvim_buf_set_name(view, (old ~= "" and old or "LibrePaper") .. " [history]")
        api.nvim_buf_set_lines(view, 0, -1, false, vim.split(text, "\n", {plain = true}))
        vim.bo[view].buftype, vim.bo[view].bufhidden, vim.bo[view].swapfile = "nofile", "wipe", false
        vim.bo[view].filetype = vim.bo[current].filetype
        vim.bo[view].modifiable = false
        vim.cmd("diffthis")
        if api.nvim_win_is_valid(original_win) then api.nvim_set_current_win(original_win) end
        vim.cmd("diffthis")
      end)
    end)
  end)
end

function M.checkpoint()
  vim.ui.input({prompt = "Checkpoint name (optional): "}, function(label)
    if label == nil then return end
    call("checkpoint", {label = label}, function(_, checkpoint_err)
      if checkpoint_err then notify(checkpoint_err) else notify("Checkpoint saved") end
    end)
  end)
end

local function publish_presence()
  state.presence_timer = (state.presence_timer or 0) + 1
  local token = state.presence_timer
  vim.defer_fn(function()
    if token ~= state.presence_timer then return end
    local buf = api.nvim_get_current_buf()
    local fid = file_id(buf)
    if not fid then return end
    local cursor = api.nvim_win_get_cursor(0)
    local offset = byte_offset(buf, cursor[1] - 1, cursor[2])
    local selection_end = offset
    if vim.fn.mode():lower():find("v", 1, true) then
      local selection = visual_range()
      if selection and selection.buf == buf then offset, selection_end = selection.start, selection["end"] end
    end
    call("presence", {file = fid, file_id = fid, offset = offset, byte_offset = offset, selection_end = selection_end}, function() end)
  end, 80)
end

function M.notify(method, params)
  if method == "presence" or method == "presence.changed" then M.refresh_presence(params)
  elseif method == "comment" or method == "comments" then M.refresh_comments(params)
  elseif method == "comments.changed" or method == "commentsChanged" or method == "comments-changed" then call("comments", {}, function(page, err) if not err then render_comments(page) end end)
  elseif method == "comment.reply" or method == "comment.resolve" then call("comments", {}, function(page) render_comments(page) end)
  elseif method == "status" then
    if type(params) ~= "table" or params.state == "offline" or params.state == "error" then
      clear_comment_marks()
      for _, buf in ipairs(api.nvim_list_bufs()) do if api.nvim_buf_is_valid(buf) and managed_buffer(buf) then api.nvim_buf_clear_namespace(buf, remote_ns, 0, -1) end end
      state.comments, state.people, state.following, state.managed_buffers, state.files = {}, {}, nil, {}, {}
    end
    return
  end
  if type(params) == "table" and state.following then
    local id = first_present(params.id, params.user_id, params.presence_id)
    if id == state.following then
      render_remote(params)
      local off = first_present(params.offset, params.byte_offset)
      if type(off) == "number" then jump_to(first_present(params.file, params.file_id), off) end
    end
  end
end

function M.setup()
  if state.ready then return M end
  state.ready = true
  vim.cmd([[highlight default LPCCommentRange guibg=#50452e gui=underline]])
  vim.cmd([[highlight default LPCResolvedRange guibg=#27352b gui=strikethrough]])
  vim.cmd([[highlight default LPRemoteSelection guibg=#31445c]])
  vim.cmd([[highlight default LPCursor guifg=#8ec07c]])
  api.nvim_create_user_command("LPComment", function() M.comment_selection() end, {range = true})
  api.nvim_create_user_command("LPCommentShow", function() M.show_comment() end, {})
  api.nvim_create_user_command("LPCommentReply", function() M.reply() end, {})
  api.nvim_create_user_command("LPCommentResolve", function() M.resolve() end, {})
  api.nvim_create_user_command("LPReply", function() M.reply() end, {})
  api.nvim_create_user_command("LPResolve", function() M.resolve() end, {})
  api.nvim_create_user_command("LPComments", function()
    call("files", {}, function(files, files_err)
      if not files_err then M.refresh_files(files) end
      call("comments", {}, function(result, err)
        if not err then render_comments(result); M.quickfix_comments() end
      end)
    end)
  end, {})
  api.nvim_create_user_command("LPQuickfix", function()
    call("files", {}, function(files, err) if not err then M.refresh_files(files) end; M.quickfix_comments() end)
  end, {})
  api.nvim_create_user_command("LPPeople", function() M.people_picker() end, {})
  api.nvim_create_user_command("LPFollow", function(opts) M.follow(opts.args) end, {nargs = "?"})
  api.nvim_create_user_command("LPHistory", function() M.history() end, {})
  api.nvim_create_user_command("LPDiff", function() M.history() end, {})
  api.nvim_create_user_command("LPCheckpoint", function() M.checkpoint() end, {})
  local group = api.nvim_create_augroup("LibrePaperPresence", {clear = true})
  api.nvim_create_autocmd({"CursorMoved", "CursorMovedI"}, {callback = publish_presence, group = group})
  api.nvim_create_autocmd("BufEnter", {group = group, callback = function(args)
    if state.jumping then return end
    publish_presence()
    if not file_id(args.buf) then return end
    call("files", {}, function(files, files_err)
      if not files_err then M.refresh_files(files) end
      call("comments", {}, function(page, comments_err) if not comments_err then render_comments(page) end end)
    end)
  end})
  call("comments", {}, function(result, err) if not err then render_comments(result) end end)
  call("presence", {}, function(result, err) if not err then M.refresh_presence(result) end end)
  return M
end

return M
