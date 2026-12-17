import { escapeNativeText } from "./native.js";

// A typed character that is saved escaped stays ordinary text in the live
// document until it is parsed again. LaTeX and Typst then read the escape as
// one inline atom. Both stand for the same visible character.
const escapable = [..."\\`{}[]<>%#&_$~^*@|"];
// escapeParagraphStart also writes these in Typst, where escapeNativeText leaves them bare.
const typstParagraphStart = /^\\[-+/=.]$/;

/** The character behind an atom whose whole source is one escape, or null. */
export function escapedCharacter(node, format) {
  if (!["literal", "raw_inline"].includes(node.type?.name ?? node.type)) return null;
  const raw = node.attrs.raw ?? node.attrs.value;
  if (format === "typst" && typstParagraphStart.test(raw)) return raw[1];
  return escapable.find(char => raw !== char && escapeNativeText(char, format) === raw) ?? null;
}

/** Visible text of an inline range. Every atom but an unstyled escape reads as U+FFFC. */
export const visibleInlineText = (doc, from, to, format) => doc.textBetween(from, to, "\n", leaf =>
  (leaf.marks.length ? null : escapedCharacter(leaf, format)) ?? "\ufffc");

// The one backslash that escapeParagraphStart adds, as in `\- item` and `2\. item`, after any leading spaces.
const startEscape = { typst: /^([ \t]*\d*)\\(?=[-+/=.])/, markdown: /^( {0,3}\(?\d*)\\(?=[-+:~.)])/ };
startEscape.quarto = startEscape.markdown;

/** Whether native source spells exactly this text, as it stands or fully escaped, with or without a paragraph-start escape. */
export function spellsText(native, text, format) {
  const spells = source => source === text || source === escapeNativeText(text, format);
  return spells(native) || Boolean(startEscape[format]) && spells(native.replace(startEscape[format], "$1"));
}
