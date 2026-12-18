const formats = new Set(["latex", "typst", "markdown", "quarto", "org"]);

export const supportsFormat = format => formats.has(format);
