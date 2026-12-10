<script>
  // Resolve the conflict blocks git left in one file. The file is an ordinary
  // CodeMirror editor, so a block can also be settled by hand; each block has
  // a bar above it with the three usual answers. Save stays disabled until no
  // block is left.
  import { untrack } from "svelte";
  import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
  import { Decoration, EditorView, WidgetType, keymap, lineNumbers } from "@codemirror/view";
  import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
  import Modal from "../../Modal.svelte";
  import { m } from "../../../lib/paraglide/messages.js";
  import { parseConflicts, resolveBlock } from "../../../lib/git-conflicts.js";
  import { sourceLanguage } from "../../../lib/source-language.js";
  import { sourceHighlighting } from "../../../lib/source-highlight.js";

  // `base`, `current` and `incoming` are the three versions of the whole file;
  // the editor works from the conflict blocks inside `text`, so they are only
  // accepted here for the caller's convenience.
  let {
    open = $bindable(false),
    path,
    text,
    base = null,
    current = null,
    incoming = null,
    currentLabel,
    incomingLabel,
    busy = false,
    onsave,
    oncancel,
  } = $props();

  let host = $state(null);
  let remaining = $state(0);
  let view = null;

  class BarWidget extends WidgetType {
    constructor(block, currentLabel, incomingLabel) {
      super();
      this.block = block;
      this.currentLabel = currentLabel;
      this.incomingLabel = incomingLabel;
    }
    eq(other) {
      return other.block.from === this.block.from && other.block.to === this.block.to
        && other.currentLabel === this.currentLabel && other.incomingLabel === this.incomingLabel;
    }
    toDOM(editor) {
      const bar = document.createElement("div");
      bar.className = "git-conflict-bar";
      const add = (label, choice) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn btn-sm lp-control-tonal-brand";
        button.textContent = label;
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => {
          const { from, to } = this.block;
          editor.dispatch({ changes: { from, to, insert: resolveBlock(this.block, choice) } });
          editor.focus();
        });
        bar.append(button);
      };
      add(m.gitconflicteditor_use_side({ label: this.currentLabel }), "current");
      add(m.gitconflicteditor_use_side({ label: this.incomingLabel }), "incoming");
      add(m.gitconflicteditor_use_both(), "both");
      return bar;
    }
    ignoreEvent() {
      return true;
    }
  }

  const markerLine = Decoration.line({ class: "git-conflict-marker" });
  const currentLine = Decoration.line({ class: "git-conflict-current" });
  const incomingLine = Decoration.line({ class: "git-conflict-incoming" });

  function decorations(state, labels) {
    const doc = state.doc;
    const entries = [];
    for (const block of parseConflicts(doc.toString())) {
      entries.push({ from: block.from, deco: Decoration.widget({ widget: new BarWidget(block, labels.current, labels.incoming), block: true, side: -1 }) });
      const mark = (from, to, deco) => {
        if (to <= from) return;
        for (let n = doc.lineAt(from).number; n <= doc.lineAt(to - 1).number; n++) entries.push({ from: doc.line(n).from, deco });
      };
      mark(block.from, block.startLineEnd, markerLine);
      mark(block.currentFrom, block.currentTo, currentLine);
      // Everything between the current section and the incoming one: the
      // base section and the separator.
      mark(block.currentTo, block.incomingFrom, markerLine);
      mark(block.incomingFrom, block.incomingTo, incomingLine);
      mark(block.endLineFrom, block.to, markerLine);
    }
    // Widgets sort before line decorations at the same position.
    entries.sort((a, b) => a.from - b.from || a.deco.startSide - b.deco.startSide);
    const builder = /** @type {RangeSetBuilder<Decoration>} */ (new RangeSetBuilder());
    for (const entry of entries) builder.add(entry.from, entry.from, entry.deco);
    return builder.finish();
  }

  function conflictField(labels) {
    return StateField.define({
      create: (state) => decorations(state, labels),
      update: (value, tr) => (tr.docChanged ? decorations(tr.state, labels) : value),
      provide: (field) => EditorView.decorations.from(field),
    });
  }

  $effect(() => {
    if (!host) return;
    const labels = untrack(() => ({ current: currentLabel, incoming: incomingLabel }));
    const doc = untrack(() => text);
    const filePath = untrack(() => path);
    const editor = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          EditorView.contentAttributes.of({ "aria-label": m.gitconflicteditor_editor_label({ path: filePath }) }),
          lineNumbers(),
          history(),
          keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
          EditorView.lineWrapping,
          sourceHighlighting,
          sourceLanguage(filePath),
          conflictField(labels),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) remaining = parseConflicts(update.state.doc.toString()).length;
          }),
        ],
      }),
    });
    view = editor;
    remaining = parseConflicts(doc).length;
    return () => {
      editor.destroy();
      if (view === editor) view = null;
    };
  });

  function cancel() {
    open = false;
    oncancel?.();
  }

  function save() {
    if (view) onsave?.(view.state.doc.toString());
  }
</script>

<Modal bind:open
       title={path}
       wider
       onclose={oncancel}
       confirm={{ label: m.common_save(), disabled: remaining > 0 || busy, onclick: save, oncancel: cancel }}>
  <div class="git-conflict-editor">
    <p class="git-conflict-count" role="status">
      {remaining > 0 ? m.gitconflicteditor_count({ count: remaining }) : m.gitconflicteditor_none()}
    </p>
    <div class="git-conflict-host" bind:this={host}></div>
  </div>
</Modal>

<style>
  .git-conflict-editor { display: grid; grid-template-rows: auto minmax(0, 1fr); gap: calc(var(--spacing) * 2); min-height: 0; }
  .git-conflict-count { margin: 0; font-weight: 500; }
  .git-conflict-host { min-height: 16rem; max-height: 60vh; overflow: hidden; border: 1px solid var(--color-border, currentColor); border-radius: 4px; }
  .git-conflict-host :global(.cm-editor) { max-height: 60vh; }
  .git-conflict-host :global(.cm-scroller) { overflow: auto; }
  .git-conflict-host :global(.git-conflict-bar) { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 2); padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2); }
  .git-conflict-host :global(.git-conflict-marker) { background-color: color-mix(in srgb, currentColor 8%, transparent); opacity: .8; }
  .git-conflict-host :global(.git-conflict-current) { background-color: var(--color-error-bg); }
  .git-conflict-host :global(.git-conflict-incoming) { background-color: var(--color-success-bg); }
</style>
