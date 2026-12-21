import { compilerEnabled } from "../compiler-visual/engine.js";

const formats = new Set(["latex", "typst", "markdown", "quarto", "org"]);

export const supportsFormat = format => formats.has(format) || (format === "html" && compilerEnabled(format));

export const isMarkdownFamily = format => format === "markdown" || format === "quarto";
