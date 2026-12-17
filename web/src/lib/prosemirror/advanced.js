import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { balancedGroupEnd } from "./inline-scanner.js";
import { fingerprint } from "./native.js";
import { latexItemLabelOpen, latexItemSeparator } from "./latex-item-text.js";

const listEnv = new Set(["itemize", "enumerate", "compactitem", "inparaenum"]);

function escaped(source, at) {
  let count = 0;
  for (let i = at - 1; i >= 0 && source[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

/** Find a balanced LaTeX environment, including nested environments and comments. */
export function latexEnvironment(source, start = 0) {
  const open = /^\\begin\{([^{}]+)\}/.exec(source.slice(start));
  if (!open) return null;
  const stack = [open[1]];
  const openEnd = start + open[0].length;
  // Code ends at its first own \end, whatever commands it shows.
  if (latexCodeEnvironmentPattern.test(open[0])) {
    const closeStart = source.indexOf(`\\end{${open[1]}}`, openEnd);
    return closeStart < 0 ? null : { environment: open[1], start, openEnd, closeStart, end: closeStart + open[1].length + 6 };
  }
  let at = openEnd;
  while (at < source.length) {
    if (source[at] === "%" && !escaped(source, at)) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source[at] !== "\\") { at++; continue; }
    const token = /^\\(begin|end)\{([^{}]+)\}/.exec(source.slice(at));
    if (!token) { at += 2; continue; }
    const [, direction, environment] = token;
    if (direction === "begin") stack.push(environment);
    else {
      if (stack.at(-1) !== environment) return null;
      stack.pop();
      if (!stack.length) return { environment: open[1], start, openEnd, closeStart: at, end: at + token[0].length };
    }
    at += token[0].length;
  }
  return null;
}

export function optionalLabelEnd(source, start) {
  if (source[start] !== "[") return start;
  let depth = 0, escapedChar = false;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (escapedChar) { escapedChar = false; continue; }
    if (char === "\\") { escapedChar = true; continue; }
    if (char === "[") depth++;
    else if (char === "]" && --depth === 0) return i + 1;
  }
  return null;
}

function nextEnvironmentStart(source, from) {
  for (let at = from; at < source.length; at++) {
    if (source[at] === "%" && !escaped(source, at)) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end;
      continue;
    }
    if (source[at] !== "\\") continue;
    if (/^\\begin\{[^{}]+\}/.test(source.slice(at))) return at;
    at++;
  }
  return -1;
}

/** Return top-level list item ranges; nested lists belong to their parent item. */
export function latexListParts(source) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const env = latexEnvironment(source, leading);
  if (!env || !listEnv.has(env.environment) || source.slice(env.end).trim()) return null;
  const items = [];
  let at = env.openEnd, options = "";
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  if (source[at] === "[") {
    const optionsEnd = optionalLabelEnd(source, at);
    if (optionsEnd == null) return null;
    options = source.slice(at + 1, optionsEnd - 1);
    const values = options.split(",").map(value => value.trim()).filter(Boolean);
    const alphaLabel = value => /^label\s*=\s*\(\\alph\*\)$/.test(value);
    const starts = values.filter(value => /^start\s*=\s*\d+$/.test(value));
    const resumes = values.filter(value => /^(?:resume|resume\*)$/.test(value));
    const alphaLabels = values.filter(alphaLabel);
    const valid = ["enumerate", "inparaenum"].includes(env.environment)
      ? values.every(value => /^start\s*=\s*\d+$/.test(value) || /^(?:resume|resume\*)$/.test(value) || /^(?:nosep|noitemsep)$/.test(value) || alphaLabel(value)) && starts.length <= 1 && resumes.length <= 1 && alphaLabels.length <= 1 && !(starts.length && resumes.length) && !(alphaLabels.length && values.length > 1)
      : values.every(value => /^(?:nosep|noitemsep)$/.test(value));
    if (options && !valid) return null;
    const start = starts.length ? Number(/^start\s*=\s*(\d+)$/.exec(starts[0])[1]) : null;
    if (start != null && (!Number.isSafeInteger(start) || start < 1)) return null;
    at = optionsEnd;
  }
  while (at < env.closeStart) {
    if (source[at] === "%" && !escaped(source, at)) {
      const end = source.indexOf("\n", at);
      at = end < 0 ? env.closeStart : end + 1;
      continue;
    }
    if (source[at] === "\\") {
      const nested = /^\\begin\{[^{}]+\}/.exec(source.slice(at));
      if (nested) {
        const range = latexEnvironment(source, at);
        if (!range || range.end > env.closeStart) return null;
        at = range.end;
        continue;
      }
      const item = /^\\item\b/.exec(source.slice(at));
      if (item) {
        let markerEnd = at + item[0].length;
        let label = null, labelFrom = null, labelTo = null;
        const labelOpen = latexItemLabelOpen.exec(source.slice(markerEnd, env.closeStart));
        if (labelOpen) {
          markerEnd += labelOpen[0].length - 1;
          const labelEnd = optionalLabelEnd(source, markerEnd);
          if (labelEnd == null) return null;
          label = source.slice(markerEnd + 1, labelEnd - 1);
          labelFrom = markerEnd + 1;
          labelTo = labelEnd - 1;
          markerEnd = labelEnd;
        }
        markerEnd += latexItemSeparator(source.slice(markerEnd, env.closeStart));
        if (source.startsWith("{}", markerEnd)) markerEnd += 2;
        items.push({ start: at, markerEnd, contentStart: markerEnd, label, labelFrom, labelTo, end: null, trailing: "" });
        at = markerEnd;
        continue;
      }
      at += 2;
      continue;
    }
    at++;
  }
  if (!items.length) return null;
  for (let index = 0; index < items.length; index++) {
    items[index].end = items[index + 1]?.start ?? env.closeStart;
    const body = source.slice(items[index].contentStart, items[index].end);
    // Keep horizontal whitespace with the editable paragraph. Only layout
    // newlines and following indentation belong to the item wrapper.
    items[index].trailing = /(?:\r?\n[ \t]*)+$/.exec(body)?.[0] || "";
  }
  const prefix = source.slice(env.openEnd, items[0].start);
  const normalizedPrefix = options ? prefix.replace(/\[[^\]]*\]/, "").trim() : prefix.trim();
  if (normalizedPrefix) return null;
  const optionValues = options ? options.split(",").map(value => value.trim()) : [];
  const start = optionValues.map(value => /^start\s*=\s*(\d+)$/.exec(value)).find(Boolean)?.[1];
  return {
    ...env, items, options,
    displayStart: start ? Number(start) : optionValues.some(value => /^(?:resume|resume\*)$/.test(value)) ? "resume" : ["enumerate", "inparaenum"].includes(env.environment) ? 1 : null,
    compact: optionValues.some(value => /^(?:nosep|noitemsep)$/.test(value)),
    prefixStart: env.openEnd, prefixEnd: items[0].start,
  };
}

function itemBlocks(source, parseInline, parseBlocks, parseList) {
  const blocks = [];
  let cursor = 0;
  while (cursor < source.length) {
    const begin = nextEnvironmentStart(source, cursor);
    if (begin < 0) {
      const rest = source.slice(cursor);
      const restBlocks = parseBlocks(rest);
      if (!rest.trim() && blocks.at(-1) && ["ordered_list", "bullet_list"].includes(blocks.at(-1).type)) {
        blocks.at(-1).attrs ||= {};
        blocks.at(-1).attrs.raw = String(blocks.at(-1).attrs.raw || "") + rest;
      } else blocks.push(...restBlocks);
      break;
    }
    if (begin > cursor) blocks.push(...parseBlocks(source.slice(cursor, begin)));
    const range = latexEnvironment(source, begin);
    if (!range) return null;
    const nestedRaw = source.slice(begin, range.end);
    const nested = listEnv.has(range.environment) ? parseList(nestedRaw) : parseBlocks(nestedRaw);
    if (!nested) return null;
    blocks.push(...(Array.isArray(nested) ? nested : [nested]));
    cursor = range.end;
  }
  if (!blocks.length) blocks.push({ type: "paragraph", content: [] });
  return blocks;
}

/** Parse nested enumerate/itemize nodes with exact source ownership. */
export function parseLatexList(source, { parseInline, parseBlocks, parseList, listState = null }) {
  const parts = latexListParts(source);
  if (!parts) return null;
  const depth = listState?.latexListDepth || 0;
  const counters = listState?.latexEnumerateCounters || (listState ? (listState.latexEnumerateCounters = []) : []);
  const displayStart = !(["enumerate", "inparaenum"].includes(parts.environment)) ? null
    : parts.displayStart === "resume" ? (counters[depth] || 0) + 1
      : parts.displayStart;
  if (listState) listState.latexListDepth = depth + 1;
  const items = [];
  try {
    for (const range of parts.items) {
      const body = source.slice(range.contentStart, range.end - range.trailing.length);
      const content = itemBlocks(body, parseInline, parseBlocks, parseList);
      if (!content) return null;
      if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph", content: [] });
      // Keep the blanks of an item that has nothing else.
      if (/^[ \t]+$/.test(body)) content[0].attrs = { raw: body, format: "latex", leading: body, trailing: "" };
      if (range.label != null) {
        const labelContent = parseInline(range.label) || [];
        const labelNode = { type: "paragraph", attrs: { raw: range.label, format: "latex", leading: "", trailing: "", original: "" }, content: labelContent };
        labelNode.attrs.original = fingerprint(labelNode);
        content.unshift(labelNode);
      }
      const marker = range.label == null ? source.slice(range.start, range.contentStart) : source.slice(range.start, range.labelFrom) + source.slice(range.labelTo, range.contentStart);
      items.push({ type: "list_item", attrs: { raw: source.slice(range.start, range.end), marker, hasLabel: range.label != null, trailing: range.trailing, format: "latex" }, content });
    }
  } finally {
    if (listState) listState.latexListDepth = depth;
  }
  if (["enumerate", "inparaenum"].includes(parts.environment) && listState) counters[depth] = displayStart + items.length - 1;
  return {
    type: ["enumerate", "inparaenum"].includes(parts.environment) ? "ordered_list" : "bullet_list",
    attrs: { raw: source, format: "latex", listOptions: parts.options, displayStart, compact: parts.compact }, content: items,
  };
}

/** Collect declared theorem environment names and their printed headings. */
export function latexTheoremDeclarations(source) {
  const declarations = new Map();
  const pattern = /\\newtheorem\*?\s*\{([^{}]+)\}(?:\s*\[[^\]]*\])?\s*\{([^{}]+)\}/g;
  for (const match of source.matchAll(pattern)) {
    if (source[match.index] === "%" && !escaped(source, match.index)) continue;
    declarations.set(match[1], match[2]);
  }
  return declarations;
}

/** Literal code environments: their lines must stay source, never editable prose. */
export const latexCodeEnvironmentPattern = /\\begin\{(?:verbatim\*?|lstlisting\*?|minted|comment|tcblisting|Verbatim\*?|filecontents\*?)\}/;

/** Parse a theorem-like LaTeX wrapper once its complete range is known. */
export function parseLatexContainer(source, declarations, parseBlocks) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const opening = /^\\begin\{([^{}]+)\}/.exec(source.slice(leading));
  if (!opening) return null;
  const environment = opening[1];
  const builtin = new Set(["abstract", "keyword", "keywords", "IEEEkeywords", "questions", "parts", "choices", "oneparchoices", "solution", "proof", "theorem", "lemma", "proposition", "corollary", "definition", "example", "assumption", "appendices", "refsection"]);
  const tutorialExample = environment === "ltgexample" || environment === "LTXexample";
  if (!builtin.has(environment) && !declarations?.has(environment)) return null;
  // A declared environment without a title argument takes no [..] after \begin.
  const declaration = declarations.get(environment);
  const untitled = !builtin.has(environment) && declaration === null;
  const range = latexEnvironment(source, leading);
  if (!range || source.slice(range.end).trim()) return null;
  let at = leading + opening[0].length, title = "";
  let titleAt = at;
  if (environment !== "questions") while (/[ \t\r\n]/.test(source[titleAt] || "")) titleAt++;
  // Keep whitespace before a label in the wrapper prefix. Whitespace is part
  // of the native body and must remain before `\\label` when the block changes.
  // A title may still follow whitespace after the opener.
  if (untitled && source[titleAt] === "[") return { type: "raw_block", attrs: { value: source, format: "latex" } };
  if (source[titleAt] === "[") {
    const end = optionalLabelEnd(source, titleAt);
    if (end == null) return null;
    title = source.slice(titleAt + 1, end - 1);
    at = end;
  } else if (declaration?.defaultTitle) {
    title = declaration.defaultTitle;
  }
  let labelPrefix = "";
  const labelPrefixMatch = /^(?:\s*\\label\s*\{[^{}]*\})+/.exec(source.slice(at, range.closeStart));
  if (labelPrefixMatch) { labelPrefix = labelPrefixMatch[0]; at += labelPrefix.length; }
  // The body envelope retains opening whitespace even when parseBlocks does
  // not receive it. Labels and an explicit title belong to the wrapper.
  const bodyStart = at;
  if (!labelPrefixMatch) at = Math.max(at, titleAt);
  const prefixLabel = /\\label\s*\{([^{}]*)\}/.exec(labelPrefix)?.[1] || "";
  const bodySource = source.slice(at, range.closeStart);
  // These tutorial environments display source examples. Their prose remains
  // editable, while nested literal/code listings and shell escapes stay opaque.
  if (tutorialExample && (latexCodeEnvironmentPattern.test(bodySource) || /\\(?:input|include|write18|immediate\s*\\write18)\b/.test(bodySource))) {
    return { type: "raw_block", attrs: { value: source, format: "latex" } };
  }
  const labelMatch = /\\label\s*\{([^{}]*)\}\s*$/.exec(bodySource);
  const tail = environment === "letter" ? "" : labelMatch?.[0] || "";
  const content = parseBlocks(tail ? bodySource.slice(0, -tail.length) : bodySource);
  return {
    type: "container",
    attrs: {
      environment, title, args: declaration?.optionalTitle ? declaration.defaultTitle : "", label: labelMatch?.[1] || prefixLabel, labelPrefix, tail, raw: source, format: "latex", bodyStart, bodyEnd: range.closeStart,
      ...(declaration?.optionalTitle ? { titleMode: source[titleAt] === "[" ? "optional-title" : "optional-default" } : {}),
      ...(untitled ? { titleMode: "none" } : {}),
    },
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
}

function angleGroupEnd(source, start, limit) {
  if (source[start] !== "<") return null;
  let braces = 0, escapedChar = false;
  for (let at = start + 1; at < limit; at++) {
    const char = source[at];
    if (escapedChar) { escapedChar = false; continue; }
    if (char === "\\") { escapedChar = true; continue; }
    if (char === "{") braces++;
    else if (char === "}") braces = Math.max(0, braces - 1);
    else if (char === ">" && braces === 0) return at + 1;
    else if (char === "\n" && braces === 0) return null;
  }
  return null;
}

function centeredBeamerImage(source) {
  const body = source.trim();
  const centered = /^\\centering(?![A-Za-z@])\s+/.exec(body);
  if (!centered) return null;
  let at = centered[0].length;
  const imageStart = at;
  const command = /^\\includegraphics\*?/.exec(body.slice(at));
  if (!command) return null;
  at += command[0].length;
  if (body[at] === "[") {
    const end = optionalLabelEnd(body, at);
    if (end == null || /[\r\n%]/.test(body.slice(at, end))) return null;
    at = end;
  }
  while (/[ \t]/.test(body[at] || "")) at++;
  if (body[at] !== "{") return null;
  const end = balancedGroupEnd(body, at, "{", "}");
  if (end == null || body.slice(end).trim()) return null;
  const path = body.slice(at + 1, end - 1);
  if (!path.trim() || /[\r\n{}%\\]/.test(path)) return null;
  return body.slice(imageStart, end);
}

/** Parse a bounded Beamer frame while keeping overlay and option bytes in its source owner. */
export function parseLatexFrame(source, parseBlocks, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "frame" || source.slice(range.end).trim()) return null;

  let cursor = range.openEnd;
  let titleFrom = null, titleTo = null, title = "", titleMode = "";
  while (cursor < range.closeStart) {
    while (/[ \t\r\n]/.test(source[cursor] || "")) cursor++;
    if (source[cursor] === "<") {
      const end = angleGroupEnd(source, cursor, range.closeStart);
      if (end == null) return null;
      cursor = end;
      continue;
    }
    if (source[cursor] === "[") {
      const end = optionalLabelEnd(source, cursor);
      if (end == null || end > range.closeStart) return null;
      cursor = end;
      continue;
    }
    if (source[cursor] === "{") {
      const end = balancedGroupEnd(source, cursor, "{", "}");
      if (end == null || end > range.closeStart) return null;
      titleFrom = cursor + 1;
      titleTo = end - 1;
      title = source.slice(titleFrom, titleTo);
      titleMode = "argument";
      cursor = end;
      // Beamer permits a short title immediately after the visible title.
      if (source[cursor] === "[") {
        const shortEnd = optionalLabelEnd(source, cursor);
        if (shortEnd == null || shortEnd > range.closeStart) return null;
        cursor = shortEnd;
      }
      break;
    }
    const command = /^\\frametitle\b/.exec(source.slice(cursor, range.closeStart));
    if (command) {
      let at = cursor + command[0].length;
      while (/[ \t]/.test(source[at] || "")) at++;
      if (source[at] === "<") {
        const end = angleGroupEnd(source, at, range.closeStart);
        if (end == null) return null;
        at = end;
        while (/[ \t]/.test(source[at] || "")) at++;
      }
      if (source[at] === "[") {
        const end = optionalLabelEnd(source, at);
        if (end == null || end > range.closeStart) return null;
        at = end;
        while (/[ \t]/.test(source[at] || "")) at++;
      }
      if (source[at] === "{") {
        const end = balancedGroupEnd(source, at, "{", "}");
        if (end == null || end > range.closeStart) return null;
        titleFrom = at + 1;
        titleTo = end - 1;
        title = source.slice(titleFrom, titleTo);
        titleMode = "frametitle";
        cursor = end;
        if (source[cursor] === "[") {
          const shortEnd = optionalLabelEnd(source, cursor);
          if (shortEnd == null || shortEnd > range.closeStart) return null;
          cursor = shortEnd;
        }
      }
    }
    break;
  }

  const bodyStart = cursor;
  const bodyEnd = range.closeStart;
  const bodySource = source.slice(bodyStart, bodyEnd);
  if (!titleMode && /^\\[A-Za-z@]+\*?$/.test(bodySource.trim())) {
    return { type: "raw_block", attrs: { value: source, format: "latex" } };
  }
  const imageCommand = centeredBeamerImage(bodySource);
  const body = imageCommand
    ? [{ type: "paragraph", attrs: { raw: bodySource, format: "latex", leading: bodySource.slice(0, bodySource.indexOf(imageCommand)), trailing: bodySource.slice(bodySource.indexOf(imageCommand) + imageCommand.length) }, content: [{ type: "raw_inline", attrs: { value: imageCommand, format: "latex" } }] }]
    : bodySource.trim() === "\\centering"
      ? [{ type: "paragraph", attrs: { raw: bodySource, leading: bodySource, format: "latex" }, content: [] }]
      : parseBlocks(bodySource);
  const titleNode = titleMode ? {
    type: "heading",
    attrs: { level: 2, command: "frame-title", format: "latex" },
    content: parseInline(title),
  } : null;
  const content = titleNode ? [titleNode, ...body] : body;
  return {
    type: "container",
    attrs: {
      environment: "frame", title: "",
      frameTitle: Boolean(titleMode), titleFrom, titleTo, titleMode,
      bodyStart, bodyEnd, raw: source, format: "latex",
    },
    content: content.length ? content : [{ type: "paragraph", content: [] }],
  };
}

/** Only infer a custom block when its local #let directly forwards title/body into block. */
export function typstContainerDeclarations(source) {
  const declarations = new Map();
  const clean = source.replace(/\/\/[^\n]*/g, "");
  const pattern = /^[ \t]*#let\s+([A-Za-z_][\w-]*)\s*\(\s*([A-Za-z_][\w-]*)\s*,\s*([A-Za-z_][\w-]*)\s*\)\s*=\s*block\b/gm;
  for (const match of clean.matchAll(pattern)) {
    let open = match.index + match[0].length;
    while (/\s/.test(clean[open] || "")) open++;
    if (clean[open] === "(") {
      const argsEnd = balancedGroupEnd(clean, open, "(", ")");
      if (argsEnd == null) continue;
      open = argsEnd;
      while (/\s/.test(clean[open] || "")) open++;
    }
    if (clean[open] !== "[") continue;
    const end = balancedGroupEnd(clean, open, "[", "]");
    if (end == null) continue;
    const title = match[2], body = match[3];
    const template = clean.slice(open + 1, end - 1).replace(/\s+/g, " ").trim();
    const literalStyled = template.replace(/#set\s+text\(\s*weight:\s*"(?:bold|regular)"\s*\)/g, "");
    const titleToken = `#${title}`, bodyToken = `#${body}`;
    const titleAt = literalStyled.indexOf(titleToken);
    const bodyAt = literalStyled.indexOf(bodyToken);
    const direct = titleAt >= 0 && literalStyled.indexOf(titleToken, titleAt + titleToken.length) < 0 &&
      bodyAt > titleAt && literalStyled.indexOf(bodyToken, bodyAt + bodyToken.length) < 0 &&
      bodyAt + bodyToken.length === literalStyled.length;
    if (direct) declarations.set(match[1], { title, body });
  }
  return declarations;
}

/** Validate a literal Typst block quote and optional plain-text attribution. */
export function typstBlockQuoteArgs(text, { closed = false, blockSet = false } = {}) {
  const match = /^\s*#quote(?![\w-])[ \t]*/.exec(text);
  if (!match) return null;
  let at = match[0].length, args = "";
  if (text[at] === "(") {
    const end = balancedGroupEnd(text, at, "(", ")");
    if (end == null) return null;
    args = text.slice(at + 1, end - 1);
    at = end;
  } else if (!blockSet) return null;
  while (text[at] === " " || text[at] === "\t") at++;
  if (text[at] !== "[") return null;
  if (closed) {
    const bodyEnd = balancedGroupEnd(text, at, "[", "]");
    if (bodyEnd == null || text.slice(bodyEnd).trim()) return null;
  }
  const parts = [];
  let depth = 0, quote = false, escaped = false, start = 0;
  for (let i = 0; i < args.length; i++) {
    const char = args[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\") { escaped = true; continue; }
    if (char === '"') { quote = !quote; continue; }
    if (quote) continue;
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
    else if (char === "," && depth === 0) { parts.push(args.slice(start, i)); start = i + 1; }
  }
  parts.push(args.slice(start));
  let block = false;
  for (const part of parts) {
    if (!part.trim()) continue;
    const named = /^\s*(block|quotes|attribution)\s*:\s*([\s\S]*?)\s*$/.exec(part);
    if (!named) return null;
    if (named[1] === "block") {
      if (named[2] !== "true") return null;
      block = true;
    } else if (named[1] === "attribution") {
      if (!/^(?:\[[^\[\]\r\n#@$`*_\\]+\]|<[A-Za-z_][\w:.-]*>)$/.test(named[2])) return null;
    } else if (named[2] !== "true" && named[2] !== "false") {
      return null;
    }
  }
  return block || blockSet ? args : null;
}

function typstQuoteAttribution(text) {
  const head = /^\s*#quote(?![\w-])[ \t]*\(/.exec(text);
  if (!head) return null;
  const open = head[0].lastIndexOf("(");
  const end = balancedGroupEnd(text, open, "(", ")");
  if (end == null) return null;
  const args = text.slice(open + 1, end - 1);
  const match = /(?:^|,)\s*attribution\s*:\s*(?:\[([^\[\]\r\n]+)\]|<([A-Za-z_][\w:.-]*)>)/.exec(args);
  if (!match) return null;
  const value = match[1] ?? match[2];
  const marker = match[1] == null ? "<" : "[";
  const from = open + 1 + match.index + match[0].lastIndexOf(marker) + 1;
  return { from, to: from + value.length, value, label: match[1] == null };
}

/** Parse directly editable Typst layout wrappers and locally proven wrappers. */
export function parseTypstContainer(source, parseBlocks, declarations = new Map(), { quoteBlock = false } = {}) {
  const match = /^\s*#([A-Za-z_][\w-]*)\b/.exec(source);
  if (!match) return null;
  const environment = match[1];
  const quote = environment === "quote" && typstBlockQuoteArgs(source, { closed: true, blockSet: quoteBlock }) != null;
  const builtin = ["align", "block", "columns", "par"].includes(environment) || quote;
  const declaration = declarations.get(environment);
  if (!builtin && !declaration) return null;
  let at = match[0].length;
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  let args = "", argsSourceStart = null;
  if (source[at] === "(") {
    const argsOpen = at;
    const end = balancedGroupEnd(source, at, "(", ")");
    if (end == null) return null;
    argsSourceStart = argsOpen + 1;
    args = source.slice(argsSourceStart, end - 1);
    // Keep an absolute offset for a declared wrapper's literal title argument.
    at = end;
    while (/[ \t\r\n]/.test(source[at] || "")) at++;
  } else if (environment === "align" || environment === "columns") return null;
  if (builtin) {
    if (source[at] !== "[") return null;
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null || source.slice(end).trim()) return null;
    const bodyStart = at + 1, bodyEnd = end - 1;
    const content = parseBlocks(source.slice(bodyStart, bodyEnd));
    const attribution = quote ? typstQuoteAttribution(source) : null;
    return {
      type: "container",
      attrs: {
        environment, args, raw: source, format: "typst", bodyStart, bodyEnd,
        ...(attribution ? { title: attribution.value, titleMode: attribution.label ? "typst-quote-label" : "typst-quote-attribution", titleFrom: attribution.from, titleTo: attribution.to } : {}),
      },
      content: content.length ? content : [{ type: "paragraph", content: [] }],
    };
  }
  if (source[at] !== "[") return null;
  const firstEnd = balancedGroupEnd(source, at, "[", "]");
  if (firstEnd == null) return null;
  let title = "", body = source.slice(at + 1, firstEnd - 1);
  let bodyStart = at + 1, bodyEnd = firstEnd - 1;
  if (!builtin) {
    let second = firstEnd;
    while (/[ \t\r\n]/.test(source[second] || "")) second++;
    if (argsSourceStart != null && source[second] !== "[") {
      const literal = /^\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(args);
      if (!literal || source.slice(firstEnd).trim()) return null;
      title = literal[1].replace(/\\(["\\])/g, "$1");
      const titleOffset = argsSourceStart + args.indexOf(literal[0].trim());
      const titleFrom = titleOffset + 1;
      const titleTo = titleFrom + literal[1].length;
      bodyStart = at + 1;
      bodyEnd = firstEnd - 1;
      body = source.slice(bodyStart, bodyEnd);
      const content = parseBlocks(body);
      return {
        type: "container",
        attrs: { environment, title, titleMode: "typst-template", titleFrom, titleTo, args, raw: source, format: "typst", bodyStart, bodyEnd },
        content: content.length ? content : [{ type: "paragraph", content: [] }],
      };
    } else {
      title = body;
      if (source[second] !== "[") return null;
      bodyEnd = balancedGroupEnd(source, second, "[", "]");
      if (bodyEnd == null || source.slice(bodyEnd).trim()) return null;
      bodyStart = second + 1;
      bodyEnd -= 1;
      body = source.slice(bodyStart, bodyEnd);
    }
  }
  const content = parseBlocks(body);
  return { type: "container", attrs: { environment, title, args, raw: source, format: "typst", bodyStart, bodyEnd }, content: content.length ? content : [{ type: "paragraph", content: [] }] };
}

/** Commands shared by list menus and keyboard handling. */
export function listStructureCommands(schema) {
  const item = schema.nodes.list_item;
  if (!item) return {};
  const split = splitListItem(item);
  const lift = liftListItem(item);
  return { enter: split, exit: lift, lift, sink: sinkListItem(item) };
}
