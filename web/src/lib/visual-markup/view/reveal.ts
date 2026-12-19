import { Facet, StateField, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Range } from '../core/tokens';

interface RevealRange extends Range {
  color?: string;
}

export const revealRanges = Facet.define<readonly RevealRange[], readonly RevealRange[]>({
  combine: values => values.flat()
});

// True from the moment the visual layer turns on until the selection first
// changes: a parked caret is not drawn and reveals no source, so the whole page,
// preamble included, draws. A peer's edit leaves it parked.
export const caretParked = StateField.define<boolean>({
  create: () => true,
  update: (parked, tr) => parked && !tr.selection,
  provide: field => EditorView.editorAttributes.from(field, parked => (parked ? { class: 'cm-lv-parked' } : {}))
});

// The selection ranges that reveal source: none while the caret is parked.
export function revealingSelection(state: EditorState): readonly { from: number; to: number }[] {
  return state.field(caretParked, false) ? [] : state.selection.ranges;
}
