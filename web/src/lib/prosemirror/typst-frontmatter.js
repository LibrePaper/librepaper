import { splitTypstArgs } from "./tables.js";
import { balancedGroupEnd } from "./inline-scanner.js";

/** Decode Typst's common quoted-string escapes while retaining every boundary. */
export function decodeTypstString(raw, sourceStart) {
  let value = "", offsets = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && (raw[i + 1] === "\\" || raw[i + 1] === '"')) {
      value += raw[++i];
    } else {
      if (raw[i] === "\\") return null;
      value += raw[i];
    }
    offsets.push(i + 1);
  }
  return { value, offsets, from: sourceStart, to: sourceStart + raw.length };
}

export function encodeTypstString(value) {
  return String(value).replace(/[\\"]/g, char => `\\${char}`);
}

/** Literal bracket fields retain source boundaries for escaped punctuation. */
export function decodeTypstProse(raw, from) {
  let value = "";
  const offsets = [0];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\") {
      if (i + 1 >= raw.length || /[A-Za-z0-9\s]/.test(raw[i + 1])) return null;
      value += raw[++i];
    } else {
      if (/[#\[\]]/.test(raw[i])) return null;
      value += raw[i];
    }
    offsets.push(i + 1);
  }
  return { value, offsets, from, to: from + raw.length };
}
export const encodeTypstProse = value => String(value).replace(/[\\#\[\]$*_`<>/@~]/g, character => "\\" + character);

/** Literal author-facing fields from one leading Typst show wrapper. */
export function typstFrontmatter(prefix) {
  const source = String(prefix ?? "");
  const header = /^#show\s*:\s*[A-Za-z_][\w.-]*\.with\s*\(/m.exec(source);
  if (!header) return [];
  const open = header.index + header[0].lastIndexOf("(");
  const end = balancedGroupEnd(source, open, "(", ")");
  if (end == null) return [];
  const args = splitTypstArgs(source, open + 1, end - 1);
  if (!args) return [];
  /** @type {Array<{kind: string, encoding?: "prose", value: string, offsets: number[], from: number, to: number, fieldFrom: number, fieldTo: number}>} */
  const results = [];
  for (const arg of args) {
    const raw = source.slice(arg.from, arg.to);
    const field = /^\s*(abstract|affiliation|keywords|index-terms|authors)\s*:\s*/.exec(raw);
    if (!field) continue;
    const kind = ["keywords", "index-terms"].includes(field[1]) ? "keyword" : field[1];
    const valueStart = arg.from + field[0].length;
    const valueRaw = source.slice(valueStart, arg.to).trim();
    if (kind === "authors" && valueRaw.startsWith("(")) {
      const close = balancedGroupEnd(source, valueStart, "(", ")");
      if (close !== valueStart + valueRaw.length) continue;
      for (const author of splitTypstArgs(source, valueStart + 1, close - 1) || []) {
        const entry = source.slice(author.from, author.to);
        const opening = author.from + entry.search(/\S/);
        if (source[opening] !== "(") continue;
        const end = balancedGroupEnd(source, opening, "(", ")");
        if (!end || end > author.to) continue;
        for (const item of splitTypstArgs(source, opening + 1, end - 1) || []) {
          const rawItem = source.slice(item.from, item.to);
          const literal = /^\s*(name|affiliation)\s*:\s*"((?:\\[\\"]|[^"\\\r\n])*)"\s*$/.exec(rawItem);
          if (!literal) {
            const bracket = /^\s*name\s*:\s*\[([\s\S]*)\]\s*$/.exec(rawItem);
            if (!bracket) continue;
            const from = item.from + rawItem.indexOf("[") + 1;
            const decoded = decodeTypstProse(bracket[1], from);
            if (decoded) results.push({ kind: "author", encoding: "prose", ...decoded, fieldFrom: item.from, fieldTo: item.to });
            continue;
          }
          const from = item.from + rawItem.indexOf('"') + 1;
          const decoded = decodeTypstString(literal[2], from);
          if (decoded) results.push({ kind: literal[1] === "name" ? "author" : "affiliation", ...decoded, fieldFrom: item.from, fieldTo: item.to });
        }
      }
    } else if (kind === "abstract" && valueRaw.startsWith("[")) {
      const close = balancedGroupEnd(source, valueStart, "[", "]");
      if (close !== valueStart + valueRaw.length) continue;
      const body = source.slice(valueStart + 1, close - 1);
      const value = body.trim();

      const from = valueStart + 1 + body.indexOf(value);
      const decoded = decodeTypstProse(value, from);
      if (decoded) results.push({ kind, ...decoded, fieldFrom: arg.from, fieldTo: arg.to });
    } else if (kind === "affiliation") {
      const literal = /^"((?:\\[\\"]|[^"\\\r\n])*)"$/.exec(valueRaw);
      if (!literal) continue;
      const from = valueStart + source.slice(valueStart, arg.to).indexOf('"') + 1;
      const decoded = decodeTypstString(literal[1], from);
      if (decoded) results.push({ kind, ...decoded, fieldFrom: arg.from, fieldTo: arg.to });
    } else if (kind === "keyword" && valueRaw.startsWith("(")) {
      const close = balancedGroupEnd(source, valueStart, "(", ")");
      if (close !== valueStart + valueRaw.length) continue;
      for (const item of splitTypstArgs(source, valueStart + 1, close - 1) || []) {
        const literal = /^\s*"((?:\\[\\"]|[^"\\\r\n])*)"\s*$/.exec(source.slice(item.from, item.to));
        if (!literal) continue;
        const from = item.from + source.slice(item.from, item.to).indexOf('"') + 1;
        const decoded = decodeTypstString(literal[1], from);
        if (decoded) results.push({ kind, ...decoded, fieldFrom: item.from, fieldTo: item.to });
      }
    }
  }
  return results;
}
