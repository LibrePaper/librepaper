// Fragment extraction for latex-fragments.mjs. This is a MEASUREMENT
// APPROXIMATION, not the product algorithm: a brace-matching scan that is good
// enough to build realistic stand-alone fragments from real papers.

const DEFINERS = ["newcommand", "renewcommand", "providecommand", "DeclareMathOperator", "newtheorem", "newenvironment", "def"];
const SKIP_START = /^\s*\\(?:begin\{(?:figure|table)|section|input|include|maketitle|bibliography)/;

/** Index just past the balanced group opening at `i` (text[i] is the opener), or -1. */
function skipGroup(text, i, open, close) {
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "%") { while (i < text.length && text[i] !== "\n") i++; }
    else if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
  }
  return -1;
}

/** Top-level definitions in `body`: [{start, end, text}] (brace depth 0 only). */
export function findDefinitions(body) {
  const found = [];
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "%") { while (i < body.length && body[i] !== "\n") i++; continue; }
    if (c === "{") { depth++; continue; }
    if (c === "}") { depth = Math.max(0, depth - 1); continue; }
    if (c !== "\\") continue;
    const name = /^[A-Za-z]+/.exec(body.slice(i + 1, i + 40))?.[0];
    if (!name) { i++; continue; }
    if (depth !== 0 || !DEFINERS.includes(name)) { i += name.length; continue; }
    let j = i + 1 + name.length;
    if (body[j] === "*") j++;
    if (name === "def") {
      // \def\name<parameter text>{body}
      const k = body.indexOf("{", j);
      if (k < 0) break;
      const end = skipGroup(body, k, "{", "}");
      if (end < 0) break;
      found.push({ start: i, end, text: body.slice(i, end) });
      i = end - 1;
      continue;
    }
    // Command name (braced or a control sequence), then any run of [..] and {..} arguments.
    const fixed = name === "newtheorem" ? 4 : name === "DeclareMathOperator" ? 2 : name === "newenvironment" ? 3 : 2;
    let end = j, groups = 0, ok = true;
    for (;;) {
      let k = end;
      while (/\s/.test(body[k] ?? "")) k++;
      let next = -1;
      if (body[k] === "{") next = skipGroup(body, k, "{", "}");
      else if (body[k] === "[") next = skipGroup(body, k, "[", "]");
      else if (groups === 0 && body[k] === "\\") { next = k + 1 + (/^[A-Za-z]+/.exec(body.slice(k + 1))?.[0].length || 1); }
      else break;
      if (next < 0) { ok = false; break; }
      end = next; groups++;
      // newtheorem takes at most {a}[b]{c}[d]; stop once a fourth part is read
      if (groups >= fixed + 2) break;
    }
    if (ok && groups >= 2) found.push({ start: i, end, text: body.slice(i, end) });
    i = Math.max(i, end - 1);
  }
  return found;
}

const balanced = (t) => {
  let d = 0;
  for (let i = 0; i < t.length; i++) { if (t[i] === "\\") i++; else if (t[i] === "{") d++; else if (t[i] === "}" && --d < 0) return false; }
  const b = (t.match(/\\begin\{/g) || []).length, e = (t.match(/\\end\{/g) || []).length;
  return d === 0 && b === e;
};

/**
 * Splits a main file into preamble, closing tail and up to `count` sampled
 * paragraphs, each with the body definitions that appear before it.
 */
export function extractFragments(source, count) {
  const begin = source.indexOf("\\begin{document}");
  const end = source.lastIndexOf("\\end{document}");
  if (begin < 0 || end < begin) throw new Error("main file has no \\begin{document} ... \\end{document}");
  const bodyStart = begin + "\\begin{document}".length;
  const body = source.slice(bodyStart, end);
  const definitions = findDefinitions(body);
  const chunks = [];
  let last = 0;
  for (const m of [...body.matchAll(/\n[ \t]*\n/g), { index: body.length, 0: "" }]) {
    chunks.push({ offset: last, text: body.slice(last, m.index).trim() });
    last = m.index + m[0].length;
  }
  const prose = chunks.filter((c) => c.text.length >= 80 && !SKIP_START.test(c.text) && !c.text.startsWith("%") && balanced(c.text));
  const picked = prose.length <= count ? prose
    : Array.from({ length: count }, (_, k) => prose[Math.floor(((k + 0.5) * prose.length) / count)]);
  return {
    preamble: source.slice(0, begin),
    tail: "\\end{document}\n",
    definitionCount: definitions.length,
    fragments: picked.map((c) => ({
      offset: c.offset,
      text: c.text,
      definitions: definitions.filter((d) => d.end <= c.offset).map((d) => d.text),
    })),
  };
}
