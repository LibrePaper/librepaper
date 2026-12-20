/**
 * Display text for one whole reference or citation object, from the preview's resolution table.
 * Returns null unless every key the object names is resolved, so the caller keeps the native source.
 * `commands` maps a whole trimmed citation or command to its displayed text; it wins over the keys.
 * @typedef {{ refs: Map<string,string>, cites: Map<string,string>, commands?: Map<string,string> }} Resolved
 */

const key = "[\\p{L}\\p{N}_:][\\p{L}\\p{N}_:.+-]*";
const latexRef = /^\\(ref|autoref|cref|Cref|eqref)\{([^{}]*)\}$/;
const latexCite = /^\\(?:cite|citep|citet|parencite|textcite|autocite)\*?(?:\[[^[\]{}]*\]){0,2}\{([^{}]*)\}$/;
const markdownBare = new RegExp(`^-?@(${key})$`, "u");
const markdownBracket = new RegExp(`^\\[\\s*(-?@${key}(?:\\s*;\\s*-?@${key})*)\\s*\\]$`, "u");
const typstLabel = /^@([\p{L}\p{N}_][\p{L}\p{N}_.:-]*)$/u;
const orgCite = /^\[cite(?:\/[^:\]]*)?:([^\]]*)\]$/;

/** Refs first for crossref-style labels; citations for the rest. */
function lookup(table, name) {
  if (table.refs.has(name)) return table.refs.get(name);
  return table.cites.get(name) ?? null;
}

/** Resolve a list of keys, or null when any one is missing. */
function resolveAll(names, table, read = lookup) {
  const texts = [];
  for (const name of names) {
    const text = read(table, name);
    if (text == null) return null;
    texts.push(text);
  }
  return texts;
}

/**
 * @param {string} source Native source of one complete reference or citation object.
 * @param {string} format
 * @param {Resolved | null} table
 * @returns {string | null}
 */
export function resolvedText(source, format, table) {
  if (!table || typeof source !== "string") return null;
  const raw = source.trim();
  if (format === "latex") {
    if (table.commands?.has(raw)) return table.commands.get(raw);
    const ref = latexRef.exec(raw);
    if (ref) {
      // Words such as "Figure 1" come only from the preview's own command text, never from joined numbers.
      if (ref[1] !== "ref" && ref[1] !== "eqref") return null;
      const names = ref[2].split(",").map(name => name.trim());
      if (names.some(name => !name)) return null;
      const texts = resolveAll(names, table, (value, name) => value.refs.get(name) ?? null);
      if (!texts) return null;
      const joined = texts.join(", ");
      return ref[1] === "eqref" ? `(${joined})` : joined;
    }
    const cite = latexCite.exec(raw);
    if (cite) {
      const names = cite[1].split(",").map(name => name.trim());
      if (names.some(name => !name)) return null;
      const texts = resolveAll(names, table, (value, name) => value.cites.get(name) ?? null);
      return texts ? `[${texts.join("; ")}]` : null;
    }
    return null;
  }
  if (format === "markdown" || format === "quarto") {
    if (table.commands?.has(raw)) return table.commands.get(raw);
    const bare = markdownBare.exec(raw);
    if (bare) {
      if (raw.startsWith("-") || table.commands?.has(`[@${bare[1]}]`)) return null;
      return lookup(table, bare[1]);
    }
    const bracket = markdownBracket.exec(raw);
    if (bracket) {
      if (bracket[1].includes("-@")) return null;
      const names = bracket[1].split(";").map(part => part.trim().slice(1));
      const texts = resolveAll(names, table, (value, name) => {
        const wrapped = value.commands?.get(`[@${name}]`);
        if (wrapped) return wrapped.startsWith("(") ? wrapped.slice(1, -1) : null;
        return value.commands?.has(`@${name}`) ? null : lookup(value, name);
      });
      return texts ? `(${texts.join("; ")})` : null;
    }
    return null;
  }
  if (format === "typst") {
    const label = typstLabel.exec(raw);
    if (!label) return null;
    // Like Typst, a trailing "." or ":" belongs to the sentence.
    const texts = resolveAll([label[1].replace(/[.:]+$/, "")], table);
    return texts ? texts[0] : null;
  }
  if (format === "org") {
    const cite = orgCite.exec(raw);
    if (!cite) return null;
    const names = cite[1].split(";").map(part => part.trim());
    if (names.some(part => !part.startsWith("@"))) return null;
    const texts = resolveAll(names.map(part => part.slice(1)), table);
    return texts ? `(${texts.join("; ")})` : null;
  }
  return null;
}
