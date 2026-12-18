import { TextSelection } from 'prosemirror-state';

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, {granularity:'grapheme'}) : null;

export function graphemeSegments(text) {
  if (segmenter) return segmenter.segment(text);
  let index = 0;
  return Array.from(text, segment => {
    const item = { segment, index };
    index += segment.length;
    return item;
  });
}

/** Snap a visual caret without changing exact native source coordinates. */
export function snapCaret(doc, position, assoc = 1) {
  const resolved = doc.resolve(position);
  if (!resolved.parent.inlineContent) return position;
  const text = resolved.parent.textBetween(0, resolved.parent.content.size, '', '\ufffc');
  const offset = resolved.parentOffset;
  if (offset === 0 || offset === text.length || /^[\x00-\x7f]*$/.test(text)) return position;
  if (segmenter) {
    const part = segmenter.segment(text).containing(offset);
    if (!part || part.index === offset) return position;
    return resolved.start() + part.index + (assoc < 0 ? 0 : part.segment.length);
  }
  const current = text.charCodeAt(offset), previous = text.charCodeAt(offset - 1);
  return current >= 0xdc00 && current <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff ? position + (assoc < 0 ? -1 : 1) : position;
}

export function graphemeSelection(doc, anchor, head, anchorAssoc = -1, headAssoc = 1) {
  const a = snapCaret(doc, anchor, anchor === head ? headAssoc : anchorAssoc);
  const h = anchor === head ? a : snapCaret(doc, head, headAssoc);
  return TextSelection.between(doc.resolve(a), doc.resolve(h));
}

/** Retain original UTF-16 ranges when locale case folding expands a character. */
export function foldedSearchText(text) {
  const value = text.toLocaleLowerCase();
  if (value.length === text.length) return { value, starts: null, ends: null };
  // Work by cluster so that context-sensitive changes such as I + dot
  // above in Turkish map back to the complete original character.
  const starts = [], ends = [];
  for (const {segment, index} of graphemeSegments(text)) {
    const length = segment.toLocaleLowerCase().length;
    for (let i = 0; i < length; i++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  return { value, starts, ends };
}
