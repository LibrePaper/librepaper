const pairs = { "(": ")", "[": "]", "{": "}" };
const name = /^[\p{L}_][\p{L}\p{N}_-]*/u;
const label = /^<[\p{L}\p{N}_][\p{L}\p{N}_.:-]*>/u;
const shorthand = [["---", "—"], ["--", "–"], ["...", "…"], ["-?", "\u00ad"], ["~", "\u00a0"]];

/** Bounded mixed groups, with code strings and already-proven comment spans. */
function groupEnd(source, from, limit, comments) {
  if (from >= limit || !pairs[source[from]]) return null;
  const stack = [pairs[source[from]]];
  let quoted = false;
  for (let at = from + 1; at < limit; at++) {
    if (source[at] === "\\") { at++; continue; }
    if (quoted) { if (source[at] === '"') quoted = false; continue; }
    if (comments.has(at)) { at = comments.get(at) - 1; continue; }
    if (source[at] === '"' && stack.at(-1) !== "]") { quoted = true; continue; }
    if (pairs[source[at]]) stack.push(pairs[source[at]]);
    else if (/[)\]}]/.test(source[at])) {
      if (stack.pop() !== source[at]) return null;
      if (!stack.length) return at + 1;
    }
  }
  return null;
}
function labelEnd(source, from, limit) {
  const gap = /^[ \t]*(?:\r?\n[ \t]*)?/.exec(source.slice(from, limit))[0].length;
  const match = label.exec(source.slice(from + gap, limit));
  return match ? from + gap + match[0].length : from;
}
function expressionEnd(source, from, limit, comments) {
  if (from >= limit) return from;
  let at = from;
  const first = name.exec(source.slice(at, limit));
  if (first) at += first[0].length;
  else if (!pairs[source[at]]) return from;
  for (; at < limit;) {
    if (pairs[source[at]]) {
      const end = groupEnd(source, at, limit, comments);
      if (end == null) return null;
      at = end; continue;
    }
    if (source[at] === ".") {
      const member = name.exec(source.slice(at + 1, limit));
      if (member) { at += 1 + member[0].length; continue; }
    }
    break;
  }
  return at;
}

/** One native Typst token, without consuming following ordinary punctuation. */
export function typstTokenAt(source, from, limit, comments = new Map()) {
  const rest = source.slice(from, limit), char = source[from];
  if (char === "$") {
    let quoted = false;
    for (let at = from + 1; at < limit; at++) {
      if (source[at] === "\\") { at++; continue; }
      if (comments.has(at) && !quoted) { at = comments.get(at) - 1; continue; }
      if (source[at] === '"') { quoted = !quoted; continue; }
      if (!quoted && source[at] === "$") return { kind: "opaque", to: labelEnd(source, at + 1, limit), contentTo: at + 1 };
    }
    return null;
  }
  const ownLabel = label.exec(rest);
  if (ownLabel) return { kind: "hidden", to: from + ownLabel[0].length };
  for (const [spelling, value] of shorthand) if (rest.startsWith(spelling)) return { kind: "literal", to: from + spelling.length, value };
  if (char === "@") {
    const ref = /^@[\p{L}\p{N}_][\p{L}\p{N}_.:-]*/u.exec(rest);
    if (!ref) return null;
    let to = from + ref[0].replace(/[.:]+$/, "").length;
    if (to < limit && source[to] === "[") to = groupEnd(source, to, limit, comments) ?? to;
    return { kind: "opaque", to };
  }
  if (char === "#") {
    if (rest.startsWith("#link(")) {
      const call = groupEnd(source, from + 5, limit, comments);
      const target = call == null ? "" : source.slice(from + 6, call - 1).trim();
      if ((label.test(target) || /^"[^"\\\r\n]*"$/.test(target)) && call < limit && source[call] === "[") {
        const end = groupEnd(source, call, limit, comments);
        if (end != null && source[end - 1] === "]") return { kind: "prose", bodyFrom: call + 1, bodyTo: end - 1, to: labelEnd(source, end, limit) };
      }
    }
    let to;
    if (/^#context\b/.test(rest)) {
      const start = from + /^#context[ \t\r\n]*/.exec(rest)[0].length;
      to = expressionEnd(source, start, limit, comments);
    } else to = expressionEnd(source, from + 1, limit, comments);
    if (to == null) return null;
    if (to <= from + 1) return { kind: "opaque", to: from + 1 };
    if (to < limit && source[to] === ";") to++;
    // Label syntax belongs to the element produced by the invocation.
    return { kind: "opaque", to: labelEnd(source, to, limit), contentTo: to };
  }
  if (char === "\\" && /^[ \t]*(?:\r?\n|$)/.test(rest.slice(1))) return { kind: "hidden", to: from + 1 };
  if (char === ":" && /^[ \t]*\/[^:\r\n]*$/.test(source.slice(source.lastIndexOf("\n", from - 1) + 1, from))) {
    return { kind: "hidden", to: from + 1 };
  }
  if (char === "\n" || from === 0 || source[from - 1] === "\n") {
    const marker = /^(?:\r?\n)?[ \t]*(?:[-+] |\/ +)/.exec(rest);
    if (marker) return { kind: "hidden", to: from + marker[0].length };
  }
  return null;
}
