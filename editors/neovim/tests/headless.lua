-- Headless acceptance harness. The JavaScript deployment test supplies the
-- server, slug and token; this file deliberately uses the public plugin API
-- to drive edits through the real CLI bridge.
local runtime = vim.env.LIBREPAPER_NVIM_RUNTIME
assert(runtime and runtime ~= "", "LIBREPAPER_NVIM_RUNTIME is required")
vim.opt.rtp:prepend(runtime)
vim.cmd("runtime plugin/librepaper.lua")

-- A scripted bridge for the failures a real server cannot be made to repeat.
-- It runs before the project is opened, which replaces the request function.
do
  local managed = require("librepaper.buffer")
  local server = { text = "one\n", rev = 1 }
  local stale, fail_read, reads, edits = 0, false, 0, 0
  managed.setup({ status = function() end, request = function(method, params, callback)
    vim.schedule(function()
      if method == "read" then
        reads = reads + 1
        if fail_read then return callback(nil, "read failed") end
        return callback({ text = server.text, rev = server.rev })
      end
      edits = edits + 1
      if stale > 0 then
        stale = stale - 1
        return callback(nil, "stale revision")
      end
      server.text = server.text:sub(1, params.start) .. params.text .. server.text:sub(params["end"] + 1)
      server.rev = server.rev + 1
      callback({ text = server.text, rev = server.rev })
    end)
  end })

  local buf
  managed.open({ id = "scripted", path = "scripted.txt" }, function(opened) buf = opened end)
  assert(vim.wait(2000, function() return buf ~= nil end, 10), "scripted file did not open")
  local function type_line(line) vim.api.nvim_buf_set_lines(buf, 0, -1, false, { line }) end
  local function line() return vim.api.nvim_buf_get_lines(buf, 0, -1, false)[1] end
  local function flush()
    local finished, failure = false, nil
    managed.flush(buf, function(err) finished, failure = true, err end)
    assert(vim.wait(2000, function() return finished end, 10), "flush did not finish")
    return failure
  end

  -- A second stale answer ends the flush and keeps the draft.
  stale, reads, edits = math.huge, 0, 0
  type_line("draft")
  assert(tostring(flush()):find("stale", 1, true), "second stale answer was not reported")
  assert(edits == 2 and reads == 1 and line() == "draft", "stale edit was retried or the draft was lost")

  -- A later save makes one fresh attempt, including a new read.
  stale, reads = 1, 0
  assert(flush() == nil, "save did not recover from the stale answer")
  assert(reads == 1 and server.text == "draft\n", "save did not read again before resending")

  -- A failed read ends the flush too, and typing afterwards recovers.
  stale, fail_read, edits = math.huge, true, 0
  type_line("second draft")
  assert(flush() == "read failed", "failed read was not reported")
  assert(edits == 1 and line() == "second draft", "failed read retried or lost the draft")
  stale, fail_read = 1, false
  type_line("third draft")
  assert(vim.wait(2000, function() return server.text == "third draft\n" end, 10), "typing did not recover")
  assert(line() == "third draft")

  managed.reset()
  vim.api.nvim_buf_delete(buf, { force = true })
end

local lp = require("librepaper")
local bridge_cli = vim.env.LIBREPAPER_NVIM_BRIDGE_CLI
if bridge_cli and bridge_cli ~= "" then
  lp.setup({ cli = bridge_cli })
else
  lp.setup({ cmd = { vim.env.LIBREPAPER_BUN or "bun", vim.env.LIBREPAPER_BRIDGE } })
end

local unrelated = vim.fn.tempname() .. ".txt"
vim.cmd("edit " .. vim.fn.fnameescape(unrelated))
vim.api.nvim_buf_set_lines(0, 0, -1, false, { "ordinary Neovim file" })
vim.cmd("write")
assert(table.concat(vim.fn.readfile(unrelated), "\n") == "ordinary Neovim file")
vim.cmd("bwipeout!")
vim.fn.delete(unrelated)

vim.cmd("LPProject open " .. vim.env.LIBREPAPER_NEVIM_SLUG)

local function wait_for(predicate, message)
  assert(vim.wait(10000, predicate, 50), message)
end

local entries
lp.rpc("files", {}, function(result, err)
  assert(not err, err)
  entries = result
end)
wait_for(function() return lp.project() ~= nil and entries and #entries > 0 end, "Neovim did not open the project")
local entry = entries[1]
assert(entry and entry.kind == "text", "Neovim did not list a text file")

local follow_url = lp.project().url
local project_url = follow_url:gsub("[?#].*$", "")
local opened_url
vim.ui.open = function(url)
  opened_url = url
  return true
end
vim.cmd("LPProject web")
assert(opened_url == project_url, "LPProject web must open the project URL without query or hash")
opened_url = nil
vim.cmd("LPPreview")
assert(opened_url == follow_url, "LPPreview must open the original follow URL")

wait_for(function() return vim.api.nvim_win_get_config(0).relative ~= "" end, "LPFile picker did not open")
vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<CR>", true, false, true), "mx", false)
local buffer
wait_for(function()
  for _, candidate in ipairs(vim.api.nvim_list_bufs()) do
    if lp.file(candidate) == entry.id then
      buffer = candidate
      return true
    end
  end
  return false
end, "Neovim did not create a project buffer")

vim.cmd("LPComment")
wait_for(function() return #vim.fn.getqflist() > 0 end, "no source comment in quickfix")
assert(vim.fn.getqflist()[1].bufnr == buffer)
vim.cmd("cclose")
vim.api.nvim_set_current_buf(buffer)
-- Keep the original source in place so undo has an independent, exact
-- expectation even after the two browser peers type beside this insertion.
local last_row = vim.api.nvim_buf_line_count(buffer) - 1
local last_line = vim.api.nvim_buf_get_lines(buffer, last_row, last_row + 1, false)[1]
vim.api.nvim_buf_set_text(buffer, last_row, #last_line, last_row, #last_line, {
  " The source was changed from headless Neovim. é漢😀",
})

local observed = false
lp.rpc("read", { file = entry.id }, function(result, err)
  assert(not err, err)
  observed = result and result.text and result.text:find("headless Neovim", 1, true) ~= nil
end)
wait_for(function() return observed end, "Neovim buffer edit did not reach the bridge")
assert(lp.status() ~= "error", "Neovim bridge entered an error state")

local phase_file = vim.env.LIBREPAPER_NVIM_PHASE
local marker_file = vim.env.LIBREPAPER_NVIM_MARKER
assert(phase_file and marker_file, "Neovim phase and marker paths are required")
local function phase()
  local ok, lines = pcall(vim.fn.readfile, phase_file)
  return ok and lines[1] or ""
end
local function mark(lines)
  vim.fn.writefile(lines, marker_file)
end
local function buffer_text()
  return table.concat(vim.api.nvim_buf_get_lines(buffer, 0, -1, false), "\n")
end
local function exact_buffer_text()
  return buffer_text() .. (vim.bo[buffer].eol and "\n" or "")
end
local function marker_text(text)
  local compact = (text or ""):gsub("\n", "\\n")
  return compact
end

mark({ "ready" })
wait_for(function() return phase() == "browser" end, "browser phase was not requested")
wait_for(function() return buffer_text():find("Browser peer edit", 1, true) ~= nil end,
  "Neovim did not receive the browser edit")
mark({ "seen", marker_text(buffer_text()) })

wait_for(function() return phase() == "visual" end, "Visual browser phase was not requested")
wait_for(function() return buffer_text():find("Visual peer insertion", 1, true) ~= nil end,
  "Neovim did not receive the Visual browser insertion")
mark({ "visual-seen", vim.json.encode(exact_buffer_text()) })

local function history_checkpoint(name)
  local expected
  wait_for(function()
    local ok, lines = pcall(vim.fn.readfile, phase_file)
    if ok and lines[1] == name and lines[2] then
      local decoded, source = pcall(vim.json.decode, lines[2])
      if decoded and type(source) == "string" then
        expected = source
        return true
      end
    end
    return false
  end, name .. " was not requested")
  wait_for(function() return exact_buffer_text() == expected end, name .. " did not converge in Neovim")
  mark({ name, vim.json.encode(exact_buffer_text()) })
end

history_checkpoint("source-undo")
history_checkpoint("source-redo")

local function rename_phase(name, path)
  wait_for(function() return phase() == name end, name .. " was not requested")
  local renamed
  lp.rpc("file", { action = "rename", file = entry.id, path = path }, function(result, err)
    assert(not err, err)
    renamed = result.file
  end)
  wait_for(function()
    return renamed and vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ":t") == path
  end, "managed buffer did not follow rename to " .. path)
  assert(renamed.id == entry.id and renamed.path == path)
  assert(lp.file(buffer) == entry.id, "rename changed the managed buffer's file ID")
  assert(buffer_text():find("Visual peer insertion", 1, true), "rename lost the Visual edit")
  mark({ name })
end

rename_phase("rename-source", "renamed-acceptance.md")
history_checkpoint("visual-undo")
history_checkpoint("visual-redo")
rename_phase("restore-source-path", entry.path)

wait_for(function() return phase() == "undo" end, "undo phase was not requested")
vim.cmd("normal u")
wait_for(function() return not buffer_text():find("headless Neovim", 1, true) end, "undo did not remove local text")
local after_undo = buffer_text()
assert(after_undo:find("Browser peer edit", 1, true), "undo removed the peer edit")
assert(after_undo:find("Visual peer insertion", 1, true), "undo removed the Visual peer insertion")
mark({ "undo", vim.json.encode(exact_buffer_text()) })

wait_for(function() return phase() == "redo" end, "redo phase was not requested")
vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<C-r>", true, false, true), "mx", false)
wait_for(function() return buffer_text():find("headless Neovim", 1, true) ~= nil end, "redo did not restore local text")
assert(buffer_text():find("Browser peer edit", 1, true), "redo removed the browser peer edit")
assert(buffer_text():find("Visual peer insertion", 1, true), "redo removed the Visual peer insertion")
mark({ "redo", vim.json.encode(exact_buffer_text()) })

-- Use byte columns for a narrow replacement spanning an accented letter,
-- a CJK character and a supplementary-plane emoji.
local managed = assert(require("librepaper.buffer").state(entry.id))
local function replace_in_buffer(old, new)
  for row, line in ipairs(vim.api.nvim_buf_get_lines(buffer, 0, -1, false)) do
    local first, last = line:find(old, 1, true)
    if first then
      vim.api.nvim_buf_set_text(buffer, row - 1, first - 1, row - 1, last, { new })
      return
    end
  end
  error("replacement target missing: " .. old)
end
local function expect_source(expected, previous_rev)
  wait_for(function()
    return not managed.sending and managed.text == expected and managed.rev > previous_rev
  end, "managed buffer did not acknowledge source: " .. expected)
  local snapshot
  lp.rpc("read", { file = entry.id }, function(result, err)
    assert(not err, err)
    snapshot = result
  end)
  wait_for(function() return snapshot ~= nil end, "authoritative read did not complete")
  assert(snapshot.text == expected and snapshot.rev == managed.rev, "bridge returned a different source or revision")
  local visible = buffer_text() .. (vim.bo[buffer].eol and "\n" or "")
  assert(visible == expected, "buffer differs from authoritative source")
  return snapshot.rev
end

wait_for(function() return phase() == "utf8" end, "UTF-8 phase was not requested")
local original, original_rev = managed.text, managed.rev
local replacement = original:gsub("é漢😀", "ê字🚀")
replace_in_buffer("é漢😀", "ê字🚀")
local edit_rev = expect_source(replacement, original_rev)
vim.cmd("normal u")
local undo_rev = expect_source(original, edit_rev)
vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<C-r>", true, false, true), "mx", false)
local redo_rev = expect_source(replacement, undo_rev)
mark({ "utf8", vim.json.encode({ text = replacement, rev = redo_rev }) })

wait_for(function() return phase() == "overlap" end, "overlap phase was not requested")
local peer_source = replacement:gsub("ê字🚀", "ø文文🦊")
local peer_rev = expect_source(peer_source, redo_rev)
local stale_error
local notify = vim.notify
vim.notify = function(message, ...)
  if tostring(message):find("stale edit overlaps a concurrent change", 1, true) then
    stale_error = tostring(message)
  end
  return notify(message, ...)
end
-- Retain the pre-peer snapshot for the outgoing edit to model a delayed
-- change notification. The buffer event and the recovery RPCs remain real.
managed.text, managed.rev = replacement, redo_rev
replace_in_buffer("ø文文🦊", "local draft")
local recovered = peer_source:gsub("ø文文🦊", "ø文文🦊local draft")
local recovered_rev = expect_source(recovered, peer_rev)
vim.notify = notify
assert(stale_error, "the stale edit did not take the overlap rejection path")
mark({ "recovered", vim.json.encode({ text = recovered, rev = recovered_rev }) })

local tracked = assert(vim.env.LIBREPAPER_NVIM_TRACKED)
wait_for(function() return managed.text:find(tracked, 1, true) ~= nil end, "tracked insertion did not reach Neovim")
local with_tracked, tracked_rev = managed.text, managed.rev
local first, last = with_tracked:find(tracked, 1, true)
assert(with_tracked:sub(1, first - 1) .. with_tracked:sub(last + 1) == recovered)
local function tracked_phase(name, action, expected)
  wait_for(function() return phase() == name end, name .. " was not requested")
  action()
  tracked_rev = expect_source(expected, tracked_rev)
  local saved
  lp.rpc("save", {}, function(result, err)
    assert(not err, err)
    saved = result
  end)
  wait_for(function() return saved ~= nil end, name .. " did not persist")
  wait_for(function() return lp.status() == "synced" end, name .. " did not sync after " .. saved.state)
  mark({ name })
end
tracked_phase("tracked-delete", function() replace_in_buffer(tracked, "") end, recovered)
tracked_phase("tracked-undo", function() vim.cmd("normal u") end, with_tracked)
tracked_phase("tracked-redo", function() vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes("<C-r>", true, false, true), "mx", false) end, recovered)
tracked_phase("tracked-restore", function() vim.cmd("normal u") end, with_tracked)

wait_for(function() return phase() == "save" end, "save phase was not requested")
vim.cmd("write")
wait_for(function() return lp.status() == "synced" end, "Neovim save did not become synced")
local named = false
lp.rpc("presence", { name = "Neovim trace", file = entry.id, offset = 0 }, function(_, err)
  assert(not err, err)
  named = true
end)
wait_for(function() return named end, "Neovim did not identify its caret")
mark({ "saved", lp.status(), marker_text(buffer_text()) })
wait_for(function() return phase() == "continue" end, "continue phase was not requested")

-- Directory commands operate on a newly added project buffer and must retain
-- its CRDT file id while changing its project-relative path.
vim.cmd("LPFile add headless-added.md")
local added
lp.rpc("files", {}, function(result, err)
  assert(not err, err)
  for _, item in ipairs(result or {}) do
    if item.path == "headless-added.md" then added = item end
  end
end)
wait_for(function()
  return added ~= nil
end, "LPFile add did not create a project file")
local added_id = added.id
wait_for(function() return lp.file() == added_id end, "LPFile add did not open the new project buffer")
vim.cmd("LPFile rename headless-renamed.md")
local renamed = false
lp.rpc("files", {}, function(result, err)
  assert(not err, err)
  for _, item in ipairs(result or {}) do
    if item.id == added_id and item.path == "headless-renamed.md" then renamed = true end
  end
end)
wait_for(function()
  return renamed
end, "LPFile rename did not update the project path")
vim.cmd("LPFile move headless/moved.md")
local moved = false
lp.rpc("files", {}, function(result, err)
  assert(not err, err)
  for _, item in ipairs(result or {}) do
    if item.id == added_id and item.path == "headless/moved.md" then moved = true end
  end
end)
wait_for(function() return moved end, "LPFile move did not update the project path")

-- Return to the browser-visible source before quitting and publish its caret
-- explicitly.  The marker is written only after the bridge accepted this
-- presence, so the browser can distinguish it from an older session.
vim.api.nvim_set_current_buf(buffer)
vim.api.nvim_win_set_cursor(0, { 1, 0 })
local caret_published = false
lp.rpc("presence", { name = "Neovim final", file = entry.id, offset = 0, selection_end = 0 }, function(_, err)
  assert(not err, err)
  caret_published = true
end)
wait_for(function() return caret_published end, "Neovim did not publish its final caret")
mark({ "caret-ready" })
wait_for(function() return phase() == "quit" end, "quit phase was not requested")
print("headless Neovim bridge acceptance passed")
vim.cmd("qa!")
