const MAX_LENGTH = 2_000_000;
const MAX_DEPTH = 128;
const DESTINATIONS = new Set([
  "annotation", "colortbl", "datastore", "filetbl", "field", "fldinst", "fldrslt",
  "fonttbl", "footer", "footerf", "footerl", "footerr", "footnote", "header",
  "headerf", "headerl", "headerr", "info", "listtable", "listoverridetable",
  "object", "pict", "pntext", "listtext", "shp", "shppict", "nonshppict",
  "stylesheet", "themedata", "xmlnstbl",
]);
const CHARACTERS = new Map([
  ["tab", "\t"], ["line", "\n"], ["emdash", "—"], ["endash", "–"],
  ["bullet", "•"], ["lquote", "‘"], ["rquote", "’"], ["ldblquote", "“"],
  ["rdblquote", "”"], ["~", "\u00a0"], ["_", "\u2011"], ["-", "\u00ad"],
]);
const MARKS = [["bold", "strong"], ["italic", "em"], ["sub", "subscript"], ["super", "superscript"]];
const ansi = new TextDecoder("windows-1252");

/**
 * Read styled prose from the Windows-1252 and Unicode subset of RTF.
 * @param {string} value
 * @returns {{kind:"p", runs:{text:string, marks:string[]}[]}[] | null}
 */
export function rtfBlocks(value) {
  if (typeof value !== "string" || value.length > MAX_LENGTH || !/^\{\\rtf1\b/.test(value)) return null;

  /** @type {{kind:"p", runs:{text:string, marks:string[]}[]}[]} */
  const blocks = [];
  /** @type {{text:string, marks:string[]}[]} */
  let runs = [];
  const stack = [];
  const initial = { ignore: false, hidden: false, deleted: false, uc: 1, bold: false, italic: false, sub: false, super: false };
  let state = initial;
  let fallback = 0;
  let hasText = false;
  let lastMarks = "";
  const tokens = /([{}])|\\(?:([a-z]+)(-?\d+)? ?|'([a-fA-F0-9]{2})|([^a-z']))|([\r\n]+)|([^{}\\\r\n]+)/gy;

  /** @param {string} text */
  function append(text) {
    if (fallback) {
      const skipped = Math.min(fallback, text.length);
      fallback -= skipped;
      text = text.slice(skipped);
    }
    if (!text || state.hidden || state.deleted) return;
    hasText = true;
    const marks = MARKS.filter(([key]) => state[/** @type {keyof typeof initial} */ (key)]).map(([, mark]) => mark);
    const key = marks.join(" ");
    if (runs.length && key === lastMarks) runs[runs.length - 1].text += text;
    else runs.push({ text, marks });
    lastMarks = key;
  }

  let index = 0;
  while (index < value.length) {
    const token = tokens.exec(value);
    if (!token) return null;
    index = tokens.lastIndex;
    const [, brace, word, number, hex, symbol, newline, plain] = token;
    if (brace === "{") {
      if (stack.length >= MAX_DEPTH) return null;
      fallback = 0;
      stack.push(state);
      state = { ...state };
      continue;
    }
    if (brace === "}") {
      const parent = stack.pop();
      if (!parent) return null;
      state = parent;
      fallback = 0;
      if (!stack.length) {
        if (value.slice(index).trim()) return null;
        break;
      }
      continue;
    }
    const argument = number === undefined ? undefined : Number(number);
    if (word === "bin") {
      if (argument === undefined || !Number.isSafeInteger(argument) || argument < 0 ||
          index + argument > value.length) return null;;
      index += argument;
      tokens.lastIndex = index;
      if (fallback) fallback--;
      continue;
    }
    if (symbol === "*" || DESTINATIONS.has(word)) state.ignore = true;
    if (state.ignore || newline) continue;
    if (plain) append(plain);
    else if (hex) append(ansi.decode(Uint8Array.of(Number.parseInt(hex, 16))));
    else if (symbol === "{" || symbol === "}" || symbol === "\\") append(symbol);
    else if (CHARACTERS.has(word || symbol)) append(CHARACTERS.get(word || symbol) ?? "");
    else if (fallback) fallback--;
    else {
      switch (word) {
        case "ansicpg":
          if (argument !== 1252) return null;
          break;
        case "mac":
        case "pc":
        case "pca":
          return null;
        case "uc":
          if (argument === undefined || argument < 0 || argument > 16) return null;
          state.uc = argument;
          break;
        case "u":
          if (argument === undefined || argument < -32768 || argument > 65535) return null;
          append(String.fromCharCode(argument & 0xffff))
          fallback = state.uc;
          break;
        case "par":
          if (state.hidden || state.deleted) break;
          blocks.push({ kind: "p", runs });
          runs = [];
          break;
        case "v":
          state.hidden = argument !== 0;
          break;
        case "deleted":
          state.deleted = argument !== 0;
          break;
        case "b":
          state.bold = argument !== 0;
          break;
        case "i":
          state.italic = argument !== 0;
          break;
        case "sub":
          state.sub = true;
          state.super = false;
          break;
        case "super":
          state.sub = false;
          state.super = true;
          break;
        case "plain":
          state.hidden = false;
          state.deleted = false;
          state.bold = false;
          state.italic = false;
          state.sub = false;
          state.super = false;
          break;
        case "nosupersub":
          state.sub = false;
          state.super = false;
          break;
      }
    }
  }
  if (stack.length || !hasText) return null;
  if (runs.length) blocks.push({ kind: "p", runs });
  return blocks;
}
