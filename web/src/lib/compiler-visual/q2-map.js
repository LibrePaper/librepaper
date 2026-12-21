import { decodeHTML } from "entities/decode";
import { mapPage } from "./paths.js";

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

// The patched writer supplies byte offsets into its final HTML and the
// original virtual files. mapPage binds those intervals to inert parse5 text
// nodes. The shared validator checks them again against the displayed DOM.
export function q2Map({ html, records, paths }, { texts }) {
  const files = Object.keys(texts);
  const inputs = new Map();
  const pathsToFiles = Array.isArray(paths) ? paths.map(path => {
    if (typeof path !== "string" || !path.startsWith("/")) return null;
    const file = path.slice(1);
    return Object.hasOwn(texts, file) && typeof texts[file] === "string" ? file : null;
  }) : [];
  const emissions = [];
  if (typeof html !== "string" || !(records instanceof Uint32Array) ||
      records.length % stride !== 0 || !pathsToFiles.length) return { version: 1, files, nodes: [] };
  const output = encoder.encode(html);
  let previous;
  for (let i = 0; i < records.length; i += stride) {
    const from = records[i], to = records[i + 1], file = pathsToFiles[records[i + 2]];
    const start = records[i + 3], end = records[i + 4];
    if (file == null) {
      previous = undefined;
      continue;
    }
    if (!inputs.has(file)) inputs.set(file, encoder.encode(texts[file]));
    const input = inputs.get(file);
    const raw = slice(output, from, to);
    const literal = slice(input, start, end);
    const text = raw == null ? "" : decodeHTML(raw).replace(/\r\n?/g, "\n");
    const origin = text && literal === text ? "literal" : "unknown";
    // The writer captures Str tokens. Recover intervening plain spaces only
    // when both byte intervals abut an identical horizontal-space gap bounded
    // by verified literals in the same file.
    if (origin === "literal" && previous && previous.file === file && previous.origin === "literal") {
      const htmlEnd = previous.html[1], sourceEnd = previous.range[1];
      if (from >= htmlEnd && start >= sourceEnd && from - htmlEnd === start - sourceEnd &&
          horizontalSpace(output, htmlEnd, from) && horizontalSpace(input, sourceEnd, start)) {
        previous.text += " ".repeat(from - htmlEnd) + text;
        previous.html[1] = to;
        previous.range[1] = end;
        continue;
      }
    }
    previous = { html: [from, to], text, file, range: [start, end], origin };
    emissions.push(previous);
  }
  return { version: 1, files, nodes: mapPage(html, emissions, files) };
}
