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
  let cursor = frame.openEnd;
  while (/[ \t\r\n]/.test(source[cursor] || "")) cursor++;
  if (source[cursor] === "[") {
    const end = source.indexOf("]", cursor + 1);
    if (end < 0) return null;
    cursor = end + 1;
    while (/[ \t\r\n]/.test(source[cursor] || "")) cursor++;
  }
  const title = group(source, cursor);
  if (!title) return null;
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
  const block = /\\begin\{block\}\s*\{/.exec(body);
  if (block) {
    const heading = group(body, block.index + block[0].length - 1);
    if (!heading) return null;
    ranges.push({ from: bodyOffset + heading.from, to: bodyOffset + heading.to });
    const end = body.indexOf("\\end{block}", heading.end);
    if (end < 0 || body.slice(0, block.index).trim() || body.slice(end + "\\end{block}".length).trim()) return null;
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
    const items = /\\item\b(?:\[[^\]]*\])?\s*([\s\S]*?)(?=\\item\b|$)/g;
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

function parseAlgorithm(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const env = latexEnvironment(source, leading);
  if (!env || env.environment !== "algorithm" || source.slice(env.end).trim()) return null;
  const captionAt = source.indexOf("\\caption", env.openEnd);
  const cap = captionAt >= 0 ? group(source, captionAt + "\\caption".length) : null;
  const bodyOpen = source.indexOf("\\begin{algorithmic}", env.openEnd);
  const bodyRange = bodyOpen < 0 ? null : latexEnvironment(source, bodyOpen);
  if (!cap || !bodyRange || bodyRange.environment !== "algorithmic" || bodyRange.end > env.closeStart) return null;
  if (!/^\s*(?:\[[^\]]*\])?\s*$/.test(source.slice(env.openEnd, captionAt)) ||
      source.slice(bodyRange.end, env.closeStart).trim()) return null;
  const ranges = [{ from: cap.from, to: cap.to }];
  if (!/^(?:\s*\\label\s*\{[^{}]*\}\s*)*$/.test(source.slice(cap.end, bodyOpen))) return null;
  const body = source.slice(bodyRange.openEnd, bodyRange.closeStart);
  let offset = /^\[\d+\]/.exec(body)?.[0].length || 0;
  for (const line of body.slice(offset).match(/[^\n]*\n|[^\n]+$/g) || []) {
    const trim = line.trim();
    if (!trim) { offset += line.length; continue; }
    const directive = /^\\(Require|Ensure|State|For|EndFor|Return)\b/.exec(trim);
    if (!directive) return null;
    let valueAt = line.indexOf(trim) + directive[0].length;
    if (directive[1] === "EndFor") {
      if (line.slice(valueAt).trim()) return null;
      const labelAt = bodyRange.openEnd + offset + line.indexOf(trim) + directive[0].length;
      ranges.push({ from: labelAt, to: labelAt, label: "EndFor" });
      offset += line.length;
      continue;
    }
    let layoutLabel = directive[1];
    if (directive[1] === "State") {
      const returned = /^\s*\\Return\b/.exec(line.slice(valueAt));
      if (returned) { valueAt += returned[0].length; layoutLabel = "Return"; }
    }
    let valueTo = line.length - (/\r?\n$/.exec(line)?.[0].length || 0);
    if (directive[1] === "For") {
      while (/\s/.test(line[valueAt] || "")) valueAt++;
      if (line[valueAt] !== "{") return null;
      const end = balancedGroupEnd(line, valueAt, "{", "}");
      if (end == null || line.slice(end).trim()) return null;
      valueTo = end - 1;
      valueAt++;
    }
    while (/[ \t]/.test(line[valueAt] || "")) valueAt++;
    if (valueTo > valueAt) ranges.push({ from: bodyRange.openEnd + offset + valueAt, to: bodyRange.openEnd + offset + valueTo, label: layoutLabel });
    offset += line.length;
  }
  return ranges.length > 1 ? layout(source, ranges, parseInline, "algorithm-algpseudocode") : null;
}

export function parseLatexBeamerOrAlgorithm(source, parseInline) {
  return parseBeamerFrame(source, parseInline) || parseAlgorithm(source, parseInline);
}
