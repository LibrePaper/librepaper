import { fixtureAdjacency } from "./fixture-adjacency.mjs";
// Runs the edit fixtures (tools/syntax-inventory/edits/fixtures.json) through the planner.
// The contract is tools/syntax-inventory/edits/README.md.
import { isDeepStrictEqual } from "node:util";
import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markSpecs, nodeSpecs, parse, serialize } from "../../web/src/lib/prosemirror/core.js";
import { createPositionMap } from "../../web/src/lib/prosemirror/positions.js";
import { planTransaction } from "../../web/src/lib/prosemirror/planner.js";
import { parseQuartoCell } from "../../web/src/lib/prosemirror/cells.js";
import { transactionChangesContextDefinition, applyProjectionUpdate } from "../../web/src/lib/prosemirror/context-reconcile.js";

const schema = new Schema({ nodes: nodeSpecs, marks: markSpecs });
const KINDS = ["unchanged", "beside", "type", "typing", "hidden", "object-delete", "object-source"];
const FORMATS = ["latex", "typst", "markdown", "quarto"];
const OBJECT_TYPES = new Set(["math_inline", "math_display", "citation", "literal", "raw_inline", "raw_block", "figure", "quarto_cell", "paragraph"]);
// Types the object dialog edits, through the first of EXPRESSION_ATTRS they carry (editor.js).
const DIALOG_TYPES = new Set(["math_inline", "math_display", "citation", "literal", "raw_inline", "raw_block", "quarto_cell", "paragraph"]);
const EXPRESSION_ATTRS = ["expression", "value", "tex", "source"];
const BOOKKEEPING = new Set(["raw", "original", "originalValue", "bodyOriginal", "leading", "trailing", "source", "prefix", "suffix", "tail"]);
const footnoteDefinition = node => node?.type?.name === "paragraph" && /^\[\^[^\]\r\n]+\]:/.test(node.attrs?.leading || "");
const objectNode = node => (node.type.name !== "literal" || /^\[\^[^\]\r\n]+\]$/.test(node.attrs.raw)) && OBJECT_TYPES.has(node.type.name) && (node.type.name !== "paragraph" || footnoteDefinition(node));

class Failure extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}
const fail = (reason, message) => {
  throw new Failure(reason, message);
};
const show = (text) => text.replace(/\n/g, "\\n");
const splice = (text, from, to, insert) => text.slice(0, from) + insert + text.slice(to);
const docFor = (source, format) => schema.nodeFromJSON(parse(source, format));

function context(f) {
  const doc = docFor(f.source, f.format);
  return {
    source: f.source,
    format: f.format,
    doc,
    map: createPositionMap(doc, f.source, f.format),
    state: EditorState.create({ schema, doc }),
  };
}

// Visual span of `text` at source offset `at`. Fails unless editable text really holds it there.
function editableSpan(ctx, at, text) {
  const from = ctx.map.toVisual(at, 1);
  const to = ctx.map.toVisual(at + text.length, -1);
  if (!Number.isInteger(from) || !Number.isInteger(to)) fail("not-editable", `${JSON.stringify(text)} has no visual position`);
  let atom = false;
  ctx.doc.nodesBetween(from, to, (node) => {
    if (node.isLeaf && !node.isText) atom = true;
  });
  if (atom || ctx.doc.textBetween(from, to, "", "") !== text) fail("not-editable", `${JSON.stringify(text)} is not editable text`);
  return { from, to };
}

function sourceRange(ctx, pos, node) {
  if (node.isBlock) {
    const block = ctx.map.blocks.find((entry) => entry.from === pos);
    if (block) return Number.isInteger(block.start) ? { from: block.start, to: block.end } : null;
  }
  const from = ctx.map.toSource(pos, -1);
  const to = ctx.map.toSource(pos + node.nodeSize, 1);
  return Number.isInteger(from) && Number.isInteger(to) ? { from, to } : null;
}

// The object node whose source is exactly `text` (blocks compared without their blank lines).
function findObject(ctx, text, start) {
  let found = null;
  ctx.doc.descendants((node, pos) => {
    if (found || !objectNode(node)) return;
    const range = sourceRange(ctx, pos, node);
    if (!range) return;
    const actual = ctx.source.slice(range.from, range.to);
    if (node.isBlock ? range.from <= start && start < range.to && (actual.trim() === text || actual.trimEnd() === text) : range.from === start && actual === text) found = { node, pos };
  });
  return found;
}

function requireObject(ctx, text, start) {
  const found = findObject(ctx, text, start);
  if (!found) fail("no-object-node", `no object node owns exactly ${JSON.stringify(text)}`);
  // In Typst, a space after the opening dollar makes a display equation.
  if (ctx.format === "typst" && /^\$\s/.test(text) && found.node.type.name !== "math_display") {
    fail("display-math-is-inline", `${JSON.stringify(text)} is a display equation but is shown inline`);
  }
  return found;
}

// A block removed: its neighbours stay separated the way they were, by a blank line if either side had one.
function removedBlock(source, from, to, preserveParagraphs = false) {
  const before = source.slice(0, from), after = source.slice(to);
  const left = before.trimEnd(), right = after.trimStart();
  const gaps = [before.slice(left.length), after.slice(0, after.length - right.length)];
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const next = right && gaps[1].includes("\n") ? after.slice(gaps[1].lastIndexOf("\n") + 1) : right;
  if (!left) return next;
  if (!right) return left + newline;
  const blank = preserveParagraphs || gaps.some(gap => /\n[ \t]*\r?\n/.test(gap));
  return left + newline.repeat(blank ? 2 : 1) + next;
}

// Where a marker can be typed in an object's source and leave it well formed:
// at the end of the second line, or before the closing delimiters of a single line.
function markerOffset(text) {
  // Rename the generated control sequence inside its delimiters.
  if (text.startsWith("\\csname ") && text.endsWith("\\endcsname")) return text.lastIndexOf("\\endcsname");
  // Edit the scaled formula inside its math delimiters.
  if (text.startsWith("\\resizebox") && text.endsWith("$}")) return text.length - 2;
  // Edit inside the leading string, leaving a chained call syntactically intact.
  if (/^#\("\S/.test(text)) return 3;
  // Keep an empty hypertarget empty when the object-source fixture edits it.
  const emptyTarget = /^\\hypertarget\{([^{}]+)\}\{\}$/.exec(text);
  if (emptyTarget) return text.indexOf("{") + 1 + Math.floor(emptyTarget[1].length / 2);
  const lines = text.split("\n");
  if (lines.length > 2) return lines[0].length + 1 + lines[1].replace(/[\\\s]+$/, "").length;
  // Escaped closers such as \} are content, not delimiters.
  return text.replace(/(?:(?<!\\)[)\]}"'`|>;\s])+$/, "").length;
}

function checkUndo(source, result) {
  let shift = 0;
  const inverse = [...(result.changes ?? [])]
    .sort((a, b) => a.from - b.from)
    .map((change) => {
      const from = change.from + shift;
      shift += change.insert.length - (change.to - change.from);
      return { from, to: from + change.insert.length, insert: change.expected, expected: change.insert };
    });
  let value = result.source;
  for (const change of inverse.reverse()) {
    if (value.slice(change.from, change.to) !== change.expected) fail("undo", `undo: the splice at ${change.from} does not match the edited source`);
    value = splice(value, change.from, change.to, change.insert);
  }
  if (value !== source) fail("undo", `undo: reversing the change gives ${JSON.stringify(value)}, not the original`);
}

// What the source cannot hold is dropped: empty paragraphs and spaces at the edges of a text block.
function visible(content) {
  const inline = content.some((node) => node.type === "text");
  if (!inline) return content.filter((node) => node.type !== "paragraph" || node.content?.length);
  const nodes = content.map((node) => ({ ...node }));
  if (nodes[0].type === "text") nodes[0].text = nodes[0].text.trimStart();
  if (nodes.at(-1).type === "text") nodes.at(-1).text = nodes.at(-1).text.trimEnd();
  return nodes.filter((node) => node.type !== "text" || node.text);
}

// Bookkeeping attrs are dropped; the rest of the JSON must match a fresh parse exactly.
const tableOffsets = new Set(["sourceFrom", "sourceTo", "separatorFrom", "separatorTo", "openEnd", "closeStart", "callOpen", "callClose"]);
function normalize(json) {
  if (Array.isArray(json)) return json.map(normalize);
  if (!json || typeof json !== "object") return json;
  const out = {};
  for (const [key, value] of Object.entries(json)) {
    out[key] = key === "attrs" ? Object.fromEntries(Object.entries(value).filter(([name, attr]) => {
      if (BOOKKEEPING.has(name)) return false;
      if (json.type === "container" && (name === "figureRanges" || name === "sourceRanges")) return false;
      if (json.type === "figure" && name === "captionRanges") return false;
      // The original cell text and offsets are cached for splicing. Compare
      // the actual text, marks and alignment in the parsed children.
      if (json.type === "table_cell" && name === "visibleText") return false;
      if (json.type === "container" && ["bodyStart", "bodyEnd", "titleFrom", "titleTo", "recipientFrom", "recipientTo"].includes(name) && typeof attr === "number") return false;
      return !((json.type === "table" || json.type === "table_cell") && tableOffsets.has(name) && typeof attr === "number");
    })) : normalize(value);
  }
  // Splice positions move with edits. Keep the order and kind of each item.
  if (json.type === "container" && Array.isArray(out.attrs?.listRanges)) {
    out.attrs.listRanges = out.attrs.listRanges.map(({ from, to, ...item }) => item);
  }
  if (out.content) out.content = visible(out.content);
  return out;
}

function checkReparse(doc, source, format) {
  let fresh;
  try {
    fresh = normalize(docFor(source, format).toJSON());
  } catch (err) {
    fail("reparse", `reparse: parsing the edited source failed: ${err.message}`);
  }
  if (!isDeepStrictEqual(normalize(doc.toJSON()), fresh)) fail("reparse", `reparse: the edited document differs from parsing ${JSON.stringify(source)}`);
}

// Plans one transaction and checks the source, then undo and reparse.
function edit(ctx, build, expected) {
  const tr = build(ctx.state.tr);
  const after = ctx.state.apply(tr);
  const result = planTransaction({ before: ctx.state, after, source: ctx.source, format: ctx.format, map: ctx.map, transactions: [tr] });
  if (typeof result.reason === "string") fail(result.reason, `planner rejected the edit: ${result.reason}`);
  if (result.source !== expected) fail("wrong-source", `expected ${JSON.stringify(expected)}\n     got ${JSON.stringify(result.source)}`);
  checkUndo(ctx.source, result);
  const committedDoc = transactionChangesContextDefinition([tr], ctx.format)
    ? applyProjectionUpdate(after.tr, docFor(result.source, ctx.format)).doc : after.doc;
  checkReparse(committedDoc, result.source, ctx.format);
}

// In the fixed-width examples a longer word consumes following padding.
// The last column can grow freely unless the row ends in a grid border.
function expectedTextEdit(f, at, text, replacement) {
  // The fixture edits punctuation immediately after a TeX control word.
  // If the replacement begins with a letter, TeX would absorb it into the
  // command name, so the independent source expectation keeps a terminator.
  if (f.format === "latex" && text === "." && /^[A-Za-z]/.test(replacement) &&
      /(?<!\\)(?:\\\\)*\\[A-Za-z@]+$/.test(f.source.slice(0, at))) {
    return splice(f.source, at, at + text.length, "{}" + replacement);
  }
  if (f.format === "typst" && /^[\p{L}\p{N}_]/u.test(replacement)) {
    const before = f.source.slice(0, at);
    if (/@[\w:.-]+$/.test(before)) return splice(f.source, at, at + text.length, `\\${replacement}`);
    if (/#(?:[A-Za-z_][\w-]*)(?:\.[A-Za-z_][\w-]*)*$/.test(before)) return splice(f.source, at, at + text.length, `;${replacement}`);
  }
  const grid = f.id.startsWith("markdown.table.grid");
  const firstColumn = ["markdown.table.simple", "markdown.table.simple-headerless", "markdown.table.multiline"].includes(f.id) &&
    ["Item", "Apple", "Pear", "Name", "Alpha", "Beta"].includes(text);
  if (grid || firstColumn) {
    const spaces = /^ */.exec(f.source.slice(at + text.length))[0];
    return splice(f.source, at, at + text.length + spaces.length, replacement.padEnd(text.length + spaces.length));
  }
  return splice(f.source, at, at + text.length, replacement);
}

function checksFor(f) {
  const checks = [];
  const add = (name, kind, run) => checks.push({ name, kind, run });

  add(`${f.id} unchanged`, "unchanged", () => {
    const out = serialize(parse(f.source, f.format), f.format);
    if (out !== f.source) fail("round-trip", `serialize gave ${JSON.stringify(out)}`);
  });

  for (const { text, at } of f.type) {
    add(`${f.id} type:${text}`, "type", (ctx) => {
      const span = editableSpan(ctx, at, text);
      // Editing a shortcut label must preserve its original definition key.
      const shortcut = f.id === "markdown.link.shortcut" && f.source.slice(at - 1, at + text.length + 1) === '[' + text + ']';
      const expected = expectedTextEdit(f, at, text, shortcut ? "Zebra][" + text : "Zebra");
      edit(ctx, (tr) => tr.insertText("Zebra", span.from, span.to), expected);
    });
  }
  if (f.type.length) {
    const { text, at } = f.type[0];
    add(`${f.id} typing`, "typing", (ctx) => {
      editableSpan(ctx, at, text);
      const middle = at + Math.floor(text.length / 2);
      const pos = ctx.map.toVisual(middle, 1);
      if (!Number.isInteger(pos)) fail("not-editable", `no visual position inside ${JSON.stringify(text)}`);
      const markPos = Math.min(Math.max(pos, 1), ctx.doc.content.size - 1);
      const marks = ctx.doc.resolve(markPos).nodeAfter?.marks ?? ctx.doc.resolve(markPos).marks();
      edit(ctx, (tr) => tr.setStoredMarks(marks).insertText("x", pos), expectedTextEdit(f, at, text, splice(text, middle - at, middle - at, "x")));
    });
  }

  if (f.beside) {
    for (const side of fixtureAdjacency(f.beside)) {
      const word = side === "before" ? "Before" : "After";
      add(`${f.id} beside:${word.toLowerCase()}`, "beside", (ctx) => {
        const at = f.source.indexOf(`${word} stays.`);
        if (at < 0) fail("not-editable", `"${word} stays." is missing from the document`);
        const span = editableSpan(ctx, at, word);
        const end = at + word.length;
        edit(ctx, (tr) => tr.insertText("x", span.to), splice(f.source, end, end, "x"));
      });
    }
  }

  for (const text of f.hidden) {
    add(`${f.id} hidden:${text}`, "hidden", (ctx) => {
      const from = ctx.map.toVisual(f.offset, 1);
      const to = ctx.map.toVisual(f.offset + f.example.length, -1);
      const range = Number.isInteger(from) && Number.isInteger(to) ? [from, to] : [0, ctx.doc.content.size];
      const textblocks = [];
      ctx.doc.nodesBetween(range[0], range[1], (node) => {
        if (node.isTextblock) textblocks.push(node.textContent);
      });
      if (textblocks.some((value) => value.includes(text))) fail("markup-visible", `${JSON.stringify(text)} is editable text`);
    });
  }

  for (const { text, at: start } of f.objects) {
    const end = start + text.length;
    const name = show(text);
    const mathComments = f.id === "latex.math.comment-in-math" ? "% first step\n% second step, with $ in the comment"
      : f.id === "typst.math.comment" ? "// first term\n/* second */" : null;
    add(`${f.id} object:${name} delete`, "object-delete", (ctx) => {
      const found = requireObject(ctx, text, start);
      let preserveParagraphs = false;
      if (found.node.isBlock) {
        const resolved = ctx.doc.resolve(found.pos);
        const index = resolved.index();
        preserveParagraphs = index > 0 && index + 1 < resolved.parent.childCount &&
          resolved.parent.child(index - 1).type.name === "paragraph" && resolved.parent.child(index + 1).type.name === "paragraph";
      }
      const lineStart = f.source.lastIndexOf("\n", start - 1) + 1;
      const indent = f.source.slice(lineStart, start);
      const nestedLine = found.node.isBlock && ctx.doc.resolve(found.pos).depth > 0 &&
        /^[ \t]*$/.test(indent) && /^[ \t]*\r?\n/.exec(f.source.slice(end));
      // A nested block owns its following blank lines before a sibling.
      // Keep whitespace belonging to the closing fence when it is last.
      const parent = ctx.doc.resolve(found.pos);
      const separator = nestedLine && parent.index() + 1 < parent.parent.childCount
        ? /^[ \t]*\r?\n(?:[ \t]*\r?\n)*/.exec(f.source.slice(end)) : nestedLine;
      const expected = mathComments ? splice(f.source, start, end, mathComments)
        : separator ? splice(f.source, lineStart, end + separator[0].length, "")
        : parent.parent.attrs.environment === "typst-subfigures-grid" ? splice(f.source, start, end, "")
        : found.node.isBlock ? removedBlock(f.source, start, end, preserveParagraphs) : splice(f.source, start, end, "");
      edit(ctx, (tr) => tr.delete(found.pos, found.pos + found.node.nodeSize), expected);
    });
    add(`${f.id} object:${name} source`, "object-source", (ctx) => {
      const found = requireObject(ctx, text, start);
      if (mathComments) {
        const term = f.format === "latex" ? "a &= b" : "a + b";
        const next = term.replace("b", "B");
        const value = found.node.attrs.value.replace(term, next);
        return edit(ctx, tr => tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, value }), f.source.replace(term, next));
      }
      if (found.node.type.name === "figure") {
        const range = sourceRange(ctx, found.pos, found.node);
        if (!range) fail("not-editable", "the figure has no complete native source range");
        const value = ctx.source.slice(range.from, range.to);
        const caption = found.node.firstChild?.textContent || "";
        const captionAt = caption ? value.indexOf(caption) : -1;
        const offset = captionAt >= 0 ? captionAt + Math.floor(caption.length / 2) : markerOffset(value.trim());
        const at = range.from + offset;
        const expected = splice(f.source, at, at, "Zq");
        const updatedDoc = docFor(expected, f.format);
        const updatedNode = updatedDoc.nodeAt(found.pos);
        if (!updatedNode || updatedNode.type !== found.node.type) fail("wrong-source", "editing the figure source no longer parses as a figure");
        edit(ctx, (tr) => tr.replaceWith(found.pos, found.pos + found.node.nodeSize, updatedNode), expected);
        return;
      }
      if (!DIALOG_TYPES.has(found.node.type.name) || found.node.type.name === "paragraph" && !footnoteDefinition(found.node)) fail("not-editable", `${found.node.type.name} has no source the object dialog edits`);
      const attr = ["quarto_cell", "literal"].includes(found.node.type.name) || footnoteDefinition(found.node) ? "raw" : EXPRESSION_ATTRS.find((key) => key in found.node.attrs);
      if (!attr) fail("not-editable", `${found.node.type.name} has no source the object dialog edits`);
      const value = String(found.node.attrs[attr]);
      const definition = footnoteDefinition(found.node);
      const hiddenTypstSeparator = f.format === "typst" && found.node.type.name === "raw_inline" && text === `${value};`;
      const core = definition || hiddenTypstSeparator ? text : value.trim();
      const index = text.indexOf(core);
      if (!core || index < 0) fail("wrong-source", `the ${attr} attribute is not in the object's source`);
      // An escape has no editable payload. Replace the glyph with another valid escape.
      if (f.format === "typst" && core === "\\$") {
        const at = start + index + 1;
        return edit(ctx, tr => tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, [attr]: value.replace(core, "\\#") }), splice(f.source, at, at + 1, "#"));
      }
      if (f.format === "latex" && found.node.type.name === "raw_inline" && core === "\\-") {
        // A discretionary hyphen has no payload: edit it to a valid escaped glyph.
        const expected = splice(f.source, start + index, start + index + core.length, "\\%");
        const updatedDoc = docFor(expected, f.format);
        const updatedNode = updatedDoc.nodeAt(found.pos);
        if (updatedNode?.type.name !== "literal" || updatedNode.attrs.raw !== "\\%" ||
            serialize(updatedDoc.toJSON(), f.format) !== expected) {
          fail("wrong-source", "the edited discretionary hyphen is not an exact native inline glyph");
        }
        return edit(ctx, tr => tr.replaceWith(found.pos, found.pos + found.node.nodeSize, updatedNode), expected);
      }
      if (f.format === "latex" && found.node.type.name === "raw_inline" && core === "\\protect\\footnotemark") {
        // This payload-free command accepts an optional note number; letters would rename it.
        const updated = value.replace(core, `${core}[2]`);
        const expected = splice(f.source, start + index + core.length, start + index + core.length, "[2]");
        const updatedDoc = docFor(expected, f.format);
        const updatedNode = updatedDoc.nodeAt(found.pos);
        if (updatedNode?.type.name !== "raw_inline" || updatedNode.attrs[attr] !== updated ||
            serialize(updatedDoc.toJSON(), f.format) !== expected) {
          fail("wrong-source", "the numbered protected footnote marker is not an exact source atom");
        }
        return edit(ctx, tr => tr.setNodeMarkup(found.pos, undefined, { ...found.node.attrs, [attr]: updated }), expected);
      }
      const offset = markerOffset(core);
      const at = start + index + offset;
      const updated = hiddenTypstSeparator
        ? splice(value, offset, offset, "Zq")
        : value.replace(core, () => splice(core, offset, offset, "Zq"));
      if (definition) {
        const updatedDoc = docFor(updated, f.format);
        if (updatedDoc.childCount !== 1 || !footnoteDefinition(updatedDoc.firstChild) || serialize(updatedDoc.toJSON(), f.format) !== updated) fail("wrong-source", "the edited footnote definition is not a complete source definition");
        return edit(ctx, (tr) => tr.replaceWith(found.pos, found.pos + found.node.nodeSize, updatedDoc.firstChild), splice(f.source, at, at, "Zq"));
      }
      const updatedAttrs = found.node.type.name === "quarto_cell"
        ? parseQuartoCell(updated, { cellIndex: found.node.attrs.cellIndex, startLine: found.node.attrs.startLine })?.attrs
        : found.node.type.name === "literal"
          ? { ...found.node.attrs, raw: updated, value: /^\[\^([^\]\r\n]+)\]$/.exec(updated)?.[1] }
        : { ...found.node.attrs, [attr]: updated };
      if (!updatedAttrs || found.node.type.name === "literal" && !updatedAttrs.value) fail("wrong-source", "the edited object source is not complete");
      edit(ctx, (tr) => tr.setNodeMarkup(found.pos, undefined, updatedAttrs), splice(f.source, at, at, "Zq"));
    });
  }
  return checks;
}

function runCheck(fixture, check) {
  try {
    check.run(context(fixture));
    return { ok: true, reason: null, message: "" };
  } catch (err) {
    if (err instanceof Failure) return { ok: false, reason: err.reason, message: err.message };
    return { ok: false, reason: "threw", message: `${err.name}: ${err.message}` };
  }
}

export function runFixtures(fixtures) {
  return fixtures.flatMap((f) =>
    checksFor(f).map((check) => ({ id: f.id, format: f.format, kind: check.kind, name: check.name, ...runCheck(f, check) })),
  );
}

export function reportMarkdown(results) {
  const tally = new Map();
  for (const r of results) {
    const key = `${r.format} ${r.kind}`;
    const row = tally.get(key) ?? { format: r.format, kind: r.kind, passed: 0, failed: 0 };
    row[r.ok ? "passed" : "failed"] += 1;
    tally.set(key, row);
  }
  const rows = [...tally.values()].sort(
    (a, b) => FORMATS.indexOf(a.format) - FORMATS.indexOf(b.format) || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind),
  );
  const ids = [...new Set(results.map((r) => r.id))];
  const clean = ids.filter((id) => results.every((r) => r.id !== id || r.ok));
  const reasons = new Map();
  for (const r of results.filter((r) => !r.ok)) reasons.set(r.reason, [...(reasons.get(r.reason) ?? []), r.name]);

  const lines = ["# Edit fixture results", "", "## Checks by format", "", "| Format | Check | Passed | Failed |", "| --- | --- | ---: | ---: |"];
  for (const row of rows) lines.push(`| ${row.format} | ${row.kind} | ${row.passed} | ${row.failed} |`);
  lines.push("", "## Constructs with every check passing", "", ...(clean.length ? clean.map((id) => `- ${id}`) : ["None."]));
  lines.push("", "## Failures by reason", "");
  if (!reasons.size) lines.push("None.");
  for (const reason of [...reasons.keys()].sort()) lines.push(`### ${reason}`, "", ...reasons.get(reason).map((name) => `- \`${name}\``), "");
  return `${lines.join("\n")}\n`;
}
