// Only stand-alone directives with literal project paths are previewed.
export function literalInclude(line, format) {
  const match = format === "latex" ? /^\\(input|include)[ \t]*\{([^{}]+)\}$/.exec(line)
    : format === "typst" ? /^#include[ \t]+"([^"]+)"$/.exec(line)
      : format === "quarto" ? /^\{\{<[ \t]*include[ \t]+(["']?)([^"'\s>]+)\1[ \t]*>\}\}$/.exec(line)
        : format === "org" ? /^#\+include:[ \t]+"([^"]+)"$/i.exec(line) : null;
  const path = format === "typst" || format === "org" ? match?.[1] : match?.[2];
  if (!path || !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*(?:\/[\p{L}\p{N}_-][\p{L}\p{N}_.-]*)*$/u.test(path)) return null;
  return { path, command: format === "latex" ? "\\" + match[1] : null };
}
