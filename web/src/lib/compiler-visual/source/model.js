import { supportsFormat } from "../../prosemirror-shared/formats.js";
import { guardOrgEdit } from "./org-edit.js";
import { edge } from "../../prosemirror-shared/graphemes.js";
import { embeddedBodySafe } from "./latexenv.js";
import { indentation } from "./indentation.js";
import { continuesLine } from "./softbreak.js";
import { TooDeep } from "./typsttable.js";
import { typstTokenAt } from "./typst.js";
import { spelling } from "./field-spelling.js";
import { parseDocument } from "./parse.js";
import { styleMarks, styleDelimiter, styleExtents, scriptMark } from "../../prosemirror-shared/styles.js";
import { markdownInlineAt, keepsCitationKey, quartoInlineExpression } from "./markdown-native.js";
import { projectComments } from "../../prosemirror-shared/comments.js";
import { encodeTypstString } from "./typst-string.js";
import { encodeCaptionEdit } from "./cells.js";
import { encodeYamlEdit } from "./yaml.js";
import { fitFixedEdit } from "./fixed.js";
import { guardLinkEdit, keepsSpans, linkExtent, spansOf } from "./links.js";
import { movesTypstMarkup, typstLinkTest } from "./typst-links.js";
import { escapeLiteralText } from "../../prosemirror-shared/escapes.js";
import { escapeNativeText, paragraphStartEscape } from "../../prosemirror-shared/native.js";

const validText = text => {
  if (typeof text !== "string") return false;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = text.charCodeAt(++index);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
};
function encode(text, format, source, from, to, kind, preserveMarker = true) {
  // Org has no general-purpose backslash escape. Its parser checks edits for new syntax.
  if (format === "org") return { from, to, insert: text, caret: from + text.length };
  const lineStart = source.lastIndexOf("\n", from - 1) + 1, before = source.slice(lineStart, from);
  const lineEnd = source.indexOf("\n", to), tail = source.slice(to, lineEnd < 0 ? source.length : lineEnd);
  let insert = escapeLiteralText(text, format, before);
  const linked = format === "typst" ? typstLinkTest(before + insert + tail) : null;
  if ((format === "markdown" || format === "quarto") && /[!^]$/.test(insert) && source[to] === "[" &&
      markdownInlineAt(source, to, source.length)?.bodyFrom != null) insert = insert.slice(0, -1) + "\\" + insert.at(-1);
  if (format === "typst") {
    insert = insert.replace(/[/`]/g, (char, at) => linked(before.length + at) || char === "/" &&
      !/[/*]/.test(insert[at + 1] ?? tail[0] ?? "") && !(at === 0 && before.endsWith("/")) ? char : `\\${char}`);
  }
  const lineBefore = before.slice(before.lastIndexOf("\n") + 1);
  // A letter typed after a command, or moved there by a deletion, must not join its name.
  if (/^[A-Za-z]/.test(insert || tail) && format === "latex" && /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/.test(lineBefore)) insert = "{}" + insert;
  if (/^[\p{L}\p{N}_]/u.test(insert) && format === "typst") {
    const sigil = /#[A-Za-z_][\w.-]*$|@[\w:.-]+$/.exec(lineBefore);
    if (sigil && !linked(sigil.index)) {
      let at = sigil.index;
      while (at && lineBefore[at - 1] === "\\") at--;
      if ((sigil.index - at) % 2 === 0) insert = (sigil[0][0] === "#" ? ";" : "\\") + insert;
    }
  }
  let caret = from + insert.length;
  if (kind === "prose") {
    const start = lineStart, prefix = before;
    const line = prefix + insert + tail, guard = paragraphStartEscape(line, 0, format);
    const original = source.slice(start, lineEnd < 0 ? source.length : lineEnd);
    const prior = preserveMarker ? paragraphStartEscape(original, 0, format) : null;
    const existing = prior?.insert && original.slice(0, prior.to + 1) === line.slice(0, prior.to + 1);
    if (guard.insert && !existing) {
      const length = prefix.length + insert.length;
      insert = guard.insert + line.slice(guard.to, Math.max(length, guard.to));
      to += Math.max(0, guard.to - length);
      caret = start + length + (guard.to <= length ? 1 : 0);
      from = start;
    }
  }
  return { from, to, insert, caret };
}
const spellings = new Set(["native", "yaml", "typst-string", "fixed", "caption", "option", "inline-code"]);
function spellEdit(snapshot, field, codec, text, from, to) {
  const { source, format } = snapshot;
  if (codec === "yaml") return encodeYamlEdit(source, field, from, to, text);
  if (codec === "typst-string") {
    const insert = encodeTypstString(text);
    return insert == null ? null : { from, to, insert, caret: from + insert.length };
  }
  let encoded = encode(text, format, source, from, to, field.kind);
  if (encoded && (format === "markdown" || format === "quarto") && (field.marks || []).some(scriptMark)) {
    const insert = encoded.insert.replace(/ /g, "\\ ");
    encoded.caret += insert.length - encoded.insert.length;
    encoded.insert = insert;
  }
  if (encoded && codec === "fixed") encoded = fitFixedEdit(source, field, encoded);
  if (encoded && codec === "caption") encoded = encodeCaptionEdit(field.caption, encoded, source);
  return encoded;
}
const rootProseContext = (snapshot, context) => context && (context.siblings === snapshot.blocks ||
  snapshot.format === "latex" && context.ancestors.length === 1 && context.ancestors[0].documentBody === true);
function paste(snapshot, field, from, to, text) {
  const context = contextOf(snapshot.blocks, field), source = snapshot.source, format = snapshot.format;
  if (!rootProseContext(snapshot, context) || context.block.kind !== "prose" || field.kind !== "prose" ||
      !plainBlock(source, context.block, field)) return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n", lines = text.replace(/\r\n?|\n/g, "\n").split("\n");
  if ((format === "markdown" || format === "quarto") && lines.some(line => /^(?: {4}|\t)/.test(line))) return null;
  const start = source.lastIndexOf("\n", from - 1) + 1, lineEnd = source.indexOf("\n", to);
  const end = lineEnd < 0 ? source.length : lineEnd;
  const first = encode(lines[0], format, source.slice(start, end), from - start, end - start, "prose");
  const last = encode(lines.at(-1), format, source.slice(to, end), 0, 0, "prose", false);
  if (!first || !last) return null;
  const middle = lines.slice(1, -1).map(line => encode(line, format, "", 0, 0, "prose", false)?.insert);
  if (middle.some(line => line == null)) return null;
  const prefix = [first.insert, ...middle].join(newline) + newline;
  return finish(source, start + first.from, to + last.to, prefix + last.insert, start + first.from + prefix.length + last.caret);
}
function finish(source, from, to, insert, caret = from + insert.length) {
  const change = { from, to, expected: source.slice(from, to), insert };
  return { changes: [change], source: source.slice(0, from) + insert + source.slice(to), caret };
}

function wrappersFor(field, source) {
  if (!Array.isArray(field.extents || [])) return null;
  const wrappers = styleExtents(field);
  if (wrappers.length && field.source !== source) return null;
  let outer = { bodyFrom: 0, bodyTo: source.length };
  for (const wrapper of wrappers) {
    if (!styleMarks.includes(wrapper.mark) ||
        ![wrapper.from, wrapper.to, wrapper.bodyFrom, wrapper.bodyTo].every(Number.isInteger) ||
        wrapper.from < outer.bodyFrom || wrapper.to > outer.bodyTo || wrapper.from >= wrapper.bodyFrom ||
        wrapper.bodyFrom > field.from || wrapper.bodyTo < field.to || wrapper.bodyTo >= wrapper.to) return null;
    outer = wrapper;
  }
  return wrappers;
}
function removeMarks(source, field, wrappers, mark) {
  let from = field.from, to = field.to;
  const changes = [];
  for (let index = wrappers.length - 1; index >= 0; index--) {
    const wrapper = wrappers[index];
    if (wrapper.mark === mark) {
      if (wrapper.bodyFrom !== from || wrapper.bodyTo !== to) return null;
      changes.push({ from: wrapper.from, to: wrapper.bodyFrom, expected: source.slice(wrapper.from, wrapper.bodyFrom), insert: "" },
        { from: wrapper.bodyTo, to: wrapper.to, expected: source.slice(wrapper.bodyTo, wrapper.to), insert: "" });
    }
    if (wrapper.bodyFrom === from && wrapper.bodyTo === to) { from = wrapper.from; to = wrapper.to; }
  }
  if (!changes.length) return null;
  changes.sort((a, b) => a.from - b.from);
  let result = "", cursor = 0, caret = field.to;
  for (const change of changes) {
    if (change.from < cursor) return null;
    result += source.slice(cursor, change.from);
    cursor = change.to;
    if (change.to <= field.to) caret -= change.to - change.from;
  }
  return { changes, source: result + source.slice(cursor), caret };
}

function contextOf(blocks, field, ancestors = []) {
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.inline?.some(item => item.id === field.id)) return { block, siblings: blocks, index, ancestors };
    const nested = block.children && contextOf(block.children, field, [...ancestors, block]);
    if (nested) return nested;
  }
  return null;
}
function plainBlock(source, block, field) {
  return block?.inline?.length === 1 && block.inline[0].id === field.id && !(field.marks || []).length &&
    Number.isInteger(block.from) && Number.isInteger(block.to) && block.from <= field.from && block.to >= field.to &&
    !source.slice(block.from, field.from).trim() && !source.slice(field.to, block.to).trim();
}

// Structural prose edits splice native boundaries; inline objects are never rebuilt.
function proseBounds(source, block) {
  if (block?.kind !== "prose" || block.caption || !block.inline?.length) return null;
  let from = Infinity, to = -1;
  for (const item of block.inline) {
    if (spelling(item) !== "native") return null;
    for (const outer of [linkExtent(item) || styleExtents(item)[0] || item, ...spansOf(source, item)]) {
      from = Math.min(from, outer.from);
      to = Math.max(to, outer.to);
    }
  }
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < block.from || to > block.to ||
      source.slice(block.from, from).trim() || source.slice(to, block.to).trim()) return null;
  return { from, to };
}
function proseStructure(snapshot, op, field, wrappers, context) {
  const { source, format } = snapshot;
  if (field.kind !== "prose" || field.extents?.some(extent => !extent.mark) ||
      context.ancestors.some(owner => owner.kind !== "container" || owner.role)) return null;
  const bounds = proseBounds(source, context.block);
  if (!bounds) return null;
  if (op.kind === "split") {
    let at = field.from + op.from, close = "", open = "";
    for (let index = wrappers.length - 1; index >= 0; index--) {
      const wrapper = wrappers[index];
      if (at === wrapper.bodyFrom) at = wrapper.from;
      else if (at === wrapper.bodyTo) at = wrapper.to;
      else if (at > wrapper.bodyFrom && at < wrapper.bodyTo) {
        if (/\s/.test(source[at - 1] || "") || /\s/.test(source[at] || "")) return null;
        close += source.slice(wrapper.bodyTo, wrapper.to);
        open = source.slice(wrapper.from, wrapper.bodyFrom) + open;
      } else return null;
    }
    // A new plain paragraph must not reinterpret its suffix as block syntax.
    if (!open && paragraphStartEscape(source.slice(at, bounds.to), 0, format).insert) return null;
    const separator = (source.includes("\r\n") ? "\r\n" : "\n").repeat(2);
    if (source.startsWith("\\end{document}", at)) return finish(source, at, at, separator.repeat(2), at + separator.length);
    return finish(source, at, at, close + separator + open);
  }
  // Join is only requested at the first editable position of this paragraph.
  if (context.block.inline[0] !== field) return null;
  const previous = context.siblings[context.index - 1], before = proseBounds(source, previous);
  if (!before) return joinListParagraph(snapshot, field, context);
  const gap = source.slice(before.to, bounds.from);
  const soft = continuesLine(snapshot, previous, context.block);
  if (gap.trim() || !(soft ? /^\r?\n$/.test(gap) : /\r?\n[ \t]*\r?\n/.test(gap))) return null;
  // Do not fuse delimiter tokens, commands or scripting sigils at the seam.
  const left = source.slice(before.from, before.to), right = source.slice(bounds.from, bounds.to);
  if (soft) {
    const seam = [previous.inline.at(-1), field];
    if (seam.some(item => !item.id || item.value != null || item.marks.length || item.extents.length || spelling(item) !== "native") ||
        projectComments(left + gap + right, format).spans.length) return null;
  }
  const joined = parseDocument(left + right, format);
  if (joined.blocks.length > 1 || joined.blocks.length && joined.blocks[0].kind !== "prose") return null;
  const signature = (items, native) => {
    const result = [];
    for (const item of items) {
      if (spelling(item) !== "native") return null;
      const text = item.id ? item.text : native.slice(item.from, item.to);
      const marks = item.marks || [], syntax = (item.extents || []).map(extent =>
        [extent.mark, native.slice(extent.from, extent.bodyFrom), native.slice(extent.bodyTo, extent.to)]);
      const previous = result.at(-1), plain = item.id && item.value == null && !marks.length && !syntax.length;
      if (plain && !text) continue;
      if (plain && previous?.plain) previous.text += text;
      else result.push({ text, value: item.value ?? null, marks, syntax, plain: Boolean(plain) });
    }
    return result;
  };
  const expected = signature([...previous.inline, ...context.block.inline], source);
  if (!expected || JSON.stringify(expected) !== JSON.stringify(signature(joined.blocks[0]?.inline || [], left + right))) return null;
  if (/[\\*_`~#@]$/.test(left) || /^[*_`~]/.test(right) ||
      format === "latex" && /\\[A-Za-z@]+$/.test(left)) return null;
  const newline = /^\r?\n/.exec(gap)?.[0] || "", following = context.siblings[context.index + 1];
  const blank = newline && bounds.from === bounds.to && gap === newline.repeat(2) && following?.kind === "prose" && source.slice(bounds.to, following.from) === newline;
  return finish(source, before.to, blank ? before.to + newline.length : bounds.from, "");
}

// Quoting a plain YAML value puts a quote at the edge of the cell source beside it, which changes no math.
const dollarObjects = blocks => blocks.flatMap(block => block.kind === "opaque" ? block.text?.includes("$") ? [block.text.replace(/^"|"$/g, "")] : []
  : dollarObjects([...(block.inline || []), ...(block.children || [])]));
const sameDollars = (before, after) => dollarObjects(before).join("\0") === dollarObjects(after).join("\0");
/** Refuse a Markdown edit that turns text into math, or math into text. Math stops at a blank line, so the edited paragraph is enough. */
function guardMathEdit({ source, format, fields, blocks }, plan, field) {
  if (!plan || format !== "markdown" && format !== "quarto") return plan;
  const from = plan.changes[0].from, to = plan.changes.at(-1).to, blank = /\n[ \t]*\r?\n/g;
  const lineStart = at => at && source.lastIndexOf("\n", at - 1) + 1;
  let start = lineStart(from);
  while (start && source.slice(lineStart(start - 1), start).trim()) start = lineStart(start - 1);
  blank.lastIndex = to;
  const end = (blank.exec(source)?.index ?? source.length) + 1;
  const old = source.slice(start, end), next = plan.source.slice(start, end + plan.source.length - source.length);
  if (!old.includes("$") && !next.includes("$")) return plan;
  // The paragraph can stand alone only if it reads as the same text fields there as in the document.
  const local = parseDocument(old, format), first = Number(field.id.slice(1)) - local.fields.findIndex(item => item.from + start === field.from);
  const alone = !(fields[first - 1]?.to > start) && !(fields[first + local.fields.length]?.from < end) && local.fields.every((item, index) => {
    const own = fields[first + index];
    return own && own.from === item.from + start && own.to === item.to + start && own.kind === item.kind;
  });
  if (alone && sameDollars(local.blocks, parseDocument(next, format).blocks)) return plan;
  return sameDollars(blocks, parseDocument(plan.source, format).blocks) ? plan : null;
}
/** Brackets balance in Typst markup: a plan may not remove, or wrap, half of a pair. Escapes do not count. */
function splitsBrackets(source, plan) {
  let depth = 0;
  for (const bracket of source.slice(plan.changes[0].from, plan.changes.at(-1).to).replace(/\\./gs, "").replace(/[^[\]]/g, "")) if ((depth += bracket === "[" ? 1 : -1) < 0) return true;
  return depth !== 0;
}
// Structural list edits accept the classic delimiters at the parsed owner's
// edges. Each command separately checks which items and whitespace it owns.
function classicLatexList(source, ancestors) {
  const list = ancestors.at(-1);
  const opening = list && /^\\begin\{(itemize|enumerate)\}/.exec(source.slice(list.from));
  if (!opening) return null;
  const close = `\\end{${opening[1]}}`;
  const closeFrom = list.to - close.length;
  return source.startsWith(close, closeFrom) ? { list, open: opening[0], close, closeFrom } : null;
}

function documentLevelList(ancestors) {
  return ancestors.length < 2 || ancestors.length === 2 && ancestors[0].documentBody === true;
}

function leaveEmptyItem(snapshot, context, field, marker = field.marker) {
  const { source, format } = snapshot, { block, ancestors, siblings, index } = context;
  if (field.text !== "" || field.extents.length || index === 0 || siblings[index - 1].kind !== "item") return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const markerFrom = field.from - marker.length, lineFrom = source.lastIndexOf("\n", markerFrom - 1) + 1;
  let removeTo = field.from, at = lineFrom;
  if (source.slice(lineFrom, markerFrom).trim() || source.slice(markerFrom, field.from) !== marker) return null;
  const parent = ancestors.at(-1), listParent = ancestors.at(-2);
  const nestedLatex = format === "latex" && listParent && !listParent.role && !listParent.documentBody &&
    listParent.children.at(-1) === parent && ancestors.every(item => item.kind === "container") &&
    /^\r?\n[ \t]*\\end\{[A-Za-z*]+\}$/.test(source.slice(parent.to, listParent.to));
  const nestedTypst = format === "typst" && ancestors.length === 1 && parent.role === "text" &&
    /^#block\b/.test(source.slice(parent.from)) && siblings.at(-1) === block &&
    /^\r?\n[ \t]*\]$/.test(source.slice(field.from, parent.to));
  if (format === "latex") {
    const bounds = classicLatexList(source, ancestors);
    if (!bounds || siblings.at(-1) !== block || !nestedLatex && !documentLevelList(ancestors)) return null;
    const tail = source.slice(field.from, bounds.closeFrom);
    if (tail.trim()) return null;
    removeTo = bounds.closeFrom - /[ \t]*$/.exec(tail)[0].length;
    at = bounds.list.to;
  } else if (!nestedTypst && (ancestors.length || indentation(source, block)) ||
      !block.task && !/^(?:[-+*]|[1-9]\d*[.)])[ \t]+$/.test(marker) || siblings[index + 1]?.kind === "item" ||
      siblings[index + 1]?.role === "item-continuation" || source.slice(field.from, block.to).trim()) return null;
  const gapFrom = format === "latex" ? at : field.from;
  const gap = /^(?:\r?\n)*/.exec(source.slice(gapFrom))[0];
  const needed = gapFrom + gap.length < source.length ? 4 : 2;
  const missing = needed - (format === "latex" ? 0 : 1) - gap.split("\n").length + 1;
  const insert = nestedLatex ? newline : nestedTypst ? "" : newline.repeat(Math.max(0, missing));
  const removeFrom = nestedTypst ? markerFrom : lineFrom;
  const changes = [{ from: removeFrom, to: removeTo, expected: source.slice(removeFrom, removeTo), insert: format === "latex" ? "" : insert }];
  if (format === "latex" && insert) changes.push({ from: gapFrom, to: gapFrom, expected: "", insert });
  let next = source;
  for (const change of [...changes].reverse()) next = next.slice(0, change.from) + change.insert + next.slice(change.to);
  const caret = format === "latex" ? gapFrom - (removeTo - lineFrom) + newline.length * (nestedLatex ? 1 : 2)
    : nestedTypst ? markerFrom : lineFrom + newline.length;
  const fresh = parseDocument(next, format);
  return fresh.fields.some(item => item.kind === "prose" && !item.gap && item.from === caret && item.to === caret)
    ? { source: next, changes, caret } : null;
}

function unlistItem(snapshot, context, field) {
  const { source, format } = snapshot, { block, ancestors, siblings, index } = context;
  const nextBlock = siblings.slice(index + 1).find(item => item.from < item.to);
  if (block.inline[0] !== field || block.children?.length || block.role || block.extents?.length ||
      block.inline.some(item => !item.id || item.option || item.optionEnd) ||
      nextBlock && (nextBlock.role === "item-continuation" ||
        format !== "latex" && nextBlock.kind === "item" && indentation(source, nextBlock) > indentation(source, block))) return null;
  const contentFrom = Math.min(field.from, ...(field.extents || []).map(extent => extent.from));
  const contentTo = Math.max(...block.inline.flatMap(item => [item.to, ...(item.extents || []).map(extent => extent.to)]));
  const lineFrom = source.lastIndexOf("\n", Math.max(-1, block.from - 1)) + 1;
  const prefix = source.slice(lineFrom, contentFrom);
  const marker = prefix.replace(/^[ \t]*/, "");
  const raw = source.slice(contentFrom, contentTo);
  if (/[\r\n]/.test(raw) || source.slice(contentTo, block.to).trim() ||
      projectComments(raw, format).spans.length) return null;

  if (!raw) {
    const existing = leaveEmptyItem(snapshot, context, field, marker);
    if (existing) return existing;
  }
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const spacing = (gap, hasNeighbor) => hasNeighbor
    ? newline.repeat(Math.max(0, 2 - (gap.match(/\n/g)?.length ?? 0))) : "";
  const changes = [];
  const change = (from, to, insert) => changes.push({ from, to, expected: source.slice(from, to), insert });
  let newBody;
  if (format === "latex") {
    const bounds = classicLatexList(source, ancestors);
    if (!bounds || !documentLevelList(ancestors) ||
        !/^\\item[ \t]*(?:\{\}[ \t]+\[[ xX/\-]\][ \t]*)?$/.test(marker) || siblings.some(item => item.kind !== "item")) return null;
    const { list, open, close, closeFrom } = bounds;
    if (source.slice(list.from + open.length, siblings[0].from).trim() ||
        index === siblings.length - 1 && source.slice(contentTo, closeFrom).trim()) return null;
    const preceding = source.slice(0, list.from);
    const before = index ? close + newline.repeat(2)
      : spacing(/[ \t\r\n]*$/.exec(preceding)[0], Boolean(preceding.trim()));
    change(index ? lineFrom : list.from, contentFrom, before);
    newBody = changes[0].from + before.length;
    const following = source.slice(list.to);
    const after = nextBlock ? newline.repeat(2) + open + newline
      : spacing(/^[ \t\r\n]*/.exec(following)[0], Boolean(following.trim()));
    const tail = nextBlock ? source.lastIndexOf("\n", nextBlock.from - 1) + 1 : list.to;
    if (tail < contentTo || nextBlock && source.slice(contentTo, nextBlock.from).trim()) return null;
    change(contentTo, tail, after);
  } else {
    if (ancestors.length || indentation(source, block) ||
        !/^(?:[-+*]|[1-9]\d*[.)])[ \t]+(?:\[[ xX/\-]\][ \t]*)?$/.test(marker) ||
        !block.task && marker !== (block.marker ?? field.marker)) return null;
    const before = source.slice(0, lineFrom), after = source.slice(contentTo);
    const opening = spacing(/[ \t\r\n]*$/.exec(before)[0], Boolean(before.trim()));
    change(lineFrom, contentFrom, opening);
    newBody = lineFrom + opening.length;
    const closing = spacing(/^[ \t\r\n]*/.exec(after)[0], Boolean(after.trim()));
    if (closing) change(contentTo, contentTo, closing);
  }
  let next = source;
  for (const edit of [...changes].reverse()) next = next.slice(0, edit.from) + edit.insert + next.slice(edit.to);
  if (!raw && !next.trim()) return finish(source, 0, source.length, "");
  const at = newBody + field.from - contentFrom;
  const fresh = parseDocument(next, format);
  const found = fresh.fields.find(item => item.kind === "prose" && (raw ? !item.gap && item.from === at :
    item.from === item.to && item.from >= at && item.from <= at + newline.length * 3));
  const paragraph = found && contextOf(fresh.blocks, found)?.block;
  return paragraph?.kind === "prose" && paragraph.inline.length === block.inline.length &&
    paragraph.inline.every((item, index) => {
      const old = block.inline[index];
      return item.text === old.text && item.value === old.value && item.marks.join() === old.marks.join();
    }) ? { source: next, changes, caret: found.from } : null;
}

// Backspace on the blank paragraph left by unlisting an empty item. Only
// remove the break, leaving both items' native markers and text intact.
function joinListParagraph(snapshot, field, context) {
  const { source, format } = snapshot;
  if (field.text || field.extents?.length || !rootProseContext(snapshot, context) || !context.index ||
      !plainBlock(source, context.block, field)) return null;
  const previousBlock = context.siblings[context.index - 1];
  const nextBlock = context.siblings[context.index + 1];
  const before = format === "latex" && classicLatexList(source, [previousBlock]);
  const after = format === "latex" && nextBlock && classicLatexList(source, [nextBlock]);
  const previous = before ? previousBlock.children?.at(-1) : previousBlock;
  if (previous?.kind !== "item" || !previous.inline?.at(-1)?.id) return null;
  const last = previous.inline.at(-1);
  const contentEnd = Math.max(last.to, ...(last.extents || []).map(extent => extent.to));
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const boundary = before ? previousBlock.to : contentEnd;
  if (source.slice(boundary, field.from) !== newline.repeat(2)) return null;
  const next = after ? nextBlock.children?.[0] : nextBlock;
  if (next?.kind === "item") {
    const kind = item => {
      // Typst stores a checkbox in place of the bullet marker.
      const value = item.marker?.trim() ?? (item.task ? "-" : "");
      if (format === "typst" && value === "+") return "number";
      if (/^[-+*]$/.test(value)) return "bullet";
      if (/^\d+[.)]$/.test(value)) return value.at(-1);
      return null;
    };
    if (source.slice(field.to, nextBlock.from) !== newline.repeat(2)) return null;
    if (before && after && before.open === after.open) {
      // The first Backspace put the two halves in separate environments.
      const end = nextBlock.from + after.open.length;
      if (!source.startsWith(newline, end) || source.slice(contentEnd, before.closeFrom).trim() ||
          source.slice(end, next.from).trim()) return null;
      return finish(source, before.closeFrom, end + newline.length, "", contentEnd);
    }
    if (!before && !after && kind(previous) && kind(previous) === kind(next)) {
      return finish(source, contentEnd, next.from, newline, contentEnd);
    }
  }
  return finish(source, boundary, field.from, "", contentEnd);
}

function splitItemMarker(source, format, context, field) {
  if (format === "latex") return field.marker;
  if (/^[ \t]*\//.test(field.marker)) return null;
  const decimal = /^([ \t]*)([1-9]\d*)([.)])([ \t]+)$/, current = decimal.exec(field.marker);
  if (!current) return field.marker;
  const indent = block => indentation(source, block), level = indent(context.block);
  const sibling = direction => {
    for (let index = context.index + direction; index >= 0 && index < context.siblings.length; index += direction) {
      const block = context.siblings[index], other = indent(block);
      if (block.kind !== "item") return null;
      if (other === level) return decimal.exec(block.marker || "");
      if (other < level) return null;
    }
    return null;
  };
  const number = Number(current[2]), previous = format === "typst" ? null : sibling(-1);
  if (!Number.isSafeInteger(number + 1) || format === "typst" && sibling(1)) return null;
  if (format !== "typst" && number === 1) return field.marker;
  if (previous && (previous[3] !== current[3] || Number(previous[2]) !== number - 1)) return null;
  return current[1] + (number + 1) + current[3] + current[4];
}

function splitItemEnd(snapshot, context, field, wrappers) {
  const { source, format } = snapshot, { block } = context;
  const first = block.inline[0];
  if (!first.id || block.inline.at(-1) !== field) return null;
  const bodyFrom = styleExtents(first)[0]?.from ?? first.from;
  let at = field.to;
  for (let index = wrappers.length - 1; index >= 0; index--) {
    const wrapper = wrappers[index];
    if (wrapper.bodyTo !== at) return null;
    at = wrapper.to;
  }
  if (source.slice(at, block.to).trim()) return null;
  const lineFrom = source.lastIndexOf("\n", block.from - 1) + 1;
  const prefix = source.slice(lineFrom, bodyFrom);
  if (source.slice(lineFrom, block.from).trim() || /[\r\n]/.test(prefix)) return null;
  const indent = /^[ \t]*/.exec(prefix)[0];
  let marker;
  if (block.task) {
    const box = block.task.boxAt - lineFrom;
    if (source.slice(block.task.boxAt - 1, block.task.boxAt + 2) !== `[${block.task.box}]` ||
        box <= indent.length || !/^[ \t]*$/.test(prefix.slice(box + 2))) return null;
    if (!field.text && first === field) return leaveEmptyItem(snapshot, context, field, prefix.slice(indent.length));
    marker = prefix.slice(indent.length, box) + " " + prefix.slice(box + 1);
    if (!/[ \t]$/.test(marker)) marker += " ";
  } else {
    if (!first.marker || block.extents?.length || first.option || block.inline.some(item => item.optionEnd) ||
        prefix !== indent + first.marker && prefix !== first.marker) return null;
    marker = splitItemMarker(source, format, context, first);
    if (marker == null) return null;
    if (prefix === first.marker) marker = marker.slice(indent.length);
  }
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const plan = finish(source, at, at, newline + indent + marker);
  const fresh = parseDocument(plan.source, format);
  const empty = fresh.fields.find(item => item.kind === "item" && item.from === plan.caret && item.to === plan.caret);
  const sibling = empty && contextOf(fresh.blocks, empty);
  return sibling && sibling.index === context.index + 1 &&
    sibling.ancestors.length === context.ancestors.length &&
    (!block.task || sibling.block.task?.box === " ") ? plan : null;
}

function embeddedEdit(snapshot, field, op) {
  const region = field.region, inner = region?.snapshot;
  if (snapshot.format !== "latex" || inner?.format !== "markdown" || !Number.isInteger(region.from) || region.from < 0 ||
      typeof inner.source !== "string" || snapshot.source.slice(region.from, region.from + inner.source.length) !== inner.source) return null;
  if (!(op.kind === "replace" && typeof op.text === "string" && !/[\r\n]/.test(op.text) ||
      op.kind === "mark" && ["strong", "em"].includes(op.mark))) return null;
  const original = ownedField(inner, region.id)?.field;
  if (!original || original.codec === "embedded" || field.from !== region.from + original.from || field.to !== region.from + original.to ||
      field.text !== original.text || field.value !== original.value || field.marks.length !== original.marks.length || field.marks.some((mark, index) => mark !== original.marks[index])) return null;
  const plan = planEdit(inner, { ...op, id: region.id });
  if (!plan || !Number.isInteger(plan.caret) || !embeddedBodySafe(plan.source) || plan.changes.some(change =>
      !Number.isInteger(change.from) || !Number.isInteger(change.to) || change.from < 0 || change.to < change.from || change.to > inner.source.length ||
      inner.source.slice(change.from, change.to) !== change.expected || /[\r\n]/.test(change.expected + change.insert))) return null;
  return { changes: plan.changes.map(change => ({ ...change, from: region.from + change.from, to: region.from + change.to })),
    source: snapshot.source.slice(0, region.from) + plan.source + snapshot.source.slice(region.from + inner.source.length), caret: region.from + plan.caret };
}

/** Apply a semantic operation to one immutable native-source snapshot. */
export function planEdit(snapshot, op) {
  let gap = op && ownedField(snapshot, op.id)?.field;
  if (gap && op.kind === "join" && op.side === "next") {
    const context = contextOf(snapshot.blocks, gap), next = context?.siblings[context.index + 1];
    if (gap.kind !== "prose" || op.from !== gap.text.length || context?.block.inline.at(-1) !== gap || next?.kind !== "prose" || !next.inline?.[0]?.id) return null;
    op = { kind: "join", id: next.inline[0].id };
    gap = ownedField(snapshot, op.id)?.field;
  }
  if (gap?.codec === "embedded") return embeddedEdit(snapshot, gap, op);
  if (gap?.gap) {
    const opened = (op.kind === "split" || op.kind === "replace" && op.text) && openParagraph(snapshot, gap.from);
    const typed = opened && planEdit(opened.fresh, { ...op, id: opened.field.id });
    return typed ? finish(snapshot.source, gap.from, gap.from,
      typed.source.slice(gap.from, typed.source.length - snapshot.source.length + gap.from), typed.caret) : null;
  }
  const plan = planChange(snapshot, op);
  const field = plan && snapshot.fields[Number(op.id.slice(1))];
  if (plan && snapshot.format === "typst" && spelling(field) !== "typst-string" && spelling(field) !== "inline-code" &&
      (movesTypstMarkup(snapshot.source, plan) || splitsBrackets(snapshot.source, plan))) return null;
  if (plan && (snapshot.format === "markdown" || snapshot.format === "quarto") && (!keepsSpans(snapshot.source, field, plan) || !keepsCitationKey(snapshot.source, field, plan))) return null;
  if (plan && snapshot.format === "org") return guardOrgEdit(snapshot, op, field, plan);
  return plan && guardMathEdit(snapshot, guardLinkEdit(field, plan), field);
}
function ownedField(snapshot, id) {
  if (!snapshot || typeof snapshot.source !== "string" || !supportsFormat(snapshot.format) ||
      !Array.isArray(snapshot.fields) || !Array.isArray(snapshot.blocks)) return null;
  const { source, format } = snapshot;
  if (typeof id !== "string" || !/^f(?:0|[1-9]\d*)$/.test(id)) return null;
  const field = snapshot.fields[Number(id.slice(1))];
  if (!field || field.id !== id) return null;
  const marks = field.marks || [];
  if (!["prose", "heading", "cell", "item"].includes(field.kind) || !Number.isInteger(field.from) || !Number.isInteger(field.to) || field.from < 0 || field.to < field.from || field.to > source.length ||
      !validText(field.text) || source.slice(field.from, field.to) !== field.text ||
      !Array.isArray(marks) || marks.some(mark => !styleMarks.includes(mark) && !(mark === "code" && (field.codec === "inline-code" || field.codec === "embedded")))) return null;
  if (field.source != null && field.source !== source) return null;
  const wrappers = wrappersFor(field, source);
  if (!wrappers || marks.some(mark => mark !== "code" && !wrappers.some(wrapper => wrapper.mark === mark)) && wrappers.length) return null;
  return { field, marks, wrappers };
}
const fieldEdges = (field, from, to) => edge(field.text, from) && edge(field.text, to) && to >= from &&
  (field.value == null || (from === 0 || from === field.text.length) && (to === 0 || to === field.text.length));

// Re-read only the protected owner and its edited native seam, not the document.
function keepsTypstSeam(snapshot, field, change, typed) {
  if (snapshot.format !== "typst" || change.from < field.from || !/^[.:]*$/.test(field.text.slice(0, change.from - field.from))) return true;
  if (!field.from || /\s/.test(snapshot.source[field.from - 1])) return true;
  const context = contextOf(snapshot.blocks, field), inline = context?.block.inline;
  const previous = inline?.[inline.findIndex(item => item.id === field.id) - 1];
  const owner = previous?.to === field.from && previous.kind === "opaque" ? previous
    : previous?.extents?.find(extent => extent.to === field.from && /[#@]/.test(snapshot.source[extent.from]));
  if (!owner || !/[#@]/.test(snapshot.source[owner.from])) return true;
  const prefix = snapshot.source.slice(owner.from, change.from);
  const text = prefix + change.insert + snapshot.source.slice(change.to, Math.max(field.to, change.to + 2));
  const terminated = change.insert.startsWith(";") && !typed.startsWith(";");
  try { return typstTokenAt(text, 0, text.length)?.to === field.from - owner.from + Number(terminated); }
  catch (error) { if (error instanceof TooDeep) return false; throw error; }
}

function replaceInlineCode(source, format, field, from, to, text) {
  if (field.fixed || field.caption || !validText(text) || /[\x00-\x1f\x7f]/.test(text)) return null;
  const extent = field.extents.at(-1);
  if (!extent?.code || extent.from >= extent.bodyFrom || extent.bodyFrom > field.from ||
      extent.bodyTo < field.to || extent.bodyTo >= extent.to) return null;
  const insert = extent.code === "texttt" ? escapeNativeText(text, "latex") : text;
  const body = source.slice(extent.bodyFrom, from) + insert + source.slice(to, extent.bodyTo);
  if (field.kind === "cell" && (format === "markdown" || format === "quarto") && /[|{([]/.test(text)) return null;
  if (field.kind === "cell" && extent.code === "verb" && /[&{}\\%]/.test(text)) return null;
  const delimiter = source[extent.bodyTo];
  if (extent.code === "texttt") {
    if (!body || /`|--|''/.test(body)) return null;
  } else if (!body || body.includes(delimiter) ||
      extent.code === "ticks" && (body.trimStart() !== body || format === "quarto" && quartoInlineExpression(body)) ||
      extent.code === "org" && body.trim() !== body) {
    return null;
  }
  return finish(source, from, to, insert);
}

function planChange(snapshot, op) {
  if (!op) return null;
  const owned = ownedField(snapshot, op.id);
  if (!owned) return null;
  const { source, format } = snapshot, { field, marks, wrappers } = owned;
  if (field.codec === "embedded") return null;
  const codec = spelling(field);
  if (!spellings.has(codec) || codec === "typst-string" && format !== "typst") return null;
  if (format === "org" && (field.orgCell || field.orgKeyword) &&
      (op.kind === "split" || op.kind === "join" || op.kind === "replace" && /[\r\n]/.test(op.text))) return null;
  if (codec !== "native" && (op.kind !== "replace" || typeof op.text !== "string" || /[\r\n]/.test(op.text))) return null;
  if (codec === "option" && /[\[\]]/.test(op.text)) return null;
  const localFrom = op.from, localTo = op.kind === "split" ? localFrom : op.to;
  if (op.kind !== "join" && !fieldEdges(field, localFrom, localTo)) return null;
  let from = field.from + localFrom, to = field.from + localTo;
  if (codec === "inline-code") return replaceInlineCode(source, format, field, from, to, op.text);
  if (op.kind === "replace") {
    if (!validText(op.text) || (format === "markdown" || format === "quarto") && marks.some(scriptMark) && /[^\S ]/.test(op.text)) return null;
    // At the start of some LaTeX environments and items, TeX would read this "[" or "<" as an argument.
    if (field.bracket?.includes((field.text.slice(0, localFrom) + op.text + field.text.slice(localTo)).trimStart()[0])) return null;
    if (/[\r\n]/.test(op.text)) return paste(snapshot, field, from, to, op.text);
    if (!op.text && localFrom === 0 && localTo === field.text.length && marks.length) {
      if (codec === "fixed") return null;
      if (!wrappers.length) return null;
      let start = from, end = to;
      for (let index = wrappers.length - 1; index >= 0; index--) {
        const wrapper = wrappers[index];
        if (wrapper.bodyFrom !== start || wrapper.bodyTo !== end) break;
        start = wrapper.from;
        end = wrapper.to;
      }
      const before = source.slice(source.lastIndexOf("\n", start - 1) + 1, start);
      if (format === "latex" && /\\[A-Za-z@]+\s*$/.test(before) ||
          format === "typst" && /#[A-Za-z_][\w.-]*$/.test(before) && /^[\p{L}\p{N}_[(]/u.test(source.slice(end))) return null;
      if (codec === "native" || codec === "option") return finish(source, start, end, "");
      from = start; to = end;
    }
    // Emptying the guarded field must not move a following opener to the start either.
    if (!op.text && localFrom === 0 && localTo === field.text.length && field.bracket?.includes(source.slice(to).trimStart()[0])) return null;
    const encoded = spellEdit(snapshot, field, codec, op.text, from, to);
    return encoded && (codec !== "native" || keepsTypstSeam(snapshot, field, encoded, op.text))
      ? finish(source, encoded.from, encoded.to, encoded.insert, encoded.caret) : null;
  }
  if (op.kind === "mark") {
    if (!styleMarks.includes(op.mark)) return null;
    if (marks.includes(op.mark)) return localFrom === 0 && localTo === field.text.length
      ? removeMarks(source, field, wrappers, op.mark) : null;
    if (from === to) return null;
    const text = source.slice(from, to);
    if (text.trim() !== text || /[\r\n]/.test(text)) return null;
    if (format === "typst" && !scriptMark(op.mark) && /[\p{L}\p{N}]/u.test((field.text[localFrom - 1] || "") + (field.text[localTo] || ""))) return null;
    if (scriptMark(op.mark) && (marks.some(scriptMark) || (format === "markdown" || format === "quarto") && /\s/.test(text))) return null;
    const delimiters = styleDelimiter(format, op.mark);
    if (!delimiters) return null;
    const [open, close] = delimiters;
    if (format === "typst") {
      const before = source.slice(source.lastIndexOf("\n", from - 1) + 1, from), linked = typstLinkTest(before + open + text + close);
      if (linked(before.length) || linked(before.length + open.length + text.length)) return null;
    }
    // Insert only the delimiters, so text a peer types inside stays inside.
    return { changes: [{ from, to: from, expected: "", insert: open }, { from: to, to, expected: "", insert: close }],
      source: source.slice(0, from) + open + text + close + source.slice(to), caret: from + open.length + text.length };
  }
  if (op.kind !== "split" && op.kind !== "join") return null;
  const context = contextOf(snapshot.blocks, field);
  if (!context) return null;
  if (context.block.kind === "prose") return proseStructure(snapshot, op, field, wrappers, context);
  if (op.kind === "split" && (format === "markdown" || format === "quarto") &&
      context.block.kind === "heading" && !context.ancestors.length && context.block.inline.at(-1) === field &&
      localFrom === field.text.length) {
    // Keep the entire heading line intact, including closing emphasis. A
    // following block may start immediately on the next line.
    const at = context.block.to - (/\r?\n$/.exec(source.slice(0, context.block.to))?.[0].length ?? 0);
    const newline = source.includes("\r\n") ? "\r\n" : "\n";
    const separator = newline.repeat(2);
    const pad = source.startsWith(newline, at) && !source.startsWith(separator, at) && at + newline.length < source.length;
    return finish(source, at, at, separator + (pad ? newline : ""), at + separator.length);
  }
  if (op.kind === "join" && op.side == null && localFrom === 0 && context.block.kind === "item") {
    return unlistItem(snapshot, context, field);
  }
  if (op.kind === "split" && context.block.kind === "item" && localFrom === field.text.length &&
      (context.block.task || marks.length || context.block.inline.length > 1)) return splitItemEnd(snapshot, context, field, wrappers);
  if (context.block.inline?.length !== 1 || context.block.inline[0].id !== field.id || marks.length) return null;
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  if (op.kind === "split") {
    if (context.block.kind !== "item" || field.kind !== "item" || typeof field.marker !== "string" || !field.marker ||
        field.bracket?.includes(field.text.slice(localFrom).trimStart()[0])) return null;
    if (!field.text) return leaveEmptyItem(snapshot, context, field);
    const markerFrom = field.from - field.marker.length;
    const lineFrom = source.lastIndexOf("\n", markerFrom - 1) + 1;
    const indent = source.slice(lineFrom, markerFrom);
    if (markerFrom < context.block.from || /[\r\n]/.test(field.marker) || source.slice(markerFrom, field.from) !== field.marker ||
        /[^ \t]/.test(indent + source.slice(context.block.from, markerFrom)) || source.slice(field.to, context.block.to).trim()) return null;
    const marker = splitItemMarker(source, format, context, field);
    return marker == null ? null : finish(source, from, from, newline + indent + marker);
  }
  return null;
}

/** Newlines for one empty paragraph at a line start or the end of the file: two before it and two after, less those already before. */
function openParagraph({ source, format }, at) {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const present = /(?:\r?\n)*$/.exec(source.slice(Math.max(0, at - 4), at))[0].replaceAll("\r", "").length;
  const lead = newline.repeat(at ? Math.max(0, 2 - present) : 0), caret = at + lead.length;
  const plan = finish(source, at, at, lead + (at < source.length ? newline.repeat(2) : ""), caret);
  const fresh = parseDocument(plan.source, format);
  const field = fresh.fields.find(item => item.kind === "prose" && item.from === caret && item.to === caret && !item.gap);
  return field ? { plan, fresh, field } : null;
}
