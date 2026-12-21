const scalarBytes = cp => cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
function utf8Length(text) {
  if (!/[^\x00-\x7f]/.test(text)) return text.length;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i);
    bytes += scalarBytes(cp);
    if (cp > 0xffff) i++;
  }
  return bytes;
}
const origins = { Literal: "literal", MacroArgument: "argument", MacroDefinition: "definition",
  Generated: "generated", Transformed: "transformed", Unknown: "unknown" };

export function latexNodes(rows, files, texts, directory) {
  // Lines retain any CR before LF. Index only scalar boundaries in UTF-8.
  if (!Array.isArray(rows) || rows.some(row => !Array.isArray(row?.runs) ||
      row.runs.some(run => !run || typeof run !== "object"))) return [];
  const index = new Map();
  function location(loc) {
    if (!loc || typeof loc.file !== "string") return;
    const name = loc.file.startsWith(directory + "/") ? loc.file.slice(directory.length + 1) : loc.file.replace(/^\.\//, "");
    const file = files.indexOf(name);
    if (file < 0 || !Object.hasOwn(texts, name) || typeof texts[name] !== "string" ||
        ![loc.line, loc.start, loc.end].every(Number.isInteger) ||
        loc.line < 1 || loc.start < 1 || loc.end <= loc.start) return;
    if (!index.has(file)) {
      let byte = 0;
      index.set(file, texts[name].split("\n").map(text => {
        const line = { text, byte };
        byte += utf8Length(text) + 1;
        return line;
      }));
    }
    const line = index.get(file)[loc.line - 1];
    if (!line) return;
    if (!line.offsets) {
      line.offsets = [line.byte];
      for (let i = 0; i < line.text.length; i++) {
        const cp = line.text.codePointAt(i);
        line.offsets.push(line.offsets.at(-1) + scalarBytes(cp));
        if (cp > 0xffff) i++;
      }
    }
    if (loc.end > line.offsets.length) return;
    return { file, range: [line.offsets[loc.start - 1], line.offsets[loc.end - 1]] };
  }
  return rows.map(({ root, path, text, runs }) => ({ root, path, text,
    runs: runs.map(r => ({ output: [r.start, r.end], origin: Object.hasOwn(origins, r.origin) ? origins[r.origin] : "unknown",
      source: location(r.source), invocation: r.invocation == null ? undefined : (location(r.invocation) ?? {}) })) }));
}
