const namedEntities = Object.freeze({
  amp: "&", copy: "©", gt: ">", hellip: "…", ldquo: "“", lsquo: "‘",
  mdash: "—", nbsp: "\u00a0", ndash: "–", quot: '"', rdquo: "”", rsquo: "’", lt: "<",
});

function decodeEntity(reference) {
  if (!reference || reference[0] !== "&" || !reference.endsWith(";")) return null;
  const body = reference.slice(1, -1);
  if (Object.hasOwn(namedEntities, body)) return namedEntities[body];
  const numeric = /^#(?:x([\da-f]{1,6})|(\d{1,7}))$/i.exec(body);
  if (!numeric) return null;
  const codepoint = Number.parseInt(numeric[1] ?? numeric[2], numeric[1] ? 16 : 10);
  if (!Number.isInteger(codepoint) || codepoint < 0x20 || (codepoint >= 0x7f && codepoint <= 0x9f)
      || codepoint === 0x2028 || codepoint === 0x2029
      || codepoint > 0x10ffff || (codepoint >= 0xd800 && codepoint <= 0xdfff)) return null;
  return String.fromCodePoint(codepoint);
}

/** Decode a supported, semicolon-terminated Markdown HTML reference at source offset `at`. */
export function markdownEntityAt(source, at) {
  if (source[at] !== "&") return null;
  let end = at + 1;
  while (end < source.length && end - at <= 16 && /[A-Za-z\d#]/.test(source[end])) end++;
  if (source[end] !== ";") return null;
  const raw = source.slice(at, end + 1);
  const value = decodeEntity(raw);
  return value == null ? null : { raw, value };
}
