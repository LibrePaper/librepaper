import { foldedRanges } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState, Extension, Facet, Prec, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { BlockType, Decoration, DecorationSet, EditorView, keymap, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { ConfigService, DEFAULT_CONFIG, EditorConfig } from '../core/config';
import { getLanguage } from '../core/language';
import { Token } from '../core/tokens';
import { onOrgSyntax, onTypstSyntax } from '../../source-trees.js';
import { refreshFolds } from '../../visual/folds.js';
import { buildDecorations, caretParked, revealRanges, sameReveal } from './decorations';
import { createTheme } from './theme';
import './widgets';

export interface VisualEditorOptions {
  language?: string;
  showCommands?: boolean;
  onModeChange?: (mode: 'source' | 'visual') => void;
  config?: Partial<EditorConfig>;
}

interface VisualState {
  enabled: boolean;
  showCommands: boolean;
  language: string;
}

export const setVisualState = StateEffect.define<Partial<VisualState>>();
export const refreshVisual = StateEffect.define<null>();

// Rebuilding the decorations re-parses the whole document, about 18 ms in
// Chrome and several times that in the desktop app's WebKit. The rebuild waits
// for a pause in typing (400 ms), not for the gap between two keys: a shorter
// wait rebuilds after nearly every key and the parse delays the next one. Until
// then the decorations already in place are mapped through each edit, so the
// text being typed is the only part that can look out of date.
const REBUILD_DELAY = 400;

interface VisualDecorations {
  decorations: DecorationSet;
  atomic: RangeSet<Decoration>;
  // Null while a rebuild is pending (the document changed since the parse).
  tokens: Token[] | null;
}

// Seeds the initial visual state, so a host can turn the visual mode on from
// configuration rather than with a dispatch after the state exists.
export const visualDefaults = Facet.define<Partial<VisualState>, Partial<VisualState>>({
  combine: values => Object.assign({}, ...values)
});

const visualState = StateField.define<VisualState>({
  create: state => ({
    enabled: false,
    showCommands: DEFAULT_CONFIG.showCommands,
    language: DEFAULT_CONFIG.language,
    ...state.facet(visualDefaults)
  }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setVisualState)) value = { ...value, ...effect.value };
    }
    return value;
  }
});

const emptyDecorations: VisualDecorations = {
  decorations: Decoration.none,
  atomic: RangeSet.empty,
  tokens: null
};

const decorationField = StateField.define<VisualDecorations>({
  create: state => compute(state),
  update(value, tr) {
    const state = tr.state.field(visualState);
    if (!state.enabled) return emptyDecorations;

    if (
      tr.effects.some(effect => effect.is(setVisualState) || effect.is(refreshVisual)) ||
      tr.startState.facet(revealRanges) !== tr.state.facet(revealRanges)
    ) {
      return compute(tr.state);
    }

    // Typing maps the old decorations and leaves the rebuild to the plugin
    // below. The text around the caret is shown as source anyway.
    if (tr.docChanged) {
      return {
        decorations: value.decorations.map(tr.changes),
        atomic: value.atomic.map(tr.changes),
        tokens: null
      };
    }

    // A cursor move keeps the parse. A stale mapped set cannot be used here,
    // since its atomic ranges would make the caret jump over stale widgets.
    // The selection reaches the build only through the lines it reveals, so a
    // move that reveals the same lines leaves the set as it is (the document
    // is unchanged, and the tokens are the parse of it).
    if (tr.selection) {
      if (value.tokens === null) return compute(tr.state);
      if (sameReveal(tr.startState, tr.state, getLanguage(state.language), value.tokens)) return value;
      return compute(tr.state, value.tokens);
    }

    return value;
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    EditorView.atomicRanges.of(view => view.state.field(field).atomic)
  ]
});

function compute(state: EditorState, tokens?: Token[]): VisualDecorations {
  const options = state.field(visualState, false);
  if (!options?.enabled) return emptyDecorations;

  const result = buildDecorations(
    state,
    {
      language: getLanguage(options.language),
      showCommands: options.showCommands
    },
    tokens
  );

  return { decorations: result.decorations, atomic: result.atomic, tokens: result.tokens };
}

// Runs the full rebuild once typing pauses, so a fresh parse follows the
// mapped decorations. Dispatching from update() would re-enter the view, so
// the dispatch waits for a timer.
const rebuildAfterPause = ViewPlugin.fromClass(
  class {
    private timer: ReturnType<typeof setTimeout> | undefined;

    // A state put back into a view (an editor keeping one state per file) can
    // arrive with its rebuild still pending.
    constructor(private view: EditorView) {
      if (view.state.field(visualState).enabled && view.state.field(decorationField).tokens === null) this.schedule();
    }

    update(update: ViewUpdate): void {
      if (!update.docChanged || !update.state.field(visualState).enabled) return;
      this.schedule();
    }

    private schedule(): void {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = undefined;
        if (this.view.state.field(decorationField).tokens === null) {
          this.view.dispatch({ effects: refreshVisual.of(null) });
        }
      }, REBUILD_DELAY);
    }

    destroy(): void {
      clearTimeout(this.timer);
    }
  }
);

function isFoldedAt(state: EditorState, pos: number): boolean {
  let folded = false;
  foldedRanges(state).between(pos, pos, (from, to) => {
    if (from <= pos && pos < to) folded = true;
  });
  return folded;
}

// CodeMirror moves the caret over replaced (collapsed or widget) lines without
// stopping on them, so their source is never revealed from the keyboard. When
// a vertical move skips a document line, land on that line instead. Only a
// skip is intercepted; ordinary motion keeps the default behaviour.
function stepLine(view: EditorView, forward: boolean): boolean {
  const { state } = view;
  if (!state.field(visualState).enabled) return false;
  const { selection, doc } = state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return false;

  const line = doc.lineAt(selection.main.head);
  const next = forward ? line.number + 1 : line.number - 1;
  if (next < 1 || next > doc.lines) return false;

  const target = view.moveVertically(selection.main, forward);
  const landed = doc.lineAt(target.head).number;
  const skipped = forward ? landed > next : landed < next;
  if (!skipped) return false;

  // A folded range hides the line on purpose, so the default motion stays.
  const skippedLine = doc.line(next);
  if (isFoldedAt(state, skippedLine.from)) return false;

  view.dispatch({
    selection: { anchor: forward ? skippedLine.from : skippedLine.to },
    scrollIntoView: true,
    userEvent: 'select'
  });
  return true;
}

// CodeMirror's atomic ranges make a horizontal move jump a whole inline widget
// in one key press, so the caret never sits inside it. A jump longer than one
// character on the same line steps one position into the range instead.
function stepChar(view: EditorView, forward: boolean): boolean {
  const { state } = view;
  if (!state.field(visualState).enabled) return false;
  const { selection, doc } = state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return false;

  const head = selection.main.head;
  const target = view.moveByChar(selection.main, forward);
  if (doc.lineAt(target.head).number !== doc.lineAt(head).number) return false;
  if (Math.abs(target.head - head) <= 1) return false;
  // Only a jump over one of this layer's atomic widgets is stepped into: a long
  // move can also be a single character made of several code units (an emoji, a
  // letter with combining marks), where a step of one would split it.
  let widget = false;
  state.field(decorationField).atomic.between(head, head, (from, to) => {
    if (forward ? from === head && to > head : to === head && from < head) widget = true;
  });
  if (!widget) return false;

  view.dispatch({
    selection: { anchor: forward ? head + 1 : head - 1 },
    scrollIntoView: true,
    userEvent: 'select'
  });
  return true;
}

// Prec.high runs before the default cursor keymap. Only the plain keys are
// bound, so Shift and modifier variants keep their default behaviour.
const arrowKeymap = Prec.high(
  keymap.of([
    { key: 'ArrowDown', run: view => stepLine(view, true) },
    { key: 'ArrowUp', run: view => stepLine(view, false) },
    { key: 'ArrowRight', run: view => stepChar(view, true) },
    { key: 'ArrowLeft', run: view => stepChar(view, false) }
  ])
);

// Motions that bypass the keymap (Vim's j and k, for one) can still jump over a
// rendered block. When a keyboard move crosses only lines this view does not
// draw as text, the caret is put on the first of them instead, which shows its
// source. A line the view draws as text but hides (a blank line collapsed
// between two rendered blocks) does not count as drawn. A move that also
// crosses drawn lines (a page down, 5j, a search) and a pointer click are left
// alone, and so is a move made in code: Vim labels its moves no differently
// from a program's, so the sign of a keyboard move is a key pressed just before it.
// Only a one-line step is answered: a plain ArrowUp, ArrowDown, k or j, with no
// count typed before it, moving the way its key points. A jump (G, Ctrl-End, 5j,
// a search) may cross only rendered lines when the whole page is rendered, and
// it goes where it was sent.
const KEY_WINDOW = 250;
const STEP_KEYS: Record<string, boolean> = { ArrowDown: true, j: true, ArrowUp: false, k: false };
// Vim keys that wait for one more key: a prefix (g, z, [, ]), a mark (' ` m), a
// register (" @ q), a character to find or replace (f t F T r). The key after
// one is its argument, never a step: 'j jumps to mark j.
const PREFIX_KEYS = new Set(['g', 'z', '[', ']', "'", '`', 'm', '"', '@', 'q', 'f', 't', 'F', 'T', 'r']);

// `enabled(state)` says whether the layer is on; `hidden(state, line, before)` says
// whether a line drawn as text after the move was not seen before it: a collapsed
// line, or a line of a block that the move itself revealed (`before` is the state
// the move started from).
// `unit(state, pos)` says whether `pos` is in a paragraph that is one line for the step keys: its range, and the blocks
// a step up (`before`) and down (`after`) leaves it to, null where there is none.
// `gap(state, pos, forward)` says whether a line a step landed on only separates two blocks: the block to enter, or null.
// With either, a step key typed after a Vim count makes that many single steps of the same kind.
type Range = { from: number; to: number };
export function stepIntoBlocksPlugin({ enabled = () => true, hidden = () => false, unit, gap }: {
  enabled?: (state: EditorState) => boolean;
  hidden?: (state: EditorState, line: { from: number }, before: EditorState) => boolean;
  unit?: (state: EditorState, pos: number) => { from: number; to: number; before: Range | null; after: Range | null; atomic?: boolean } | null;
  gap?: (state: EditorState, pos: number, forward: boolean) => Range | null;
} = {}) {
  return ViewPlugin.fromClass(
    class {
      keyAt = 0;
      // The direction of the last key if it was a one-line step, else null.
      step: boolean | null = null;
      // The caret position the last step set, and the goal column that the move gave it.
      placed: number | null = null;
      goal: number | undefined = undefined;
      // How many single steps the last step key stands for: its count, or 1.
      steps = 1;
      // The left of the caret when the last step key went down, and the one the last step into a block kept.
      keyX: number | null = null;
      x: number | null = null;
      // A Vim count being typed (digits; a lone 0 is a motion), and whether the last key waits for an argument.
      count = '';
      prefixed = false;
      // Capture phase: Vim handles its keys before CodeMirror's own handlers run.
      private onKey = (event: KeyboardEvent) => {
        this.keyAt = Date.now();
        const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
        // Shift only makes a character; it is part of keys such as G, F and T.
        const typed = !event.ctrlKey && !event.metaKey && !event.altKey;
        if (event.key === 'Shift') return;
        // The key after one that waits for an argument is that argument (f5, 'j, gg), and ends the command.
        if (this.prefixed) {
          this.prefixed = false;
          this.count = '';
          this.step = null;
          return;
        }
        if (plain && (/^[1-9]$/.test(event.key) || (event.key === '0' && this.count))) {
          this.count += event.key;
          this.step = null;
          return;
        }
        const single = plain && (!this.count || Boolean(unit || gap)) && Object.hasOwn(STEP_KEYS, event.key);
        this.step = single ? STEP_KEYS[event.key] : null;
        this.steps = this.count ? Math.min(1000, Number(this.count)) : 1;
        // The layout changes with the move, so the column is read now.
        if (single) this.keyX = this.view.coordsAtPos(this.view.state.selection.main.head)?.left ?? null;
        this.prefixed = typed && PREFIX_KEYS.has(event.key);
        if (!this.prefixed) this.count = '';
      };

      constructor(private view: EditorView) {
        view.contentDOM.addEventListener('keydown', this.onKey, true);
      }

      destroy(): void {
        this.view.contentDOM.removeEventListener('keydown', this.onKey, true);
      }

      update(update: ViewUpdate): void {
        // Typed text is not a count: a digit typed in the text leaves no count behind.
        if (update.docChanged) {
          this.count = '';
          this.prefixed = false;
        }
        if (!update.selectionSet || update.docChanged) return;
        if (!enabled(update.state)) return;
        if (Date.now() - this.keyAt > KEY_WINDOW) return;
        // A pointer click is the person's own choice, and a step of this plugin is its answer to a move already made.
        if (update.transactions.some(tr => tr.isUserEvent('select.pointer') || tr.isUserEvent('select.step'))) return;
        const before = update.startState.selection;
        const after = update.state.selection;
        if (after.ranges.length !== 1 || !after.main.empty || before.ranges.length !== 1) return;

        // A step from a joined paragraph is redone by the visual move, which the source-line move does not make.
        if (this.step !== null) {
          const forward = this.step;
          const landed = after.main.head;
          const x = this.columnAt(before.main.head);
          // A count makes that many visible steps from where the key started. The move the key made is undone first.
          if (this.steps > 1) {
            if (landed === before.main.head) return;
            const steps = this.steps;
            queueMicrotask(() => {
              if (this.view.state.selection.main.head !== landed) return;
              this.view.dispatch({ selection: before, scrollIntoView: true, userEvent: 'select.step' });
              if (before.main.head !== this.placed) this.goal = undefined;
              for (let i = 0; i < steps && this.stepOnce(forward, x); i++);
            });
            return;
          }
          if (unit?.(update.startState, before.main.head)) {
            // Dispatching inside an update is not allowed; the step follows at once.
            queueMicrotask(() => this.stepJoined(before, landed, forward, x));
            return;
          }
          // Vim can cross several rendered blocks before finding a source line.
          // Resolve the neighbour where the step started before using the landing gap.
          const doc = update.startState.doc;
          const from = doc.lineAt(before.main.head).number;
          const distance = (doc.lineAt(landed).number - from) * (forward ? 1 : -1);
          let target: Range | null = null;
          if (distance > 1) {
            const adjacent = doc.line(from + (forward ? 1 : -1));
            target = gap?.(update.startState, adjacent.from, forward) ?? null;
            if (!target && hidden(update.state, adjacent, update.startState)) {
              target = { from: adjacent.from, to: adjacent.to };
            }
          }
          target ??= gap?.(update.state, landed, forward) ?? null;
          if (target) {
            queueMicrotask(() => {
              if (this.view.state.selection.main.head === landed) this.enter(target, forward, x);
            });
            return;
          }
        }

        const doc = update.state.doc;
        const from = doc.lineAt(before.main.head).number;
        const to = doc.lineAt(after.main.head).number;
        if (Math.abs(to - from) < 2) return;
        const forward = to > from;
        if (this.step !== forward) return;
        for (let n = forward ? from + 1 : from - 1; n !== to; n += forward ? 1 : -1) {
          const line = doc.line(n);
          if (hidden(update.state, line, update.startState)) continue;
          // A drawn line is a text block that starts at the line itself.
          const block = this.view.lineBlockAt(line.from);
          if (block.type === BlockType.Text && block.from === line.from) return;
        }
        const first = doc.line(forward ? from + 1 : from - 1);
        const anchor = forward ? first.from : first.to;
        // Dispatching inside an update is not allowed; the step follows at once.
        queueMicrotask(() => {
          if (this.view.state.selection.main.head !== after.main.head) return;
          this.view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select.step' });
        });
      }

      // The column a step key started from: the one the last step into a block kept, when the caret is still where it put it.
      private columnAt(head: number): number | null {
        return head === this.placed && this.x !== null ? this.x : this.keyX;
      }

      // Puts the caret at the start (going down) or end (going up) of a block, which shows its source, then back to column `x`.
      private enter(range: Range, forward: boolean, x: number | null): void {
        const anchor = forward ? range.from : range.to;
        this.placed = anchor;
        this.x = x;
        this.view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select.step' });
        if (x === null) return;
        const caret = this.view.coordsAtPos(anchor);
        if (!caret) return;
        const pos = this.view.posAtCoords({ x, y: (caret.top + caret.bottom) / 2 }, false);
        if (pos === null || pos === anchor || pos < range.from || pos > range.to) return;
        this.placed = pos;
        this.view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, userEvent: 'select.step' });
      }

      // One visible step from the caret: a row within a paragraph, else into the block or the source line beside it. False when nothing moved.
      private stepOnce(forward: boolean, x: number | null): boolean {
        const { state } = this.view;
        const head = state.selection.main.head;
        const range = unit?.(state, head);
        if (range) {
          if (!range.atomic) {
            const moved = this.view.moveVertically(EditorSelection.cursor(head, state.selection.main.assoc || undefined, undefined, this.goal), forward);
            this.goal = moved.goalColumn;
            if (moved.head >= range.from && moved.head <= range.to && moved.head !== head) {
              this.placed = moved.head;
              this.x = null;
              this.view.dispatch({ selection: { anchor: moved.head }, scrollIntoView: true, userEvent: 'select.step' });
              return true;
            }
          }
          const target = forward ? range.after : range.before;
          if (!target) return false;
          this.enter(target, forward, x);
          return true;
        }
        const number = state.doc.lineAt(head).number + (forward ? 1 : -1);
        if (number < 1 || number > state.doc.lines) return false;
        const line = state.doc.line(number);
        this.enter(gap?.(state, line.from, forward) ?? { from: line.from, to: line.to }, forward, x);
        return true;
      }

      // Redoes a step that began or ended in a joined paragraph, by where the visual move puts the caret.
      private stepJoined(before: EditorSelection, landed: number, forward: boolean, x: number | null): void {
        if (this.view.state.selection.main.head !== landed) return;
        // The move may have left the paragraph and drawn it as a widget, so the caret goes back first.
        this.view.dispatch({ selection: before, scrollIntoView: true, userEvent: 'select.step' });
        if (before.main.head !== this.placed) this.goal = undefined;
        // The step may leave the paragraph with nowhere to go: the caret goes where the key had gone.
        if (this.stepOnce(forward, x)) return;
        this.placed = landed;
        this.view.dispatch({ selection: { anchor: landed }, scrollIntoView: true, userEvent: 'select.step' });
      }
    }
  );
}

const stepIntoBlocks = stepIntoBlocksPlugin({ enabled: (state) => state.field(visualState).enabled });

// Typst and Org tokens come from wasm modules (typst-syntax.wasm, org.wasm), which load on the
// first parse. Until then such a file draws nothing; when the module arrives, the layer is
// rebuilt from the tree.
const syntaxArrival = ViewPlugin.fromClass(
  class {
    private stop: (() => void) | null = null;

    constructor(view: EditorView) {
      const language = view.state.field(visualState).language;
      if (language !== 'typst' && language !== 'org') return;
      this.stop = (language === 'typst' ? onTypstSyntax : onOrgSyntax)(() => {
        this.stop = null;
        view.dispatch({ effects: [refreshVisual.of(null), refreshFolds.of(null)] });
      });
    }

    destroy(): void {
      this.stop?.();
    }
  }
);

export function visualExtension(): Extension {
  // caretParked comes first: the decoration field reads it when it is created.
  return [caretParked, visualState, decorationField, rebuildAfterPause, arrowKeymap, stepIntoBlocks, syntaxArrival];
}

// The tokens of the parse the visual layer last drew, or null when there is no
// visual layer or its parse is waiting for a rebuild after an edit.
export function visualTokens(state: EditorState): Token[] | null {
  return state.field(decorationField, false)?.tokens ?? null;
}

export class VisualCodeMirrorEditor {
  private view: EditorView;
  private options: VisualEditorOptions;
  private configService: ConfigService;
  private enabled = false;
  private themeCompartment = new Compartment();
  private unsubscribe: () => void;

  constructor(view: EditorView, options: VisualEditorOptions = {}) {
    this.view = view;
    this.options = options;
    this.configService = new ConfigService({
      ...options.config,
      showCommands: options.showCommands ?? options.config?.showCommands,
      language: options.language ?? options.config?.language
    });

    this.view.dispatch({
      effects: StateEffect.appendConfig.of([
        visualExtension(),
        this.themeCompartment.of(createTheme(this.configService.get()))
      ])
    });

    this.unsubscribe = this.configService.subscribe(config => this.sync(config));
    this.sync(this.configService.get());
  }

  setVisualMode(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.view.dispatch({ effects: setVisualState.of({ enabled }) });
    this.options.onModeChange?.(enabled ? 'visual' : 'source');
  }

  toggleMode(): void {
    this.setVisualMode(!this.enabled);
  }

  setLanguage(language: string): void {
    this.configService.update({ language });
  }

  updateOptions(options: VisualEditorOptions): void {
    this.options = { ...this.options, ...options };
    this.configService.update({
      ...options.config,
      ...(options.showCommands === undefined ? {} : { showCommands: options.showCommands }),
      ...(options.language === undefined ? {} : { language: options.language })
    });
  }

  getConfig(): EditorConfig {
    return this.configService.get();
  }

  destroy(): void {
    this.unsubscribe();
  }

  private sync(config: EditorConfig): void {
    this.view.dispatch({
      effects: [
        setVisualState.of({
          enabled: this.enabled,
          showCommands: config.showCommands,
          language: config.language
        }),
        this.themeCompartment.reconfigure(createTheme(config))
      ]
    });
  }
}
