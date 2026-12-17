const formats = new Set(["latex", "typst", "markdown", "quarto"]);

export const supportsFormat = format => formats.has(format);
