const formats = new Set(["latex", "typst", "markdown", "quarto", "org"]);

export const supportsFormat = format => formats.has(format);

export const isMarkdownFamily = format => format === "markdown" || format === "quarto";
