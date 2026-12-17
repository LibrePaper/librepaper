import { latexEnvironment } from "./advanced.js";
import { balancedGroupEnd } from "./inline-scanner.js";

function group(source, at) {
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  if (source[at] !== "{") return null;
  const to = balancedGroupEnd(source, at, "{", "}");
  return to == null ? null : { from: at + 1, to: to - 1, end: to };
}
function paragraph(source, range, parseInline) {
  const raw = source.slice(range.from, range.to);
  return { type: "paragraph", attrs: { raw, format: "latex", layoutLabel: range.label || "" }, content: parseInline(raw) };
}
function trimmedRange(source, from, to) {
  let start = from, end = to;
  while (start < end && /\s/.test(source[start])) start++;
  const layoutTail = /(?:\r?\n[ \t]*)+$/.exec(source.slice(start, end))?.[0] || "";
  end -= layoutTail.length;
  return start < end ? { from: start, to: end } : null;
}
function layout(source, ranges, parseInline, environment) {
  return {
    type: "container",
    attrs: { environment: `latex-layout-${environment}`, raw: source, format: "latex", sourceRanges: ranges.map(({ from, to }) => [from, to]) },
    content: ranges.map(range => paragraph(source, range, parseInline)),
  };
}

function parseBeamerFrame(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const frame = latexEnvironment(source, leading);
  if (!frame || frame.environment !== "frame" || source.slice(frame.end).trim()) return null;
  let cursor = frame.openEnd, plain = false;
  while (/[ \t\r\n]/.test(source[cursor] || "")) cursor++;
  if (source[cursor] === "[") {
    const end = balancedGroupEnd(source, cursor, "[", "]");
    if (end == null) return null;
    plain = source.slice(cursor + 1, end - 1).split(",").some(option => option.trim() === "plain");
    cursor = end;
    while (/[ \t\r\n]/.test(source[cursor] || "")) cursor++;
  }
  const title = group(source, cursor);
  if (!title) {
    if (!plain) return null;
    const body = source.slice(cursor, frame.closeStart);
    const decorations = new Set(["centering", "raggedleft", "raggedright", "Huge", "huge", "LARGE", "Large", "large", "normalsize", "small", "footnotesize", "scriptsize", "tiny", "bfseries", "itshape", "sffamily", "ttfamily", "rmfamily", "normalfont"]);
    let at = 0, count = 0;
    while (at < body.length) {
      while (/[ \t\r\n]/.test(body[at] || "")) at++;
      const command = /^\\([A-Za-z@]+)(?![A-Za-z@])/.exec(body.slice(at));
      if (!command) break;
      if (!decorations.has(command[1])) return null;
      at += command[0].length;
      count++;
    }
    if (!count) return null;
    const text = trimmedRange(body, at, body.length);
    if (!text) return null;
    const value = body.slice(text.from, text.to);
    if (!value.trim() || /[\\{}%$]/.test(value)) return null;
    const from = cursor + text.from;
    return layout(source, [{ from, to: cursor + text.to }], parseInline, "beamer-frame");
  }
  const ranges = [{ from: title.from, to: title.to }];
  let bodyStart = title.end;
  const subtitleAt = source.indexOf("\\framesubtitle", bodyStart);
  if (subtitleAt >= 0 && subtitleAt < frame.closeStart) {
    if (source.slice(bodyStart, subtitleAt).trim()) return null;
    const at = subtitleAt + "\\framesubtitle".length;
    const subtitle = group(source, at);
    if (!subtitle || subtitle.end > frame.closeStart) return null;
    ranges.push({ from: subtitle.from, to: subtitle.to });
    bodyStart = subtitle.end;
  }
  const body = source.slice(bodyStart, frame.closeStart);
  const bodyOffset = bodyStart;
  const columns = /\\begin\{columns\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{columns\}/.exec(body);
  if (columns) {
    if (body.slice(0, columns.index).trim() || body.slice(columns.index + columns[0].length).trim()) return null;
    const pattern = /\\begin\{column\}\s*\{[^{}]+\}([\s\S]*?)\\end\{column\}/g;
    let match, count = 0, cursor = 0;
    while ((match = pattern.exec(columns[1]))) {
      if (columns[1].slice(cursor, match.index).trim()) return null;
      const content = match[1];
      const bodyFrom = match.index + match[0].length - "\\end{column}".length - content.length;
      const trimmed = trimmedRange(content, 0, content.length);
      if (!trimmed || /\\(?:begin|end|input|include|write18|verb|lstinline)\b/.test(content)) return null;
      const from = bodyOffset + columns.index + columns[0].indexOf(columns[1]) + bodyFrom + trimmed.from;
      ranges.push({ from, to: from + trimmed.to - trimmed.from });
      count++;
      cursor = match.index + match[0].length;
    }
    if (columns[1].slice(cursor).trim()) return null;
    return count === 2 ? layout(source, ranges, parseInline, "beamer-columns") : null;
  }
  const block = /\\begin\{(block|alertblock|exampleblock)\}\s*\{/.exec(body);
  if (block) {
    const heading = group(body, block.index + block[0].length - 1);
    if (!heading) return null;
    ranges.push({ from: bodyOffset + heading.from, to: bodyOffset + heading.to });
    const endMarker = `\\end{${block[1]}}`;
    const end = body.indexOf(endMarker, heading.end);
    if (end < 0 || body.slice(0, block.index).trim() || body.slice(end + endMarker.length).trim()) return null;
    const tail = body.slice(heading.end, end);
    const trimmed = trimmedRange(tail, 0, tail.length);
    if (!trimmed || /\\(?:begin|end|input|include|write18|verb|lstinline)\b/.test(tail)) return null;
    const from = bodyOffset + heading.end + trimmed.from;
    ranges.push({ from, to: bodyOffset + heading.end + trimmed.to });
    return layout(source, ranges, parseInline, "beamer-block");
  }
  const list = /\\begin\{itemize\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{itemize\}/.exec(body);
  if (list && list[0].startsWith("\\begin{itemize}[<")) {
    if (body.slice(0, list.index).trim() || body.slice(list.index + list[0].length).trim()) return null;
    const items = /\\item\b(?:[ \t]*(?:\r?\n[ \t]*)?\[[^\]]*\])?\s*(?:\{\})?([\s\S]*?)(?=\\item\b|$)/g;
    let match, count = 0, cursor = 0;
    while ((match = items.exec(list[1]))) {
      if (list[1].slice(cursor, match.index).trim()) return null;
      const text = match[1];
      const trimmed = trimmedRange(text, 0, text.length);
      if (!trimmed || /\\(?:begin|end|input|include|write18|verb|lstinline)\b/.test(text)) return null;
      const from = bodyOffset + list.index + list[0].indexOf(list[1]) + match.index + match[0].length - text.length + trimmed.from;
      ranges.push({ from, to: from + trimmed.to - trimmed.from });
      count++;
      cursor = match.index + match[0].length;
    }
    if (list[1].slice(cursor).trim()) return null;
    return count ? layout(source, ranges, parseInline, "beamer-itemize") : null;
  }
  const note = /\\note\s*\{/.exec(body);
  if (note) {
    const noteGroup = group(body, note.index + note[0].length - 1);
    if (!noteGroup || body.slice(noteGroup.end).trim()) return null;
    const before = trimmedRange(body, 0, note.index);
    const noted = trimmedRange(body, noteGroup.from, noteGroup.to);
    if (before) ranges.push({ from: bodyOffset + before.from, to: bodyOffset + before.to });
    if (noted) ranges.push({ from: bodyOffset + noted.from, to: bodyOffset + noted.to });
    return layout(source, ranges, parseInline, "beamer-note");
  }
  const visibleBody = trimmedRange(source, bodyStart, frame.closeStart);
  if (subtitleAt >= 0 && visibleBody && !/\\(?:begin|end|input|include|write18|verb|lstinline)\b/.test(source.slice(visibleBody.from, visibleBody.to))) {
    ranges.push(visibleBody);
    return layout(source, ranges, parseInline, "beamer-frame");
  }
  return null;
}

function addRange(source, ranges, from, to, label = "") {
  while (from < to && /[ \t\r\n]/.test(source[from])) from++;
  if (from <= to) ranges.push({ from, to, label });
}

function lineGroup(line, at) {
  while (/[ \t]/.test(line[at] || "")) at++;
  if (line[at] !== "{") return null;
  const end = balancedGroupEnd(line, at, "{", "}");
  return end == null ? null : { from: at + 1, to: end - 1, end };
}

function parseAlgorithmic(source, env, caption, bodyRange, parseInline) {
  if (!/^\s*(?:\[[^\]]*\])?\s*$/.test(source.slice(env.openEnd, source.indexOf("\\caption", env.openEnd))) ||
      !/^\s*(?:\\label\s*\{[^{}]*\}\s*)*$/.test(source.slice(caption.end, bodyRange.start)) ||
      source.slice(bodyRange.end, env.closeStart).trim()) return null;
  const ranges = [{ from: caption.from, to: caption.to }];
  const body = source.slice(bodyRange.openEnd, bodyRange.closeStart);
  let offset = /^\[\d+\]/.exec(body)?.[0].length || 0;
  const bodyLines = body.slice(offset).match(/[^\n]*\n|[^\n]+$/g) || [];
  for (const line of bodyLines) {
    const localStart = offset;
    const localEnd = localStart + line.replace(/\r?\n$/, "").length;
    const content = line.slice(0, line.replace(/\r?\n$/, "").length);
    const leading = content.search(/\S/);
    if (leading < 0) { offset += line.length; continue; }
    const trim = content.slice(leading);
    const command = /^\\([A-Za-z]+)\b/.exec(trim);
    if (!command) return null;
    const name = command[1];
    let cursor = leading + command[0].length;
    const absolute = index => bodyRange.openEnd + localStart + index;
    const addLocal = (from, to, label = "") => addRange(source, ranges, absolute(from), absolute(to), label);
    const nextGroup = at => lineGroup(content, at);
    const noTail = at => !content.slice(at).trim();

    if (["EndFor", "EndIf", "EndWhile", "EndFunction", "Else"].includes(name)) {
      if (!noTail(cursor)) return null;
      ranges.push({ from: absolute(leading), to: absolute(leading), label: name });
      offset += line.length;
      continue;
    }
    if (["For", "ForAll", "If", "ElsIf", "While"].includes(name)) {
      const arg = nextGroup(cursor);
      if (!arg || !noTail(arg.end)) return null;
      addLocal(arg.from, arg.to, name);
      offset += line.length;
      continue;
    }
    if (name === "Function" || name === "Procedure") {
      const fn = nextGroup(cursor);
      if (!fn) return null;
      const args = nextGroup(fn.end);
      if (!args || !noTail(args.end)) return null;
      addLocal(fn.from, fn.to, name);
      addLocal(args.from, args.to);
      offset += line.length;
      continue;
    }
    if (name === "Comment") {
      const comment = nextGroup(cursor);
      if (!comment || !noTail(comment.end)) return null;
      addLocal(comment.from, comment.to, "Comment");
      offset += line.length;
      continue;
    }
    if (!["Require", "Ensure", "State", "Return"].includes(name)) return null;
    let label = name;
    if (name === "State") {
      const returned = /^\s*\\Return\b/.exec(content.slice(cursor));
      if (returned) { cursor += returned[0].length; label = "Return"; }
    }
    while (/[ \t]/.test(content[cursor] || "")) cursor++;
    const commentAt = content.indexOf("\\Comment", cursor);
    if (commentAt >= 0) {
      const before = cursor + content.slice(cursor, commentAt).replace(/[ \t]+$/, "").length;
      if (before > cursor) addLocal(cursor, before, label);
      const comment = nextGroup(commentAt + "\\Comment".length);
      if (!comment || !noTail(comment.end)) return null;
      addLocal(comment.from, comment.to, "Comment");
    } else if (localEnd > localStart + cursor) {
      addLocal(cursor, localEnd - localStart, label);
    }
    offset += line.length;
  }
  return ranges.length > 1 ? layout(source, ranges, parseInline, "algorithm-algpseudocode") : null;
}

function parseAlgorithm2e(source, env, caption, parseInline) {
  const ranges = [{ from: caption.from, to: caption.to }];
  const bodyStart = env.openEnd, bodyEnd = env.closeStart;
  const body = source.slice(bodyStart, bodyEnd);
  const masked = new Uint8Array(body.length);
  const hide = (from, to) => { for (let i = Math.max(0, from); i < Math.min(body.length, to); i++) masked[i] = 1; };
  const captionAt = source.indexOf("\\caption", bodyStart);
  if (captionAt < 0 || captionAt >= bodyEnd) return null;
  hide(captionAt - bodyStart, caption.end - bodyStart);
  const option = /^\s*\[[^\]]*\]\s*/.exec(body);
  if (option) hide(0, option[0].length);
  const args = [];
  for (const match of body.matchAll(/\\(KwIn|KwOut)\s*\{/g)) {
    const open = match.index + match[0].lastIndexOf("{");
    const end = balancedGroupEnd(body, open, "{", "}");
    if (end == null) return null;
    const label = match[1] === "KwIn" ? "Input" : "Output";
    ranges.push({ from: bodyStart + open + 1, to: bodyStart + end - 1, label });
    hide(match.index, end);
    args.push([open + 1, end - 1]);
  }
  const branches = [];
  for (const match of body.matchAll(/\\eIf\b/g)) {
    const condition = group(body, match.index + match[0].length);
    if (!condition) return null;
    const thenGroup = group(body, condition.end);
    const elseGroup = thenGroup && group(body, thenGroup.end);
    if (!thenGroup || !elseGroup) return null;
    branches.push([thenGroup.from, thenGroup.to, "Then"], [elseGroup.from, elseGroup.to, "Else"]);
  }
  const commands = /\\(?:SetAlgoLined|ForAll|For|KwTo|While|eIf)\b|\\;/g;
  for (const match of body.matchAll(commands)) hide(match.index, match.index + match[0].length);
  for (let i = 0; i < body.length; i++) if (body[i] === "{" || body[i] === "}") hide(i, i + 1);
  for (const match of body.matchAll(/\$[^$\r\n]+\$/g)) {
    if (args.some(([from, to]) => match.index >= from && match.index + match[0].length <= to)) continue;
    const lineStart = body.lastIndexOf("\n", match.index - 1) + 1;
    const before = body.slice(lineStart, match.index);
    const control = /\\(ForAll|For|While|eIf)\b/.exec(before)?.[1];
    const branch = branches.find(([from, to]) => match.index >= from && match.index + match[0].length <= to);
    const label = branch?.[2] || (/\\KwTo\b/.test(before) ? "To" : control === "eIf" ? "If" : control || "");
    ranges.push({ from: bodyStart + match.index, to: bodyStart + match.index + match[0].length, label });
    hide(match.index, match.index + match[0].length);
  }
  const residual = body.split("").filter((char, i) => !masked[i]).join("");
  if (residual.trim()) return null;
  let braceDepth = 0, escapedBrace = false;
  for (const char of body) {
    if (escapedBrace) { escapedBrace = false; continue; }
    if (char === "\\") { escapedBrace = true; continue; }
    if (char === "{") braceDepth++;
    else if (char === "}" && --braceDepth < 0) return null;
  }
  if (braceDepth !== 0) return null;
  ranges.sort((left, right) => left.from - right.from || left.to - right.to);
  if (ranges.some((range, i) => i && range.from < ranges[i - 1].to)) return null;
  return ranges.length > 1 ? layout(source, ranges, parseInline, "algorithm-algorithm2e") : null;
}

function parseAlgorithm(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const env = latexEnvironment(source, leading);
  if (!env || env.environment !== "algorithm" || source.slice(env.end).trim()) return null;
  const captionAt = source.indexOf("\\caption", env.openEnd);
  const cap = captionAt >= 0 ? group(source, captionAt + "\\caption".length) : null;
  if (!cap || captionAt > env.closeStart) return null;
  const bodyOpen = source.indexOf("\\begin{algorithmic}", env.openEnd);
  const bodyRange = bodyOpen < 0 ? null : latexEnvironment(source, bodyOpen);
  if (!bodyRange || bodyRange.environment !== "algorithmic" || bodyRange.end > env.closeStart) {
    return parseAlgorithm2e(source, env, cap, parseInline);
  }
  if (source.slice(bodyRange.end, env.closeStart).trim()) return null;
  if (!/^\s*(?:\\label\s*\{[^{}]*\}\s*)*$/.test(source.slice(cap.end, bodyOpen))) return null;
  return parseAlgorithmic(source, env, cap, bodyRange, parseInline);
}
export function parseLatexBeamerOrAlgorithm(source, parseInline) {
  return parseBeamerFrame(source, parseInline) || parseAlgorithm(source, parseInline);
}
