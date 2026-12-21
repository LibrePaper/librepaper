import DOMPurify from "dompurify";
import { htmlElements } from "./html-elements.js";
import { quartoResultsDocument } from "../engines/quarto.js";

const ANCHOR = "data-lp-q2-result";
const INLINE_TAGS = ["span", "code", "strong", "em", "b", "i", "s", "sub", "sup", "br", "img"];
const BLOCK_TAGS = ["div", "p", "pre", "hr", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "ul", "ol", "li", "figure", "figcaption", ...INLINE_TAGS];
const IMAGE_DATA = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

function savedFragment(html, inline) {
  const fragment = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: BLOCK_TAGS,
    ALLOWED_ATTR: ["colspan", "rowspan", "alt", "src"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: IMAGE_DATA,
    RETURN_DOM_FRAGMENT: true,
  });
  if (inline && [...fragment.querySelectorAll("*")].some(node => !INLINE_TAGS.includes(node.localName))) return null;
  for (const image of fragment.querySelectorAll("img")) {
    if (!IMAGE_DATA.test(image.getAttribute("src") ?? "")) image.remove();
  }
  return fragment;
}

function byLocation(entries, main, inline = false) {
  return new Map(entries.map(entry => [locationKey(entry.path ?? main, entry.line, inline ? entry.column : 0), entry]));
}

function locationKey(file, line, column = 0) {
  return JSON.stringify([file, line, column]);
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) if (text[index] === "\n") starts.push(index + 1);
  return starts;
}

function makeOutput(doc, { inline, entry, fragment }, strings) {
  const node = doc.createElement(inline ? "span" : "div");
  node.className = inline ? "lp-inline-output" : "lp-cell-output";
  if (entry.stale) {
    node.classList.add("lp-cell-output-stale");
    const badge = doc.createElement(inline ? "span" : "div");
    badge.className = "lp-stale-badge";
    badge.textContent = strings.output_stale;
    node.append(badge);
  }
  node.append(fragment);
  return node;
}

const encoder = new TextEncoder();
const bytes = value => encoder.encode(value).length;

// Apply UTF-16 edits while recording the changed intervals in UTF-8 bytes.
function applyPatches(input, patches) {
  let cursor = 0;
  let offset = 0;
  let delta = 0;
  const chunks = [];
  const ranges = [];
  for (const { from, to, replacement } of patches.sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < cursor || to < from || to > input.length) return null;
    const unchanged = input.slice(cursor, from);
    const start = offset + bytes(unchanged);
    const end = start + bytes(input.slice(from, to));
    const outputStart = start + delta;
    const outputEnd = outputStart + bytes(replacement);
    delta = outputEnd - end;
    ranges.push({ start, end, outputStart, outputEnd, delta });
    chunks.push(unchanged, replacement);
    cursor = to;
    offset = end;
  }
  chunks.push(input.slice(cursor));
  return { text: chunks.join(""), ranges };
}

function rangeDelta(ranges, start, end, reverse = false) {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const patch = ranges[mid];
    if ((reverse ? patch.outputEnd : patch.end) <= start) low = mid + 1;
    else high = mid;
  }
  const next = ranges[low];
  if (next && (reverse ? next.outputStart : next.start) < end) return null;
  const delta = ranges[low - 1]?.delta ?? 0;
  return reverse ? -delta : delta;
}

function rebase(rendered, html, htmlRanges, sourceRanges) {
  if (typeof rendered === "string") return html;
  const { records, paths } = rendered;
  const files = paths.map(path => sourceRanges.get(path) ?? []);
  const rebased = new Uint32Array(records.length);
  let length = 0;
  for (let i = 0; i + 4 < records.length; i += 5) {
    const htmlStart = records[i], htmlEnd = records[i + 1], file = records[i + 2];
    const sourceStart = records[i + 3], sourceEnd = records[i + 4];
    if (htmlStart >= htmlEnd || sourceStart >= sourceEnd || !files[file]) continue;
    const htmlDelta = rangeDelta(htmlRanges, htmlStart, htmlEnd);
    const sourceDelta = rangeDelta(files[file], sourceStart, sourceEnd, true);
    if (htmlDelta == null || sourceDelta == null) continue;
    rebased[length++] = htmlStart + htmlDelta;
    rebased[length++] = htmlEnd + htmlDelta;
    rebased[length++] = file;
    rebased[length++] = sourceStart + sourceDelta;
    rebased[length++] = sourceEnd + sourceDelta;
  }
  return { ...rendered, html, records: rebased.subarray(0, length) };
}

/** Render a disposable Quarto preview and place saved results at verified anchors. */
export async function q2ResultsDraft(tree, render) {
  try {
    const { main, texts, assets, quartoResults: results } = tree;
    const source = texts?.[main];
    if (!results || !main.endsWith(".qmd") || typeof source !== "string") return null;
    const { sidecar, parsedCells, inlines: inlineRecords, defaults } = await quartoResultsDocument(source, { path: main, files: texts, results });
    const outputs = byLocation(sidecar.outputs, main);
    const inlines = byLocation(sidecar.inlines ?? [], main, true);
    if (outputs.size !== sidecar.outputs.length || inlines.size !== (sidecar.inlines?.length ?? 0)) return null;

    const starts = new Map();
    const edits = new Map();
    const placements = new Map();
    const nonce = globalThis.crypto.randomUUID();
    const add = (file, from, to, inline, entry, cell = null) => {
      const key = `${nonce}-${placements.size}`;
      const tag = inline ? "span" : "div";
      const fragment = entry ? savedFragment(entry.html, inline) : null;
      if (entry && !fragment) return false;
      placements.set(key, { tag, inline, entry, fragment, cell });
      const marker = `<${tag} ${ANCHOR}="${key}">${key}</${tag}>`;
      if (!edits.has(file)) edits.set(file, []);
      edits.get(file).push({ from, to, replacement: inline ? marker : `\n\n${marker}\n\n` });
      return true;
    };

    for (const [file, cells] of parsedCells) {
      for (const cell of cells) {
        const cellOptions = { ...defaults, ...cell.options };
        const key = locationKey(file, cell.startLine + 1);
        const hide = cellOptions.include === false || cellOptions.echo === false;
        const entry = outputs.get(key);
        outputs.delete(key);
        if (hide && entry && /^(?:fig|tbl|lst)-/.test(cell.label)) return null;
        if (!hide && !entry) continue;
        const from = hide ? cell.sourceStart : cell.sourceEnd;
        const sourceTo = cell.sourceStart + cell.source.replace(/\r?\n$/, "").length;
        if (!add(file, from, cell.sourceEnd, false, entry, { file, from: cell.sourceStart, to: sourceTo, hidden: hide })) return null;
      }
    }

    for (const record of inlineRecords) {
      const key = locationKey(record.file, record.line, record.column);
      const entry = inlines.get(key);
      if (!entry) continue;
      inlines.delete(key);
      if (!starts.has(record.file)) starts.set(record.file, lineStarts(texts[record.file]));
      const start = starts.get(record.file)[record.line - 1];
      if (!add(record.file, start + record.start, start + record.end, true, entry)) return null;
    }
    if (outputs.size || inlines.size) return null;

    const draft = { ...texts };
    const sourceRanges = new Map();
    for (const [file, patches] of edits) {
      const patched = applyPatches(texts[file], patches);
      if (!patched) return null;
      draft[file] = patched.text;
      sourceRanges.set(`/${file}`, patched.ranges);
    }

    const rendered = await render({ main, texts: draft, assets });
    const html = typeof rendered === "string" ? rendered : rendered?.html;
    if (typeof html !== "string" || !html) return null;
    if (!placements.size && !sidecar.note) return rendered;

    const doc = new DOMParser().parseFromString(html, "text/html");
    const content = doc.querySelector("#quarto-document-content") ?? doc.body;
    if (doc.querySelector(".cell-output, .lp-cell-output, .lp-inline-output")) return null;
    const anchors = [...doc.querySelectorAll(`[${ANCHOR}]`)];
    if (anchors.length !== placements.size) return null;
    const authored = htmlElements(html);
    const patches = [];
    const cells = [];
    for (const anchor of anchors) {
      const key = anchor.getAttribute(ANCHOR);
      const placement = placements.get(key);
      if (!placement || !content.contains(anchor) || anchor.localName !== placement.tag ||
          anchor.attributes.length !== 1 || anchor.childNodes.length !== 1 ||
          anchor.firstChild?.nodeType !== Node.TEXT_NODE || anchor.textContent.trim() !== key ||
          anchor.closest("pre, code, script, style, textarea, template")) return null;
      const loc = authored(anchor)?.sourceCodeLocation;
      if (!loc?.startTag || !loc.endTag || !html.slice(loc.startTag.startOffset, loc.startTag.endOffset).includes(key)) return null;
      placements.delete(key);
      const replacement = placement.entry ? makeOutput(doc, placement, sidecar.strings).outerHTML : "";
      if (!placement.inline && placement.entry) cells.push(placement.cell);
      patches.push({ from: loc.startTag.startOffset, to: loc.endTag.endOffset, replacement });
    }

    if (sidecar.note) {
      const loc = authored(content)?.sourceCodeLocation;
      if (!loc?.startTag) return null;
      const note = doc.createElement("p");
      note.className = "lp-results-note";
      note.textContent = sidecar.note;
      const at = loc.startTag.endOffset;
      patches.push({ from: at, to: at, replacement: note.outerHTML });
    }
    const patched = applyPatches(html, patches);
    // A token surviving elsewhere means the renderer copied or moved an anchor.
    if (!patched || patched.text.includes(nonce)) return null;
    const result = rebase(rendered, patched.text, patched.ranges, sourceRanges);
    return typeof result === "string" ? result : { ...result, cells };
  } catch { return null; }
}
