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
// This module imports nothing: it is loaded in plain Node tests and workers.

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
