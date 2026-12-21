import { yamlFrontMatter, encodeYamlEdit } from "../prosemirror-v2/yaml.js";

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
  const text = source.slice(title.yaml.from, title.yaml.to);
  return text === text.trim() && simpleTitle.test(text)
    ? { yaml: title.yaml, text, frontMatterEnd: end.index + end[0].replace(/\r$/, "").length } : null;
}

export function q2TitleEdit(source, from, to, text, run) {
  const title = q2Title(source);
  if (!title || title.yaml.from !== run.from || title.yaml.to !== run.to || from < run.from || to > run.to) return null;
  const value = source.slice(run.from, from) + text + source.slice(to, run.to);
  if (value !== value.trim() || !simpleTitle.test(value)) return null;
  const change = encodeYamlEdit(source, title, from, to, text);
  return change?.from === from && change.to === to && change.insert === text ? text : null;
}

// Require an existing blank line after the closing fence. Insert at the
// start of the body so typing in the new paragraph never reaches YAML.
export function q2TitleParagraph(source, run) {
  const title = q2Title(source);
  if (!title || title.yaml.from !== run.from || title.yaml.to !== run.to) return null;
  const separator = /^(\r?\n)[ \t]*\r?\n/.exec(source.slice(title.frontMatterEnd));
  if (!separator) return null;
  const at = title.frontMatterEnd + separator[0].length;
  return { at, insert: separator[1].repeat(2), caret: at };
}
