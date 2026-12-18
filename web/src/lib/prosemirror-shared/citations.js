const KEY = /^[\p{L}\p{N}_.:+-]+$/u;

export function nativeCitation(format, key) {
  const value = String(key ?? "");
  if (!KEY.test(value)) return null;
  switch (format) {
    case "latex": return `\\cite{${value}}`;
    case "typst": return `#cite(<${value}>)`;
    case "markdown":
    case "quarto": return `[@${value}]`;
    case "org": return `[cite:@${value}]`;
    default: return null;
  }
}
