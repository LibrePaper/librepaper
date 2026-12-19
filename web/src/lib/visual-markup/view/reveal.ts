import { Facet, StateField, type EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Range } from '../core/tokens';

export interface RevealRange extends Range {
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

export function revealAt(positions: readonly number[], color?: string): Extension {
  return revealRanges.of(positions.map(pos => ({ from: pos, to: pos, color })));
}

export function revealFrom(
  deps: Parameters<typeof revealRanges.compute>[0],
  compute: (state: EditorState) => readonly RevealRange[]
): Extension {
  return revealRanges.compute(deps, compute);
}
