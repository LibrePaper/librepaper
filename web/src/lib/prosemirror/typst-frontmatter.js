import { splitTypstArgs } from "./tables.js";
import { balancedGroupEnd } from "./inline-scanner.js";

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
  const results = [];
  for (const arg of args) {
    const raw = source.slice(arg.from, arg.to);
    const field = /^\s*(abstract|affiliation|keywords|authors)\s*:\s*/.exec(raw);
    if (!field) continue;
    const kind = field[1] === "keywords" ? "keyword" : field[1];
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
          const literal = /^\s*(name|affiliation)\s*:\s*"([^"\\\r\n]+)"\s*$/.exec(rawItem);
          if (!literal) continue;
          const from = item.from + rawItem.indexOf('"') + 1;
          results.push({ kind: literal[1] === "name" ? "author" : "affiliation", value: literal[2], from, to: from + literal[2].length, fieldFrom: item.from, fieldTo: item.to });
        }
      }
    } else if (kind === "abstract" && valueRaw.startsWith("[")) {
      const close = balancedGroupEnd(source, valueStart, "[", "]");
      if (close !== valueStart + valueRaw.length) continue;
      const body = source.slice(valueStart + 1, close - 1);
      const value = body.trim();
      if (!value || /[\r\n#\[\]]/.test(value)) continue;
      const from = valueStart + 1 + body.indexOf(value);
      results.push({ kind, value, from, to: from + value.length, fieldFrom: arg.from, fieldTo: arg.to });
    } else if (kind === "affiliation") {
      const literal = /^"([^"\\\r\n]+)"$/.exec(valueRaw);
      if (!literal) continue;
      const from = valueStart + source.slice(valueStart, arg.to).indexOf('"') + 1;
      results.push({ kind, value: literal[1], from, to: from + literal[1].length, fieldFrom: arg.from, fieldTo: arg.to });
    } else if (kind === "keyword" && valueRaw.startsWith("(")) {
      const close = balancedGroupEnd(source, valueStart, "(", ")");
      if (close !== valueStart + valueRaw.length) continue;
      for (const item of splitTypstArgs(source, valueStart + 1, close - 1) || []) {
        const literal = /^\s*"([^"\\\r\n]+)"\s*$/.exec(source.slice(item.from, item.to));
        if (!literal) continue;
        const from = item.from + source.slice(item.from, item.to).indexOf('"') + 1;
        results.push({ kind, value: literal[1], from, to: from + literal[1].length, fieldFrom: item.from, fieldTo: item.to });
      }
    }
  }
  return results;
}
