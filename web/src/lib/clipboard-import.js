import { defaultTreeAdapter, parseFragment } from 'parse5';
import { rtfBlocks } from './clipboard-rtf.js';

/** @typedef {import('parse5').DefaultTreeAdapterTypes.ChildNode} ChildNode */
/** @typedef {import('parse5').DefaultTreeAdapterTypes.Element} Element */
/** @typedef {'strong' | 'em' | 'subscript' | 'superscript'} Mark */
/** @typedef {{marks: Mark[], href?: string}} Formatting */
/** @typedef {Formatting & {text: string}} Run */
/** @typedef {{kind: 'p' | 'heading' | 'bullet' | 'ordered' | 'quote' | 'code' | 'row', level?: number, table?: number, runs: Run[], cells?: Run[][]}} Block */
/** @typedef {{kind?: Block['kind'], level?: number, list?: 'bullet' | 'ordered', depth?: number, table?: number}} Context */

const excluded = new Set([
  'script', 'style', 'link', 'meta', 'title', 'template', 'noscript', 'iframe',
  'object', 'embed', 'input', 'button', 'textarea', 'select', 'audio', 'video',
]);
const containers = new Set([
  'address', 'article', 'aside', 'div', 'dl', 'dt', 'dd', 'figure', 'figcaption',
  'footer', 'header', 'main', 'nav', 'section', 'table', 'thead', 'tbody', 'tfoot',
]);
/** @type {Mark[]} */
const marks = ['strong', 'em', 'subscript', 'superscript'];
const blockTags = new Set([
  ...containers, 'p', 'ul', 'ol', 'li', 'tr', 'pre', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
]);

/** @param {Element} node */
function wrapsBlocks(node) {
  return node.childNodes.some((child) =>
    defaultTreeAdapter.isElementNode(child) && (blockTags.has(child.tagName) || wrapsBlocks(child)),
  );
}

/** @param {string | undefined} value */
function styleProperties(value) {
  /** @type {Map<string, string>} */
  const styles = new Map();
  for (const declaration of (value || '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    styles.set(
      declaration.slice(0, colon).trim().toLowerCase(),
      declaration.slice(colon + 1).replace(/\s*!important\s*$/i, '').trim().toLowerCase(),
    );
  }
  return styles;
}

/** @param {string | undefined} value */
function safeHref(value) {
  const href = value?.trim();
  if (!href || /[\u0000-\u0020\u007f]/u.test(href)) return undefined;
  const scheme = /^[a-z][a-z\d+.-]*:/i.exec(href)?.[0].toLowerCase();
  return !scheme || ['https:', 'http:', 'mailto:'].includes(scheme) ? href : undefined;
}

/** @param {Element} node @param {Formatting} parent @returns {Formatting | null} */
function format(node, parent) {
  const attrs = new Map(node.attrs?.map(({ name, value }) => [name, value]));
  const styles = styleProperties(attrs.get('style'));
  if (excluded.has(node.tagName) || attrs.has('hidden') ||
      styles.get('display') === 'none' || ['hidden', 'collapse'].includes(styles.get('visibility') || '') ||
      (node.namespaceURI && node.namespaceURI !== 'http://www.w3.org/1999/xhtml')) return null;

  const activeMarks = new Set(parent.marks);
  const weight = styles.get('font-weight');
  if (['b', 'strong'].includes(node.tagName) || weight === 'bold' || Number(weight) >= 600) {
    activeMarks.add('strong');
  }
  if (weight === 'normal' || (weight && Number(weight) < 600)) activeMarks.delete('strong');
  const slant = styles.get('font-style');
  if (['i', 'em'].includes(node.tagName) || /^(italic|oblique)\b/.test(slant || '')) {
    activeMarks.add('em');
  }
  if (slant === 'normal') activeMarks.delete('em');
  const alignment = styles.get('vertical-align');
  if (node.tagName === 'sub' || alignment === 'sub') {
    activeMarks.delete('superscript');
    activeMarks.add('subscript');
  }
  if (node.tagName === 'sup' || alignment === 'super') {
    activeMarks.delete('subscript');
    activeMarks.add('superscript');
  }
  return {
    marks: marks.filter((mark) => activeMarks.has(mark)),
    href: node.tagName === 'a' ? safeHref(attrs.get('href')) : parent.href,
  };
}

/** @param {Run[]} runs @param {string} text @param {Formatting} formatting */
function append(runs, text, formatting) {
  if (!text) return;
  const last = runs.at(-1);
  if (last && last.href === formatting.href && last.marks.join() === formatting.marks.join()) {
    last.text += text;
  } else {
    runs.push(formatting.href ? { text, ...formatting } : { text, marks: formatting.marks });
  }
}

/** @type {Formatting} */
const unformatted = { marks: [] };

/** @param {Run[]} runs */
function newLine(runs) {
  if (runs.length && !runs.at(-1)?.text.endsWith('\n')) append(runs, '\n', unformatted);
}

/** @param {ChildNode} node @param {Run[]} runs @param {Formatting} parent */
function inlineText(node, runs, parent, pre = false) {
  if (defaultTreeAdapter.isTextNode(node)) {
    let value = node.value;
    if (!pre) {
      value = value.replace(/[\t\n\r\f ]+/g, ' ');
      if (!runs.length || /[ \n]$/.test(runs.at(-1)?.text || '')) value = value.replace(/^ /, '');
    }
    append(runs, value, parent);
    return;
  }
  if (!defaultTreeAdapter.isElementNode(node)) return;
  const formatting = format(node, parent);
  if (!formatting) return;
  if (node.tagName === 'br') {
    append(runs, '\n', unformatted);
    return;
  }
  const separator = containers.has(node.tagName) || node.tagName === 'p' || node.tagName === 'li';
  if (separator && !pre) newLine(runs);
  for (const child of node.childNodes || []) inlineText(child, runs, formatting, pre);
  if (separator && !pre) newLine(runs);
}

/** @param {Run[]} runs */
function trimRuns(runs) {
  while (runs.length) {
    const last = runs.at(-1);
    if (!last) break;
    last.text = last.text.replace(/[ \n]+$/, '');
    if (last.text) return runs;
    runs.pop();
  }
  return runs;
}

/** @param {string} html @returns {Block[]} */
function htmlBlocks(html) {
  /** @type {Block[]} */
  const blocks = [];
  let tableId = 0;
  /** @param {ChildNode[]} nodes @param {Formatting} parent @param {Context} context */
  function visit(nodes, parent, context = {}) {
    /** @type {Run[]} */
    let pending = [];
    function flush() {
      if (trimRuns(pending).length) {
        blocks.push({
          kind: context.kind || 'p',
          ...(context.level ? { level: context.level } : {}),
          runs: pending,
        });
      }
      pending = [];
    }
    for (const node of nodes) {
      if (!defaultTreeAdapter.isElementNode(node)) {
        inlineText(node, pending, parent);
        continue;
      }
      const formatting = format(node, parent);
      if (!formatting) continue;
      const tag = node.tagName;
      const children = node.childNodes;
      if (tag === 'ul' || tag === 'ol') {
        flush();
        visit(children, formatting, {
          list: tag === 'ul' ? 'bullet' : 'ordered',
          depth: (context.depth || 0) + 1,
        });
      } else if (tag === 'li') {
        flush();
        visit(children, formatting, {
          kind: context.list || 'bullet',
          level: context.depth || 1,
          depth: context.depth || 1,
        });
      } else if (tag === 'table') {
        flush();
        visit(children, formatting, { table: ++tableId });
      } else if (tag === 'tr') {
        flush();
        const cells = [];
        for (const cell of children || []) {
          if (!defaultTreeAdapter.isElementNode(cell)) continue;
          if (cell.tagName !== 'td' && cell.tagName !== 'th') continue;
          const cellFormatting = format(cell, formatting);
          if (!cellFormatting) continue;
          /** @type {Run[]} */
          const runs = [];
          for (const child of cell.childNodes || []) inlineText(child, runs, cellFormatting);
          cells.push(trimRuns(runs));
        }
        if (cells.length) {
          blocks.push({ kind: 'row', runs: [], cells, table: context.table });
        }
      } else if (tag === 'pre') {
        flush();
        /** @type {Run[]} */
        const runs = [];
        for (const child of children || []) inlineText(child, runs, unformatted, true);
        blocks.push({ kind: 'code', runs: [{ text: textOfRuns(runs), marks: [] }] });
      } else if (/^h[1-6]$/.test(tag || '')) {
        flush();
        visit(children, formatting, { kind: 'heading', level: Number(tag[1]) });
      } else if (tag === 'blockquote') {
        flush();
        visit(children, formatting, { kind: 'quote', depth: context.depth });
      } else if (tag === 'p' || containers.has(tag) || wrapsBlocks(node)) {
        flush();
        visit(children, formatting, context);
      } else {
        inlineText(node, pending, parent);
      }
    }
    flush();
  }

  visit(parseFragment(html).childNodes, unformatted);
  if (new Set(blocks.map((block) => block.table).filter(Boolean)).size <= 1) {
    for (const block of blocks) delete block.table;
  }
  return blocks;
}

/** @param {Run[]} runs */
function textOfRuns(runs) {
  return runs.map((run) => run.text).join('');
}

/** @param {Block[]} blocks */
function plainOfBlocks(blocks) {
  return blocks.map((block) =>
    block.cells ? block.cells.map(textOfRuns).join('\t') : textOfRuns(block.runs),
  ).join('\n');
}

/** @param {string} value */
function normalizedText(value) {
  return value.replace(/\r\n?/g, '\n').replaceAll('\u00a0', ' ');
}

/** @param {Block[]} blocks @param {string} plain */
function matchesPlain(blocks, plain) {
  const lines = normalizedText(plain).split('\n');
  let index = 0;

  /** @param {string} expected */
  function matchLines(expected) {
    const parts = normalizedText(expected).split('\n');
    if (!parts.every((part, offset) => lines[index + offset] === part)) return false;
    index += parts.length;
    return true;
  }

  for (const block of blocks) {
    while (index < lines.length && !lines[index].trim()) index++;
    if (block.cells) {
      const cells = block.cells.map(textOfRuns);
      if (matchLines(cells.join('\t')) || matchLines(cells.join('\n'))) continue;
      // Firefox pads tab-separated cells with a space before each delimiter.
      if (matchLines(cells.join(' \t'))) continue;
      return false;
    }

    const text = textOfRuns(block.runs);
    if (matchLines(text)) continue;
    if (index === lines.length) return false;
    // Writer prefixes list items with their markers. Firefox indents lists
    // and quotes. Remove those prefixes only at a corresponding HTML block.
    const marker = block.kind === 'bullet' ? /^ *[•◦▪*–-] +/ :
      block.kind === 'ordered' ? /^ *\d+[.)] +/ : null;
    if (marker) {
      const unmarked = lines[index].replace(marker, '');
      const indent = ' '.repeat(4 * (block.level || 1));
      lines[index] = unmarked === lines[index] && unmarked.startsWith(indent) ?
        unmarked.slice(indent.length) : unmarked;
    } else if (block.kind === 'quote' && lines[index].startsWith('    ')) {
      lines[index] = lines[index].slice(4);
    }
    if (!matchLines(text)) return false;
  }
  return lines.slice(index).every((line) => !line.trim());
}

/** @param {string} plain @returns {Block[] | null} */
function tsvBlocks(plain) {
  const rows = plain.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  if (rows.length < 2) return null;
  const matrix = rows.map((row) => row.split('\t'));
  const columns = matrix[0].length;
  if (columns < 2 || matrix.some((row) => row.length !== columns)) return null;
  return matrix.map((row) => ({
    kind: 'row',
    runs: [],
    cells: row.map((text) => text ? [{ text, marks: [] }] : []),
  }));
}

/**
 * Read rich clipboard data as text and formatting. If the two clipboard
 * representations disagree, preserve the supplied plain text.
 * @param {Pick<DataTransfer, 'getData'> | null | undefined} data
 */
export function importClipboard(data) {
  if (!data) return null;
  const html = data.getData('text/html');
  const rtf = data.getData('text/rtf') || data.getData('application/rtf');
  const plain = data.getData('text/plain');
  if (!html && !rtf) {
    const blocks = tsvBlocks(plain);
    return blocks ? { blocks, plain } : null;
  }
  /** @type {Array<[string, (text: string) => Block[] | null]>} */
  const sources = [[html, htmlBlocks], [rtf, (text) => /** @type {Block[] | null} */ (rtfBlocks(text))]];
  for (const [payload, parse] of sources) {
    if (!payload) continue;
    try {
      const blocks = parse(payload);
      if (!blocks?.length) continue;
      if (!plain || matchesPlain(blocks, plain)) {
        return { blocks, plain: plain || plainOfBlocks(blocks) };
      }
    } catch {
      // Try the next representation when parsing fails.
    }
  }
  return plain ? { blocks: null, plain } : null;
}
