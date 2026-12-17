// Recognize only literal bracket prose. Computed, raw and commented blocks
// retain the existing code scanner's behavior rather than guessing their mode.
export function literalTypstMetadataEnd(source, start) {
  if (source[start] !== "[") return null;
  for (let at = start + 1; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") { at++; continue; }
    if (char === "#" || char === "`" || source.startsWith("/*", at) ||
        source.startsWith("//", at) && source[at - 1] !== ":") return null;
    if (char === "[") return null;
    if (char === "]") return at + 1;
  }
  return null;
}

// A same-length view for metadata-only code scans. Preserve comments, URLs
// and every source byte except code punctuation inside proven literal spans.
export function maskTypstMetadataProse(source) {
  let output = "", copied = 0, quoted = false;
  for (let at = 0; at < source.length; at++) {
    const char = source[at];
    if (char === "\\") { at++; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (source.startsWith("//", at) && source[at - 1] !== ":") {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end;
      continue;
    }
    if (source.startsWith("/*", at)) {
      let depth = 1; at += 2;
      while (at < source.length && depth) {
        if (source.startsWith("/*", at)) { depth++; at += 2; }
        else if (source.startsWith("*/", at)) { depth--; at += 2; }
        else at++;
      }
      at--; continue;
    }
    if (char === "`") {
      let length = 1; while (source[at + length] === "`") length++;
      const close = source.indexOf("`".repeat(length), at + length);
      at = close < 0 ? source.length : close + length - 1;
      continue;
    }
    if (char !== "[") continue;
    const end = literalTypstMetadataEnd(source, at);
    if (end == null) continue;
    output += source.slice(copied, at) + source.slice(at, end).replace(/["(){}]/g, " ");
    copied = end;
    at = end - 1;
  }
  return copied ? output + source.slice(copied) : source;
}
