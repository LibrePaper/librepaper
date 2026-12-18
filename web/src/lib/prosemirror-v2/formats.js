const formats = new Set(["latex", "typst", "markdown", "quarto", "org"]);

export const supportsFormat = format => formats.has(format);

export const visualV2Enabled = () => typeof location === "undefined" || new URLSearchParams(location.search).get("visual") !== "v1";
