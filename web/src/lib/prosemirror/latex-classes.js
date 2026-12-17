import { latexEnvironment, parseLatexContainer } from "./advanced.js";
import { balancedGroupEnd } from "./inline-scanner.js";
import { fingerprint } from "./native.js";

const rawBlock = value => ({ type: "raw_block", attrs: { value, format: "latex" } });

/** Parse the conventional letter environment while keeping its recipient visible. */
export function parseLatexLetter(source, parseBlocks, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "letter" || source.slice(range.end).trim()) return null;
  let at = range.openEnd;
  while (/[ \t\r\n]/.test(source[at] || "")) at++;
  if (source[at] !== "{") return null;
  const addressEnd = balancedGroupEnd(source, at, "{", "}");
  if (addressEnd == null || addressEnd > range.closeStart) return null;
  const recipientFrom = at + 1;
  const recipientTo = addressEnd - 1;
  const recipientRaw = source.slice(recipientFrom, recipientTo);
  const recipientLeading = recipientRaw.match(/^\s*/)?.[0] || "";
  const recipientTrailing = recipientRaw.match(/\s*$/)?.[0] || "";
  const content = parseBlocks(source.slice(addressEnd, range.closeStart));
  content.unshift({
    type: "paragraph",
    attrs: { raw: recipientRaw, format: "latex", leading: recipientLeading, trailing: recipientTrailing },
    content: parseInline(recipientRaw.slice(recipientLeading.length, recipientRaw.length - recipientTrailing.length || recipientRaw.length)),
  });
  return {
    type: "container",
    attrs: {
      environment: "letter", title: "", raw: source, format: "latex",
      bodyStart: addressEnd, bodyEnd: range.closeStart, recipientFrom, recipientTo,
    },
    content,
  };
}

/** Parse only the bounded editable title and abstract in an Elsevier frontmatter block. */
export function parseLatexFrontmatter(source, parseBlocks, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const range = latexEnvironment(source, leading);
  if (!range || range.environment !== "frontmatter" || source.slice(range.end).trim()) return null;
  const opaque = () => rawBlock(source);
  const titles = [...source.slice(range.openEnd, range.closeStart).matchAll(/\\title\b\s*/g)];
  if (titles.length === 0) {
    const content = parseBlocks(source.slice(range.openEnd, range.closeStart));
    if (!content.length || !content.some(node => node.attrs?.raw?.trimStart().startsWith("\\author") || node.attrs?.raw?.trimStart().startsWith("\\address"))) return opaque();
    return { type: "container", attrs: { environment: "frontmatter", raw: source, format: "latex", bodyStart: range.openEnd, bodyEnd: range.closeStart }, content };
  }
  if (titles.length !== 1) return opaque();
  const titleStart = range.openEnd + titles[0].index;
  const open = titleStart + titles[0][0].length;
  if (source[open] !== "{") return opaque();
  const titleEnd = balancedGroupEnd(source, open, "{", "}");
  if (titleEnd == null || titleEnd > range.closeStart) return opaque();
  const abstractStart = source.indexOf("\\begin{abstract}", titleEnd);
  if (abstractStart < 0 || abstractStart >= range.closeStart) {
    const content = parseBlocks(source.slice(range.openEnd, range.closeStart));
    if (!content.length) return opaque();
    return { type: "container", attrs: { environment: "frontmatter", raw: source, format: "latex", bodyStart: range.openEnd, bodyEnd: range.closeStart }, content };
  }
  const abstractRange = latexEnvironment(source, abstractStart);
  if (!abstractRange || abstractRange.environment !== "abstract" || abstractRange.end > range.closeStart) return opaque();

  const children = [];
  const before = source.slice(range.openEnd, titleStart);
  if (before.trim()) children.push(...parseBlocks(before));
  const titleFrom = before.trim() ? titleStart : range.openEnd;
  const gap = source.slice(titleEnd, abstractStart);
  const titleTrailing = `}${gap.trim() ? "" : gap}`;
  const titleRaw = source.slice(titleFrom, titleEnd + (gap.trim() ? 0 : gap.length));
  const titleNode = {
    type: "paragraph",
    attrs: { raw: titleRaw, format: "latex", leading: source.slice(titleFrom, open + 1), trailing: titleTrailing },
    content: parseInline(source.slice(open + 1, titleEnd - 1)),
  };
  titleNode.attrs.original = fingerprint(titleNode);
  children.push(titleNode);
  if (gap.trim()) children.push(...parseBlocks(gap));
  const abstractRaw = source.slice(abstractStart, abstractRange.end);
  const abstractNode = parseLatexContainer(abstractRaw, new Map(), parseBlocks);
  if (!abstractNode || !("environment" in abstractNode.attrs) || abstractNode.attrs.environment !== "abstract") return opaque();
  const afterAbstract = source.slice(abstractRange.end, range.closeStart);
  if (!afterAbstract.trim()) {
    abstractNode.attrs.raw += afterAbstract;
    Object.assign(abstractNode.attrs, { trailing: afterAbstract });
  }
  Object.assign(abstractNode.attrs, { original: fingerprint(abstractNode) });
  children.push(abstractNode);
  if (afterAbstract.trim()) children.push(...parseBlocks(afterAbstract));
  return {
    type: "container",
    attrs: { environment: "frontmatter", raw: source, format: "latex", bodyStart: range.openEnd, bodyEnd: range.closeStart },
    content: children,
  };
}

/**
 * Recognise one moderncv entry on a single line: `\cventry[opt]{f1}...{f5}{body}`.
 * The first five fields are structure shown read-only; only the sixth is prose.
 */
export function cvEntryRange(source) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const head = /^\\cventry(?![A-Za-z@])/.exec(source.slice(leading));
  if (!head) return null;
  let at = leading + head[0].length;
  const skipSpaces = () => { while (source[at] === " " || source[at] === "\t") at++; };
  skipSpaces();
  if (source[at] === "[") {
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null) return null;
    at = end;
    skipSpaces();
  }
  const groups = [];
  for (let n = 0; n < 6; n++) {
    if (source[at] !== "{") return null;
    const end = balancedGroupEnd(source, at, "{", "}");
    if (end == null) return null;
    groups.push({ from: at + 1, to: end - 1 });
    at = end;
    if (n < 5) skipSpaces();
  }
  if (/[\r\n]/.test(source.slice(leading, at))) return null;
  if (source.slice(at).trim()) return null;
  const body = groups[5];
  if (!source.slice(body.from, body.to).trim()) return null;
  return {
    fields: groups.slice(0, 5).map(group => source.slice(group.from, group.to)),
    bodyStart: body.from,
    bodyEnd: body.to,
  };
}

/** Show the entry fields as a readable heading: `--` is an en dash, `~` a space, `\&` an ampersand. */
const cvFieldText = value => value.replace(/\\&/g, "&").replace(/--/g, "–").replace(/~/g, " ").trim();

/** Parse a moderncv entry into a container whose only editable child is the description. */
export function parseLatexCvEntry(source, parseInline) {
  const range = cvEntryRange(source);
  if (!range) return null;
  const title = range.fields.map(cvFieldText).filter(Boolean).join(" · ");
  const raw = source.slice(range.bodyStart, range.bodyEnd);
  const bodyLeading = raw.match(/^\s*/)?.[0] || "";
  const bodyTrailing = raw.match(/\s*$/)?.[0] || "";
  return {
    type: "container",
    attrs: {
      environment: "cventry", title, raw: source, format: "latex",
      bodyStart: range.bodyStart, bodyEnd: range.bodyEnd,
    },
    content: [{
      type: "paragraph",
      attrs: { raw, format: "latex", leading: bodyLeading, trailing: bodyTrailing },
      content: parseInline(raw.slice(bodyLeading.length, raw.length - bodyTrailing.length)),
    }],
  };
}

/** Parse only bounded one-argument letter commands into editable paragraph content. */
export function parseLatexClassParagraph(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0].length || 0;
  const command = /^\\(opening|closing|question|part|choice|CorrectChoice|encl|cc)\b/.exec(source.slice(leading));
  if (!command) return null;
  let open = leading + command[0].length;
  while (/[ \t]/.test(source[open] || "")) open++;
  if (command[1] === "part" && source[open] === "{") return null;
  if (["question", "part"].includes(command[1]) && source[open] === "[") {
    const end = balancedGroupEnd(source, open, "[", "]");
    if (end == null) return null;
    open = end;
    while (/[ \t]/.test(source[open] || "")) open++;
  }
  if (["question", "part", "choice", "CorrectChoice"].includes(command[1])) {
    const trailing = source.match(/\s*$/)?.[0] || "";
    const end = source.length - trailing.length;
    if (end <= open) return null;
    return {
      type: "paragraph",
      attrs: { raw: source, format: "latex", leading: source.slice(0, open), trailing },
      content: parseInline(source.slice(open, end)),
    };
  }
  if (source[open] !== "{") return null;
  const end = balancedGroupEnd(source, open, "{", "}");
  if (end == null || source.slice(end).trim()) return null;
  return {
    type: "paragraph",
    attrs: { raw: source, format: "latex", leading: source.slice(0, open + 1), trailing: source.slice(end - 1) },
    content: parseInline(source.slice(open + 1, end - 1)),
  };
}

/** Parse the bounded moderncv two-field item with both fields directly editable. */
export function parseLatexCvItem(source) {
  const leading = source.match(/^\s*/)?.[0] || "";
  const head = /^\\cvitem(?![A-Za-z@])[ \t]*/.exec(source.slice(leading.length));
  if (!head) return null;
  let at = leading.length + head[0].length;
  const firstOpen = at;
  if (source[at] !== "{") return null;
  const firstEnd = balancedGroupEnd(source, at, "{", "}");
  if (firstEnd == null) return null;
  const secondOpen = firstEnd;
  if (source[secondOpen] !== "{") return null;
  const secondEnd = balancedGroupEnd(source, secondOpen, "{", "}");
  if (secondEnd == null || source.slice(secondEnd).trim() || /[\\{}%$]/.test(source.slice(firstOpen + 1, firstEnd - 1) + source.slice(secondOpen + 1, secondEnd - 1))) return null;
  const trailing = source.slice(secondEnd);
  const label = source.slice(firstOpen + 1, firstEnd - 1);
  const content = source.slice(secondOpen + 1, secondEnd - 1);
  if (!label.trim() || !content.trim()) return null;
  return {
    type: "paragraph",
    attrs: { raw: source, format: "latex", leading, trailing },
    content: [
      { type: "text", text: label, marks: [{ type: "latex_cv_label", attrs: { sourceOpen: source.slice(leading.length, firstOpen + 1), sourceClose: "}" } }] },
      { type: "text", text: content, marks: [{ type: "latex_cv_body", attrs: { sourceOpen: "{", sourceClose: "}" } }] },
    ],
  };
}

/** Parse the three separately editable arguments of moderncv's commented item. */
export function parseLatexCvItemWithComment(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0] || "";
  const head = /^\\cvitemwithcomment(?![A-Za-z@])[ \t]*/.exec(source.slice(leading.length));
  if (!head) return null;
  let at = leading.length + head[0].length;
  let previousEnd = at;
  const fields = [];
  for (let index = 0; index < 3; index++) {
    while (/[ \t]/.test(source[at] || "")) at++;
    if (source[at] !== "{") return null;
    const end = balancedGroupEnd(source, at, "{", "}");
    if (end == null) return null;
    const value = source.slice(at + 1, end - 1);
    const content = parseInline(value);
    if (!value.trim() || !content.length || content.some(item => item.type !== "text" || item.marks?.length)) return null;
    fields.push({ open: source.slice(index === 0 ? leading.length : previousEnd, at + 1), value, content, close: "}" });
    at = end;
    previousEnd = end;
  }
  if (source.slice(at).trim()) return null;
  const attrs = { raw: source, format: "latex", leading, trailing: source.slice(at) };
  const content = fields.map((field, index) => ({
    type: "text", text: field.value,
    marks: [{ type: index === 0 ? "latex_cv_label" : "latex_cv_body", attrs: {
      sourceOpen: field.open, sourceClose: field.close, sourceId: `latex-cv-comment-field-${index}`,
    } }],
  }));
  return { type: "paragraph", attrs, content };
}

/** Parse a moderncv bullet entry while leaving its prose directly editable. */
export function parseLatexCvListItem(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0] || "";
  const head = /^\\cvlistitem(?![A-Za-z@])[ \t]*/.exec(source.slice(leading.length));
  if (!head) return null;
  const open = leading.length + head[0].length;
  if (source[open] !== "{") return null;
  const end = balancedGroupEnd(source, open, "{", "}");
  if (end == null || source.slice(end).trim()) return null;
  const value = source.slice(open + 1, end - 1);
  if (!value.trim()) return null;
  const trailing = source.slice(end - 1);
  return {
    type: "paragraph",
    attrs: { raw: source, format: "latex", leading: source.slice(0, open + 1), trailing },
    content: parseInline(value),
  };
}

/** Find a simple run-in paragraph heading and its source wrapper. */
export function scanLatexRuninHeading(source) {
  const leading = /^\s*/.exec(source)?.[0].length || 0;
  const head = /^\\(?:paragraph|subparagraph)\*?[ \t]*/.exec(source.slice(leading));
  if (!head) return null;
  const open = leading + head[0].length;
  if (source[open] !== "{") return null;
  const end = balancedGroupEnd(source, open, "{", "}");
  if (end == null || !source.slice(open + 1, end - 1).trim()) return null;
  let body = end;
  while (/[ \t]/.test(source[body] || "")) body++;
  if (body === end || !source.slice(body).trim() || /[\r\n]/.test(source.slice(leading, body))) return null;
  return {
    from: leading, to: body, contentFrom: open + 1, contentTo: end - 1,
    markType: "latex_runin_heading", open: source.slice(leading, open + 1), close: source.slice(end - 1, body),
  };
}

/** Bounded inline sidenote spans; complex arguments remain protected. */
export function scanLatexSidenotes(source) {
  const spans = [];
  for (const match of source.matchAll(/\\sidenote\b[ \t]*/g)) {
    const open = match.index + match[0].length;
    if (source[open] !== "{") continue;
    const end = balancedGroupEnd(source, open, "{", "}");
    if (end == null || /[\\{}%$]/.test(source.slice(open + 1, end - 1))) continue;
    spans.push({ from: match.index, to: end, contentFrom: open + 1, contentTo: end - 1, markType: "latex_sidenote", open: source.slice(match.index, open + 1), close: "}" });
  }
  return spans;
}

/** Literal class metadata commands commonly placed in the document body. */
export function parseLatexBodyClassField(source, parseInline) {
  const leading = source.match(/^\s*/)?.[0] || "";
  const command = /^\\(keywords|author|affiliation|affil|address|institute|title|email|ead|cortext|authornote)\b/.exec(source.slice(leading.length));
  if (!command) return null;
  let at = leading.length + command[0].length;
  if (source[at] === "[") {
    const end = balancedGroupEnd(source, at, "[", "]");
    if (end == null) return null;
    at = end;
  }
  while (/[ \t]/.test(source[at] || "")) at++;
  if (source[at] !== "{") return null;
  const end = balancedGroupEnd(source, at, "{", "}");
  if (end == null || source.slice(end).trim()) return null;
  const value = source.slice(at + 1, end - 1);
  if (command[1] === "author") {
    const inner = /^([ \t]*\\IEEEauthorblockN[ \t]*\{)([^{}\\%$]+)(\}[ \t]*)$/.exec(value);
    if (inner) return {
      type: "paragraph",
      attrs: { raw: source, format: "latex", leading: source.slice(0, at + 1) + inner[1], trailing: inner[3] + source.slice(end - 1) },
      content: parseInline(inner[2]),
    };
    const decoration = /\\inst\s*\{\s*\d+\s*\}[ \t]*$/.exec(value);
    if (decoration) {
      const visible = value.slice(0, decoration.index);
      if (!visible.trim() || /[\\{}%$]/.test(visible)) return null;
      const visibleLeading = visible.match(/^\s*/)?.[0] || "";
      const visibleTrailing = visible.match(/\s*$/)?.[0] || "";
      return {
        type: "paragraph",
        attrs: { raw: source, format: "latex", leading: source.slice(0, at + 1) + visibleLeading, trailing: visibleTrailing + value.slice(decoration.index) + source.slice(end - 1) },
        content: parseInline(visible.slice(visibleLeading.length, visible.length - visibleTrailing.length)),
      };
    }
  }
  if (/[\\{}%$]/.test(value)) return null;
  const valueLeading = value.match(/^\s*/)?.[0] || "";
  const valueTrailing = value.length > valueLeading.length ? value.match(/\s*$/)?.[0] || "" : "";
  return {
    type: "paragraph",
    attrs: { raw: source, format: "latex", leading: source.slice(0, at + 1) + valueLeading, trailing: valueTrailing + source.slice(end - 1) },
    content: parseInline(value.slice(valueLeading.length, value.length - valueTrailing.length)),
  };
}
