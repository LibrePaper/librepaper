// The formats the visual layer draws, kept apart from the layer so the top bar can read it without loading it. Quarto is drawn too, but is a Markdown file to the editor chrome.
export const VISUAL_FORMATS = new Set(["latex", "typst", "markdown", "org"]);
