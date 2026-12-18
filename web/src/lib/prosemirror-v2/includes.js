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

export function includedSource(project, path, format) {
  if (!project?.main || !project.texts) return null;
  const slash = project.main.lastIndexOf("/");
  // TeX and Quarto may resolve paths in the compilation root. Preview these
  // directives only in root-level files, where the two bases coincide.
  if (slash >= 0 && (format === "latex" || format === "quarto")) return null;
  const base = project.main.slice(0, slash + 1);
  const extension = { latex: ".tex", typst: ".typ", quarto: ".qmd", org: ".org" }[format];
  const file = base + (format === "latex" && !path.split("/").at(-1).includes(".") ? path + extension : path);
  if (!extension || !file.endsWith(extension) || file === project.main || !Object.hasOwn(project.texts, file)) return null;
  const text = project.texts[file];
  return typeof text === "string" ? text : null;
}
