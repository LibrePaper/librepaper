import { equationPaste } from "../prosemirror-shared/equation-clipboard.js";

export function createObjectClipboard() {
  let saved;
  return {
    async write(text, block) {
      const marker = `librepaper-object-${crypto.randomUUID()}`;
      const html = document.createElement("span");
      html.title = marker;
      html.textContent = text;
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([text], { type: "text/plain" }),
        "text/html": new Blob([html.outerHTML], { type: "text/html" }),
      })]);
      saved = { text, block, marker };
    },
    read(data) {
      if (!saved || !data?.getData("text/html").includes(`title="${saved.marker}"`)) return null;
      const normalize = text => text.replace(/\r\n?/g, "\n");
      return normalize(data.getData("text/plain")) === normalize(saved.text) ? saved : null;
    },
  };
}

export function objectPaste(source, at, { text, block }, { html, emptyParagraph }) {
  if (block) return emptyParagraph ? equationPaste(source, at, text, html) : null;
  if (!Number.isInteger(at) || at < 0 || at > source.length || !text || /[\r\n]/.test(text)) return null;
  return { from: at, to: at, expected: "", insert: text };
}
