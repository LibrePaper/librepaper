import { yamlFrontMatter, encodeYamlEdit } from "./source/yaml.js";

// A single unformatted title. Keep Markdown controls and YAML indicators
// out of this projection, including when the user types at a scalar edge.
const simpleTitle = /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .,!?()’\-]+$/u;

export function q2Title(source) {
  const open = /^--- *\r?\n/.exec(source);
  if (!open) return null;
  const close = /^---[ \t]*\r?$/gm;
  close.lastIndex = open[0].length;
  const end = close.exec(source);
  if (!end) return null;
  const title = yamlFrontMatter(source, end.index, "quarto")?.find(block => block.role === "title");
  if (!title || title.parts.length !== 1 || "value" in title.parts[0] || title.yaml.style === "block") return null;
  // A trailing space is what typing the next word starts with. YAML drops it
  // and the page does not show it, so the title ends before it.
  const text = source.slice(title.yaml.from, title.yaml.to).replace(/ +$/, "");
  return text === text.trim() && simpleTitle.test(text)
    ? { yaml: { ...title.yaml, to: title.yaml.from + text.length }, text, end: title.yaml.to,
      frontMatterEnd: end.index + end[0].replace(/\r$/, "").length } : null;
}

// A compiled run ends at the title's text. A locally edited one also holds the
// trailing spaces typed since.
const titleRun = (title, run) => title && title.yaml.from === run.from &&
  run.to >= title.yaml.to && run.to <= title.end;

export function q2TitleEdit(source, from, to, text, run) {
  const title = q2Title(source);
  if (!titleRun(title, run) || from < run.from || to > run.to) return null;
  const value = source.slice(run.from, from) + text + source.slice(to, title.end);
  const shown = value.replace(/ +$/, "");
  if (shown !== shown.trim() || !simpleTitle.test(shown)) return null;
  const change = encodeYamlEdit(source, { yaml: { ...title.yaml, to: title.end } }, from, to, text);
  return change?.from === from && change.to === to && change.insert === text ? text : null;
}

// Require an existing blank line after the closing fence. Insert at the
// start of the body so typing in the new paragraph never reaches YAML.
export function q2TitleParagraph(source, run) {
  const title = q2Title(source);
  if (!titleRun(title, run)) return null;
  const separator = /^(\r?\n)[ \t]*\r?\n/.exec(source.slice(title.frontMatterEnd));
  if (!separator) return null;
  const at = title.frontMatterEnd + separator[0].length;
  return { at, insert: separator[1].repeat(2), caret: at };
}
