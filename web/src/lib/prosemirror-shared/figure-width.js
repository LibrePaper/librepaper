// Convert only simple, finite source dimensions to CSS. Complex expressions
// remain at the paper's responsive default instead of reaching CSS unchecked.
const number = String.raw`(?:\d+(?:\.\d*)?|\.\d+)`;
const length = new RegExp(`^(${number})(px|pt|pc|in|cm|mm|em|ex|rem|%)$`, "i");

function cssLength(value) {
  const match = length.exec(value.trim());
  if (!match || !Number.isFinite(Number(match[1]))) return "";
  return `${Number(match[1])}${match[2].toLowerCase()}`;
}

export function figureWidth(attrs = {}) {
  const format = attrs.format;
  const raw = String(attrs.raw || "");
  if (format === "markdown" || format === "quarto") {
    const width = attrs.graphicsOptions?.match(/(?:^|[\s{])width\s*=\s*"?([^"\s}]+)/)?.[1];
    if (!width) return "";
    return cssLength(/^\d+$/.test(width) ? width + "px" : width);
  }
  if (format === "latex") {
    const source = String(attrs.graphicsOptions || raw.match(/\\includegraphics\s*\[([^\]]*)\]/)?.[1] || "");
    const option = source.match(/(?:^|\[|,)\s*width\s*=\s*([^,\]]+)/i)?.[1]?.trim();
    if (!option) return "";
    if (/^\\(linewidth|textwidth|columnwidth)$/.test(option)) return "100%";
    const fraction = new RegExp(`^(${number})\\s*\\\\(linewidth|textwidth|columnwidth)$`, "i").exec(option);
    if (fraction) {
      const n = Number(fraction[1]);
      return n > 0 && n <= 1 ? `${n * 100}%` : "";
    }
    return cssLength(option);
  }
  if (format === "typst") {
    const image = raw.match(/image\s*\([\s\S]*?\)/)?.[0] || "";
    const width = image.match(/\bwidth\s*:\s*([^,)]+)/)?.[1];
    if (!width) return "";
    const parsed = cssLength(width.replace(/\s+/g, ""));
    const match = length.exec(width.replace(/\s+/g, ""));
    if (!parsed || !match || Number(match[1]) <= 0 || (match[2] === "%" && Number(match[1]) > 100)) return "";
    return parsed;
  }
  return "";
}
