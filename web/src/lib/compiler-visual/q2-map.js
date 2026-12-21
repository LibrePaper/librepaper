import { decodeHTML } from "entities/decode";
import { mapPage } from "./paths.js";
import { q2Title } from "./q2-title.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const stride = 5;

function slice(bytes, start, end) {
  if (start >= end || end > bytes.length ||
      (bytes[start] & 0xc0) === 0x80 || (bytes[end] & 0xc0) === 0x80) return null;
  return decoder.decode(bytes.subarray(start, end));
}

function horizontalSpace(bytes, from, to) {
  for (let i = from; i < to; i++) if (bytes[i] !== 0x20) return false;
  return true;
}

// Q2 commonly emits a long run of ordinary prose as one record per text
// token. Verify direct plain bytes without allocating a string. Deliberately
// reject CR, entities, markup and non-ASCII text: those retain the
// conservative UTF-8/HTML path below, including its boundary validation.
function samePlainBytes(left, from, to, right, start, end) {
  if (from < 0 || start < 0 || from >= to || start >= end ||
      to > left.length || end > right.length || to - from !== end - start) return false;
  for (let i = 0; i < to - from; i++) {
    const a = left[from + i], b = right[start + i];
    if (a !== b || a > 0x7f || a === 0x0d ||
        a === 0x26 || a === 0x3c || a === 0x3e) return false;
  }
  return true;
}

function verifiedCells(cells, texts) {
  if (!Array.isArray(cells)) return [];
  return cells.every(cell => cell && typeof cell.file === "string" &&
    Object.hasOwn(texts, cell.file) && typeof texts[cell.file] === "string" &&
    Number.isInteger(cell.from) && Number.isInteger(cell.to) &&
    cell.from >= 0 && cell.from < cell.to && cell.to <= texts[cell.file].length &&
    typeof cell.hidden === "boolean" && !/[\r\n]$/.test(texts[cell.file].slice(cell.from, cell.to)))
    ? cells.map(({ file, from, to, hidden }) => ({ file, from, to, hidden })) : [];
}

const markGaps = new Map([
  [" <em>", [" *", " _"]],
  [" <strong>", [" **", " __"]],
  ["</em> ", ["* ", "_ "]],
  ["</strong> ", ["** ", "__ "]],
]);

// The patched writer supplies byte offsets into its final HTML and the
// original virtual files. mapPage binds those intervals to inert parse5 text
// nodes. The shared validator checks them again against the displayed DOM.
export function q2Map({ html, records, paths, cells: pageCells }, { main, texts }) {
  const files = Object.keys(texts);
  const cells = verifiedCells(pageCells, texts);
  const cellSidecar = cells.length ? { cells } : {};
  const inputs = new Map();
  const pathsToFiles = Array.isArray(paths) ? paths.map(path => {
    if (typeof path !== "string" || !path.startsWith("/")) return null;
    const file = path.slice(1);
    return Object.hasOwn(texts, file) && typeof texts[file] === "string" ? file : null;
  }) : [];
  const emissions = [];
  if (typeof html !== "string" || !(records instanceof Uint32Array) ||
      records.length % stride !== 0) return { version: 1, files, nodes: [], ...cellSidecar };
  const output = encoder.encode(html);
  let previous;
  for (let i = 0; i < records.length;) {
    const from = records[i];
    let to = records[i + 1];
    const file = pathsToFiles[records[i + 2]];
    const start = records[i + 3];
    let end = records[i + 4];
    if (file == null) {
      previous = undefined;
      i += stride;
      continue;
    }
    if (!inputs.has(file)) inputs.set(file, encoder.encode(texts[file]));
    const input = inputs.get(file);
    // Coalesce adjacent plain-text records while they are still byte ranges.
    // The first token and every newly added token are checked once. Equal
    // length spaces keep output/source offsets aligned; the final combined
    // range is decoded by the original path below exactly once.
    const plain = samePlainBytes(output, from, to, input, start, end);
    while (plain && i + stride < records.length) {
      const nextFile = pathsToFiles[records[i + stride + 2]];
      const nextFrom = records[i + stride], nextTo = records[i + stride + 1];
      const nextStart = records[i + stride + 3], nextEnd = records[i + stride + 4];
      if (nextFile !== file || nextFrom < to || nextStart < end ||
          nextFrom - to !== nextStart - end ||
          !horizontalSpace(output, to, nextFrom) || !horizontalSpace(input, end, nextStart) ||
          !samePlainBytes(output, nextFrom, nextTo, input, nextStart, nextEnd)) break;
      to = nextTo;
      end = nextEnd;
      i += stride;
    }
    i += stride;
    const raw = slice(output, from, to);
    const literal = slice(input, start, end);
    const text = raw == null ? "" : decodeHTML(raw).replace(/\r\n?/g, "\n");
    const origin = text && literal === text ? "literal" : "unknown";
    // The writer captures Str tokens. Recover intervening plain spaces only
    // between verified literals in the same file. An exact emphasis delimiter
    // pair can bound the space on one side of an inline element.
    const emission = { html: [from, to], text, file, range: [start, end], origin };
    if (origin === "literal" && previous && previous.file === file && previous.origin === "literal") {
      const htmlEnd = previous.html[1], sourceEnd = previous.range[1];
      if (from >= htmlEnd && start >= sourceEnd && from - htmlEnd === start - sourceEnd &&
          horizontalSpace(output, htmlEnd, from) && horizontalSpace(input, sourceEnd, start)) {
        previous.text += " ".repeat(from - htmlEnd) + text;
        previous.html[1] = to;
        previous.range[1] = end;
        continue;
      }
      if (from - htmlEnd <= 10 && start - sourceEnd <= 3) {
        const htmlGap = slice(output, htmlEnd, from);
        const sourceGap = slice(input, sourceEnd, start);
        if (htmlGap != null && sourceGap != null && markGaps.get(htmlGap)?.includes(sourceGap)) {
          if (htmlGap.startsWith(" ")) {
            previous.text += " ";
            previous.html[1]++;
            previous.range[1]++;
          } else {
            emission.text = " " + text;
            emission.html[0]--;
            emission.range[0]--;
          }
        }
      }
    }
    previous = emission;
    emissions.push(previous);
  }
  // Q2 places the generated title in the leading level-one section.
  // An authored heading or raw HTML can produce the same structure.
  if (/\.qmd$/i.test(main) && Object.hasOwn(texts, main)) {
    const slot = /<body>\r?\n<section class="section level1">\r?\n<h1>([^<]+)<\/h1>/.exec(html);
    const title = slot && q2Title(texts[main]);
    if (title && decodeHTML(slot[1]) === title.text &&
        html.indexOf("<body>") === slot.index && html.lastIndexOf("<body>") === slot.index &&
        !Object.entries(texts).some(([file, text]) => {
          const authored = file === main
            ? text.slice(0, title.yaml.from) + text.slice(title.yaml.to)
            : text;
          return authored.includes(title.text) || /<\s*\/?\s*(?:h1|section)\b/i.test(authored);
        })) {
      const offset = slot.index + slot[0].length - "</h1>".length - slot[1].length;
      const from = encoder.encode(html.slice(0, offset)).length;
      const to = from + encoder.encode(slot[1]).length;
      if (!emissions.some(({ html: [start, end] }) => from < end && start < to)) {
        const start = encoder.encode(texts[main].slice(0, title.yaml.from)).length;
        const end = start + encoder.encode(title.text).length;
        emissions.push({ html: [from, to], text: title.text, file: main, range: [start, end], origin: "q2-title" });
      }
    }
  }
  return { version: 1, files, nodes: mapPage(html, emissions, files), ...cellSidecar };
}
