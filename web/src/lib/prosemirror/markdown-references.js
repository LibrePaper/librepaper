import { normalizeReferenceLabel, parseReferenceDefinition } from "./links.js";
import { decodeMarkdownInline } from "../prosemirror-shared/native.js";
// `[Results]` links to the heading `# Results` (Pandoc's implicit_header_references), and `![Alt][fig]` shows the image
// that `[fig]:` defines. Both are source atoms. Whether they parse as one depends on blocks elsewhere in the document.

const PLACE = "\uE011";

/**
 * The end of the image or heading reference at `start`, whose first label closes at `labelEnd`, or -1. A block parsed
 * alone has no headings or definitions. `kept` then holds the source of the references known to be in it.
 */
function referenceEnd(source, start, labelEnd, { referenceDefinitions, named, headingLabels, kept }) {
  const image = source[start] === "!", open = image ? start + 1 : start;
  if (source[open] !== "[" || labelEnd <= open) return -1;
  const second = /^\[([^\[\]]*)\]/.exec(source.slice(labelEnd + 1));
  const end = labelEnd + 1 + (second?.[0].length ?? 0);
  const label = normalizeReferenceLabel(second?.[1] || source.slice(open + 1, labelEnd));
  if (!label || ["(", "["].includes(source[end])) return -1;
  const defined = Boolean(referenceDefinitions?.has(label));
  if (image) {
    const to = end + (/^\{[^{}]*\}/.exec(source.slice(end))?.[0].length ?? 0);
    return defined || kept?.includes(source.slice(start, to)) ? to : -1;
  }
  // An explicit definition wins over a heading, and `[x]` is the box of a task.
  if (defined || /^\[x\]$/i.test(source.slice(start, end)) || source[end] === "{" || ["!", "]"].includes(source[start - 1])) return -1;
  named?.add(label);
  return headingLabels?.has(label) || kept?.includes(source.slice(start, end)) ? end : -1;
}

/**
 * The end of the reference that is an atom at `start`, or -1. Only plain prose holds one: inside a style, span or link
 * label it stays text, so that the wrapper stays editable. `parseInline` tells where a stand-in for it ends up.
 */
export function referenceAtomEnd(source, start, labelEnd, context, parseInline) {
  const end = referenceEnd(source, start, labelEnd, context);
  if (end < 0) return -1;
  return parseInline(source.slice(0, start) + PLACE + source.slice(end)).some(item =>
    item.type === "text" && !item.marks?.length && item.text.includes(PLACE)) ? end : -1;
}

/** Pandoc compares the source of the title, markup included, without its attributes. */
function headingLabel({ raw, command, optional }) {
  const body = raw.trim();
  return normalizeReferenceLabel(command === "setext" ? body.split(/\r?\n/, 1)[0].replace(/[ \t]+\{[^{}]*\}$/, "")
    : body.slice(0, body.length - (optional || "").length).replace(/^#+[ \t]*/, ""));
}

/** Parse the blocks, then again only those that name a heading, which may be nested or further down. */
export function parseWithHeadings(rawBlocks, context, parse) {
  const passes = rawBlocks.map((raw, index) => {
    const { cellIndex } = context, named = context.named = new Set();
    return { cellIndex, named, block: parse(raw, index) };
  });
  if (!passes.some(({ named }) => named.size)) return passes.map(({ block }) => block);
  const labels = context.headingLabels = new Set();
  const collect = node => {
    if (node?.type === "heading" && typeof node.attrs?.raw === "string") labels.add(headingLabel(node.attrs));
    node?.content?.forEach(collect);
  };
  passes.forEach(({ block }) => collect(block));
  return passes.map(({ cellIndex, named, block }, index) => {
    if (![...named].some(label => labels.has(label))) return block;
    context.cellIndex = cellIndex;
    return parse(rawBlocks[index], index);
  });
}

/** The source of a reference atom, or null for any other node. A citation is not one. */
export const referenceSource = node => node?.type.name === "raw_inline" && ["markdown", "quarto"].includes(node.attrs.format) &&
  /^(?:\[[^@]*\]|!\[[^@]*\](?:\{[^{}]*\})?)$/.test(node.attrs.value) ? node.attrs.value : null;

const textOf = (block, atom) => block.content.content.map(node => node.isText ? node.text : atom(node)).join("");
const placeOf = node => referenceSource(node) != null ? "\ufffc" : "\ufffd";
const holds = text => /[\[\ufffc]/.test(text);
// Live text has no markup, so titles and references are compared without it.
const spelled = block => normalizeReferenceLabel(textOf(block, node => decodeMarkdownInline(node.attrs.raw ?? node.attrs.value ?? "")));
const bare = text => text.replace(/[\\*_~^`$]/g, "").replaceAll("[ ", "[").replaceAll(" ]", "]");
// Bracketed text with the characters that matter beside it, and a reference beside a character that changes its meaning.
const unsettled = text => String(text.match(/[!\]]?(?:\[(?:[^\[\]]|\[[^\[\]]*\])*\]){1,2}(?![(\[])\{?|[!\]^]\ufffc|\ufffc[(\[{]/g));

// The view shows an escaped bracket as a bare one, so an edit between brackets that do not pair up may be inside a label
// when a title has a bracket too.
const unpaired = ({ text, between }) => between && /[\[\]]/.test(text.replace(/\[(?:[^\[\]]|\[[^\[\]]*\])*\]/g, ""));

/** Whether blocks differ only in which references are atoms. An edit that does this is followed by a refresh. */
export function sameButReferences(live, parsed) {
  const read = root => {
    const atoms = [], blocks = [];
    const visit = node => {
      if (referenceSource(node) != null) atoms.push(node.attrs.value);
      if (!node.isInline) blocks.push(`${node.type.name} ${node.isTextblock ? bare(spelled(node)) : node.childCount}`);
      node.forEach(visit);
    };
    visit(root);
    return { atoms: atoms.join("\n"), blocks: blocks.join("\n") };
  };
  const a = read(live), b = read(parsed);
  return a.atoms !== b.atoms && a.blocks === b.blocks;
}

// A key looks at no more text than this on each side of the edit. An edit that completes or breaks a label whose
// bracket is further away is missed: the view then shows the old reading until it is refreshed.
const NEAR = 300;

/** Up to `limit` characters on one side of a position in its textblock, read from the nodes beside it outwards. */
function textBeside($pos, side, limit = NEAR) {
  const { parent, textOffset } = $pos;
  if (!parent.isTextblock) return "";
  let text = "";
  for (let index = $pos.index() - (side < 0 && !textOffset ? 1 : 0), cut = textOffset; text.length < limit && index >= 0 && index < parent.childCount; index += side, cut = 0) {
    const node = parent.child(index), part = node.isText ? node.text : placeOf(node);
    text = side < 0 ? part.slice(0, cut || part.length).slice(-limit) + text : text + part.slice(cut, cut + limit);
  }
  return side < 0 ? text.slice(-limit) : text.slice(0, limit);
}

/** What an edited range holds: its text, also with some around it, the titles of its headings, and whether a definition is in it. */
function touched(doc, from, to) {
  const $from = doc.resolve(from), $to = doc.resolve(to), { parent } = $from, single = parent.isTextblock && $from.sameParent($to);
  const inside = single ? textBeside($from, 1, to - from) : doc.textBetween(from, to, "\n", placeOf);
  const left = textBeside($from, -1), right = textBeside($to, 1);
  const found = { inside, text: left + inside + right, between: left.includes("[") && right.includes("]"), titles: [], defines: false };
  if (single && parent.type.name === "heading") found.titles.push(spelled(parent));
  if (!single) doc.nodesBetween(from, to, node => {
    if (node.type.name === "heading") found.titles.push(spelled(node));
    if (node.type.name === "raw_block" && parseReferenceDefinition(String(node.attrs.value).trim())) found.defines = true;
  });
  return found;
}

const bracketed = new WeakMap();
/** The text of a block that holds brackets or references, or "". Nodes never change, so each is read once. */
function bracketText(block) {
  let text = bracketed.get(block);
  if (text != null) return text;
  text = "";
  const visit = node => {
    if (!node.isTextblock) node.forEach(visit);
    else if (holds(textOf(node, placeOf))) text += `${bare(spelled(node))}\n`;
  };
  visit(block);
  bracketed.set(block, text);
  return text;
}

/**
 * Whether a step can make a fresh parse read a reference differently from the live document. A key in a paragraph
 * reads only the text near it. A key in a title also asks each top-level block whether it names the old or new title,
 * and reads again only the block that changed.
 */
export function changesMarkdownReferences(step, before, after) {
  if (!Number.isInteger(step.from)) return false;
  const map = step.getMap(), restyles = !step.slice;
  const [old, now] = [[before, step.from, step.to], [after, map.map(step.from, -1), map.map(step.to, 1)]].map(side => touched(...side));
  // An atom that goes can leave spaces that the parser hides, and the new source of one may be no reference.
  if (old.defines || now.defines || /\ufffc/.test(old.inside + now.inside) || restyles && holds(now.text) ||
      (holds(old.text) || holds(now.text)) && ((unpaired(old) || unpaired(now)) && after.content.content.some(block => block.type.name !== "paragraph" && bracketText(block)) ||
        unsettled(old.text) !== unsettled(now.text))) return true;
  if (!restyles && String(old.titles) === String(now.titles)) return false;
  const titles = [...old.titles, ...now.titles].filter(Boolean).map(title => `[${bare(title)}]`);
  return titles.length > 0 && after.content.content.some(block => {
    const text = bracketText(block);
    return text && titles.some(title => text.includes(title));
  });
}
