import { call } from "../renderer-wasm.js";
import { mapPage } from "./paths.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Include edits use JS offsets. Track their byte boundaries while splicing,
// retaining only contiguous, verbatim regions of a single project file.
function expand(main, texts, includes) {
  const original = texts[main];
  if (!includes.length) return { source: original, regions: null };
  const regions = [], chunks = [];
  let cursor = 0, input = 0, output = 0;
  function append(text, file, start) {
    chunks.push(text);
    const size = encoder.encode(text).length;
    if (size && file) regions.push({ file, from: output, to: output + size, delta: start - output });
    output += size;
    return size;
  }
  for (const { from, to, insert, file } of includes) {
    input += append(original.slice(cursor, from), main, input);
    input += encoder.encode(original.slice(from, to)).length;
    append(insert, file, 0);
    cursor = to;
  }
  append(original.slice(cursor), main, input);
  return { source: chunks.join(""), regions };
}

export function compileOrg(wasm, main, texts, title = "", includes = []) {
  const { source, regions } = expand(main, texts, includes);
  // Asset URLs are local to a tab and resolved after artifact lookup.
  wasm.clear_files();
  const bytes = encoder.encode(source);
  const result = call(wasm, "compile_with_provenance", bytes, title);
  if (!result.ok || !result.text) return null;
  const size = wasm.provenance_len(), ptr = wasm.provenance_ptr();
  if (size % 4) return null;
  const words = new Uint32Array(wasm.memory.buffer, ptr, size);
  const emissions = [];
  for (let i = 0; i < size; i += 4) {
    const from = words[i + 2], to = words[i + 3];
    if (from >= to || to > bytes.length) continue;
    const region = regions?.find(r => from >= r.from && to <= r.to);
    if (regions && !region) continue;
    const file = region?.file ?? main, delta = region?.delta ?? 0;
    // HTML normalizes CRLF to LF. Split on the compiler's literal line
    // endings so each side keeps its own byte offsets across HTML escaping.
    let start = from, output = words[i];
    const end = words[i + 1];
    const emit = (last, limit) => {
      if (last <= start || limit <= output) return;
      emissions.push({ html: [output, limit], file, range: [start + delta, last + delta],
        text: decoder.decode(bytes.subarray(start, last)), origin: "literal" });
    };
    for (let j = from; j < to; j++) {
      if (bytes[j] !== 13) continue;
      const at = result.bytes.indexOf(13, output);
      if (at < 0 || at >= end) break;
      emit(j, at);
      start = j + 1;
      output = at + 1;
      if (start < to && bytes[start] === 10 && result.bytes[output] === 10) {
        start++;
        output++;
      }
    }
    // A plain include can add a final newline absent from the source file.
    if (file !== main && to === region.to && !texts[file].endsWith("\n") && bytes[to - 1] === 10) {
      emit(to - 1, end - 1);
    } else emit(to, end);
  }
  const files = Object.keys(texts);
  const nodes = mapPage(result.text, emissions, files);
  return { html: result.text, diagnostics: result.diagnostics, map: { version: 1, files, nodes } };
}
