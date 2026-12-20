// A cursor at a position of a LoroText, made to work on astral characters.
//
// Measured on loro-crdt 1.16.1 (the web build). Take a LoroText holding
// "café ☕ naïve" and insert an emoji at 4 as an edit of its own, as typing
// does. The emoji is one astral character at UTF-16 units 4 and 5:
//
//   text.getCursor(4, -1), (4, 1), (4, 0)  -> undefined
//   text.getCursor(5, 1)   -> a cursor; doc.getCursorPos gives {offset: 4, side: 1}
//   text.getCursor(5, -1)  -> a cursor; {offset: 4, side: -1}
//   text.getCursor(6, -1)  -> a cursor; {offset: 6, side: -1}
//   text.getCursor(3, 1)   -> a cursor; {offset: 3, side: 1}
//
// Loro answers no cursor at the FIRST unit of an astral character when that
// character begins an insertion placed before or inside text that was already
// there, and answers the cursor of that same character when given its SECOND
// unit. It does answer at the first unit when the character arrived inside a
// longer insertion ("ab😀cd" in one piece) or was appended at the very end.
// A commit in between makes no difference. Letters and BMP characters such as
// "é" are not affected.
//
// loro-crdt 1.20 moved the gap to the other half. On the same text it answers
// at 4 ({offset: 4, side}) and answers undefined at 5, the SECOND unit of the
// emoji, for every side.
//
// cursorAt asks Loro first. Only when Loro answers undefined and `pos` is one
// half of a surrogate pair does it ask again at the other half: pos + 1 from
// the first unit (1.16), pos - 1 from the second (1.20). Both resolve to the
// emoji's own position, so the answers are the same on either version. Every
// other answer is Loro's own.
//
import { loroClasses } from "./loro-classes.js";

/**
 * @param {import("loro-crdt").LoroText} text
 * @param {number} pos UTF-16 offset
 * @param {-1 | 0 | 1} side
 * @param {string} [body] the text's current string, when the caller holds it
 */
export function cursorAt(text, pos, side, body) {
  const cursor = text.getCursor(pos, side);
  if (cursor !== undefined) return cursor;
  const s = body ?? text.toString();
  const high = (/** @type {number} */ i) => {
    const c = s.charCodeAt(i);
    return c >= 0xd800 && c <= 0xdbff;
  };
  const low = (/** @type {number} */ i) => {
    const c = s.charCodeAt(i);
    return c >= 0xdc00 && c <= 0xdfff;
  };
  if (high(pos) && low(pos + 1)) return text.getCursor(pos + 1, side);
  if (pos > 0 && high(pos - 1) && low(pos)) return text.getCursor(pos - 1, side);
  return cursor;
}

/**
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {string} fileId
 */
export function fileText(doc, fileId) {
  const text = /** @type {any} */ (doc.getMap("files").get(fileId));
  return text && typeof text.toString === "function" && typeof text.getCursor === "function" ? text : null;
}

// The offset, and whether the cursor is stale, that a stored cursor resolves to
// in text, or null. A cursor made for another text does not resolve here.
/**
 * @param {import("loro-crdt").LoroDoc} doc
 * @param {import("loro-crdt").LoroText | null} text
 * @param {unknown} bytes
 */
export function cursorPos(doc, text, bytes) {
  if (!text || !(bytes instanceof Uint8Array)) return null;
  try {
    const cursor = loroClasses.Cursor.decode(bytes);
    if (String(cursor.containerId()) !== String(text.id)) return null;
    const result = doc.getCursorPos(cursor);
    if (!result || typeof result.offset !== "number") return null;
    return { offset: result.offset, stale: Boolean(result.update) };
  } catch {
    return null;
  }
}

/** @param {string} body @param {number} pos */
export function charWidth(body, pos) {
  const hi = body.charCodeAt(pos);
  const lo = body.charCodeAt(pos + 1);
  return hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff ? 2 : 1;
}

/** @param {string} body @param {number} to */
export function lastCharStart(body, to) {
  const lo = body.charCodeAt(to - 1);
  const hi = to >= 2 ? body.charCodeAt(to - 2) : 0;
  return lo >= 0xdc00 && lo <= 0xdfff && hi >= 0xd800 && hi <= 0xdbff ? to - 2 : to - 1;
}
