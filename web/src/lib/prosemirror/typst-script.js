function escaped(source, index) {
  let slashes = 0;
  for (let at = index - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
  return slashes % 2 === 1;
}

function skipString(source, start) {
  for (let at = start + 1; at < source.length; at++) {
    if (source[at] === "\\") { at++; continue; }
    if (source[at] === '"') return at + 1;
  }
  return null;
}

function balancedBlock(source, start, open = "[") {
  if (source[start] !== open) return null;
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  for (let at = start; at < source.length;) {
    if (source[at] === '"') {
      at = skipString(source, at);
      if (at == null) return null;
      continue;
    }
    if (source.startsWith("//", at)) {
      const newline = source.indexOf("\n", at + 2);
      at = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source[at] === "\\") { at += 2; continue; }
    if (source[at] === open) depth++;
    else if (source[at] === close) {
      depth--;
      if (depth === 0) return at + 1;
    }
    at++;
  }
  return null;
}

function scriptBraceEnd(source, start) {
  if (!source.startsWith("#{", start)) return null;
  return balancedBlock(source, start + 1, "{");
}

function skipSpace(source, start) {
  let at = start;
  while (/\s/.test(source[at] || "\0")) at++;
  return at;
}

function ifEnd(source, start, depth = 0, hash = true) {
  const keyword = hash ? "#if" : "if";
  if (depth > 32 || !new RegExp(`^${keyword}\\b`).test(source.slice(start))) return null;
  let at = start + keyword.length, parens = 0, braces = 0;
  let branch = -1;
  while (at < source.length) {
    if (/^(?:\r?\n)[ \t]*(?:\r?\n)/.test(source.slice(at))) return null;
    if (source[at] === '"') {
      at = skipString(source, at);
      if (at == null) return null;
      continue;
    }
    if (source.startsWith("//", at)) {
      const newline = source.indexOf("\n", at + 2);
      at = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source[at] === "\\") { at += 2; continue; }
    if (source[at] === "(") parens++;
    else if (source[at] === ")") parens = Math.max(0, parens - 1);
    else if (source[at] === "{") braces++;
    else if (source[at] === "}") braces = Math.max(0, braces - 1);
    else if (source[at] === "[" && parens === 0 && braces === 0 && /\s/.test(source[at - 1] || "\0")) {
      branch = at;
      break;
    }
    at++;
  }
  if (branch < 0) return null;
  let end = balancedBlock(source, branch);
  if (end == null) return null;
  const after = skipSpace(source, end);
  if (/\r?\n[ \t]*\r?\n/.test(source.slice(end, after))) return end;
  if (!/^else\b/.test(source.slice(after))) return end;
  at = skipSpace(source, after + 4);
  if (/\r?\n[ \t]*\r?\n/.test(source.slice(after + 4, at))) return end;
  if (/^if\b/.test(source.slice(at))) return ifEnd(source, at, depth + 1, false);
  if (/^#if\b/.test(source.slice(at))) return ifEnd(source, at, depth + 1, true);
  if (source[at] !== "[") return end;
  end = balancedBlock(source, at);
  return end;
}

// A loop's header is code; only a top-level content/code block ends it.
function loopEnd(source, start) {
  const match = /^#(?:context\s+for|while)(?![\w-])/.exec(source.slice(start));
  if (!match) return null;
  let at = start + match[0].length, parens = 0;
  while (at < source.length) {
    if (/^(?:\r?\n)[ \t]*(?:\r?\n)/.test(source.slice(at))) return null;
    if (source[at] === '"') {
      at = skipString(source, at);
      if (at == null) return null;
      continue;
    }
    if (source.startsWith("//", at)) {
      const newline = source.indexOf("\n", at + 2);
      at = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source[at] === "\\") { at += 2; continue; }
    if (source[at] === "(") parens++;
    else if (source[at] === ")") parens = Math.max(0, parens - 1);
    else if (parens === 0 && (source[at] === "[" || source[at] === "{")) {
      return balancedBlock(source, at, source[at]);
    }
    at++;
  }
  return null;
}

/** Find bounded Typst code blocks and if/else expressions without consuming adjacent prose. */
export function scanTypstScripts(source) {
  const ranges = [];
  for (let at = 0; at < source.length;) {
    if (source[at] === '"') {
      at = skipString(source, at) ?? source.length;
      continue;
    }
    if (source.startsWith("//", at)) {
      const newline = source.indexOf("\n", at + 2);
      at = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source[at] !== "#" || escaped(source, at)) { at++; continue; }
    const end = source.startsWith("#{", at) ? scriptBraceEnd(source, at) : (loopEnd(source, at) ?? ifEnd(source, at));
    if (end == null) { at++; continue; }
    ranges.push({ from: at, to: end, value: source.slice(at, end) });
    at = end;
  }
  return ranges;
}
