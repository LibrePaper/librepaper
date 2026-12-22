<script module>
  // A connection owns its drafts even while the conflict editor is closed.
  const draftsByConnection = new WeakMap();

  function draftsFor(connection) {
    let drafts = draftsByConnection.get(connection);
    if (!drafts) {
      drafts = new Map();
      draftsByConnection.set(connection, drafts);
    }
    return drafts;
  }

  function draftKey(path, revision) {
    return JSON.stringify([path, revision]);
  }
</script>

<script>
  // Resolve the conflict blocks git left in one file, in the main editing area.
  // The file is an ordinary CodeMirror editor, so a block can also be settled
  // by hand; each block has a bar above it with the three usual answers. Save
  // stays disabled until no block is left. The text is read from `connection`
  // when `path` is set or changes, and saved back through it.
  import { untrack } from "svelte";
  import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
  import { Decoration, EditorView, WidgetType, keymap, lineNumbers } from "@codemirror/view";
  import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
  import { m } from "../../../lib/paraglide/messages.js";
  import { parseConflicts, resolveBlock } from "../../../lib/git-conflicts.js";
  import { sourceLanguage } from "../../../lib/source-language.js";
  import { sourceHighlighting } from "../../../lib/source-highlight.js";

  let { connection, path, onclose } = $props();

  let host = $state(null);
  let remaining = $state(0);
  let read = $state.raw(/** @type {any} */ (null));
  let view = null;
  // CodeMirror reads every line break as "\n"; a file that used "\r\n" is
  // saved with it again.
  let crlf = false;

  const busy = $derived(["conflict", "resolve"].includes(connection?.state?.busy));
  const problem = $derived(read ? "" : connection?.state?.problem || "");
  // Why the last Save was refused, until the next edit or a successful save.
  let saveError = $state("");
  // Who the incoming side is: the project, the repository (origin's commits on
  // a remote connection), or (a merge a local repository started on its own)
  // no named source. The two named sides swap places: the project's versions
  // are incoming when the project's were merged in, and the repository's when
  // the repository's were.
  const side = $derived(read?.side ?? connection?.state?.status?.merging?.side);
  const source = $derived(side === "project" ? "project" : connection?.state?.status?.local ? "other" : "origin");
  const incomingLabel = $derived(source === "project" ? m.gitconflictworkspace_side_project() : source === "origin" ? m.gitconflictworkspace_side_repository() : m.gitconflicts_incoming());
  const currentLabel = $derived(source === "project" ? m.gitconflictworkspace_side_repository() : source === "origin" ? m.gitconflictworkspace_side_project() : connection?.state?.status?.branch || m.gitconflicts_branch());

  // Read the file again whenever the path changes; the editor below rebuilds
  // once the text is here.
  $effect(() => {
    const target = path;
    const activeConnection = connection;
    read = null;
    saveError = "";
    let stale = false;
    untrack(() => activeConnection.readConflict(target)).then((answer) => {
      if (!stale) read = answer;
    });
    return () => { stale = true; };
  });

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
        // The block is read again from the editor when the button is
        // pressed, since this widget can outlive an edit of the same length.
        button.addEventListener("click", () => {
          const block = parseConflicts(editor.state.doc.toString()).find((candidate) => candidate.from === this.block.from);
          if (!block) return;
          editor.dispatch({ changes: { from: block.from, to: block.to, insert: resolveBlock(block, choice) } });
          editor.focus();
        });
        bar.append(button);
      };
      add(m.gitconflictworkspace_use_side({ label: this.currentLabel }), "current");
      add(m.gitconflictworkspace_use_side({ label: this.incomingLabel }), "incoming");
      add(m.gitconflictworkspace_use_both(), "both");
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
    if (!host || !read || read.wholeFile) return;
    const labels = untrack(() => ({ current: currentLabel, incoming: incomingLabel }));
    const original = untrack(() => read.merged);
    crlf = original.includes("\r\n");
    const originalDoc = original.replace(/\r\n/g, "\n");
    const filePath = untrack(() => read.path);
    const key = untrack(() => read.revision ? draftKey(filePath, read.revision) : null);
    const drafts = untrack(() => draftsFor(connection));
    const doc = (key ? drafts.get(key) : undefined) ?? originalDoc;
    const editor = new EditorView({
      parent: host,
      state: EditorState.create({
        doc,
        extensions: [
          EditorView.contentAttributes.of({ "aria-label": m.gitconflictworkspace_editor_label({ path: filePath }) }),
          lineNumbers(),
          history(),
          keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
          EditorView.lineWrapping,
          sourceHighlighting,
          sourceLanguage(filePath),
          conflictField(labels),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const text = update.state.doc.toString();
              if (key) {
                if (text === originalDoc) drafts.delete(key);
                else drafts.set(key, text);
              }
              remaining = parseConflicts(text).length;
              saveError = "";
            }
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

  async function save() {
    if (!view || !read) return;
    saveError = "";
    const text = view.state.doc.toString();
    // The file being saved, kept by name: the reader may open the next file
    // while this waits, and `read` is then the next file's, or not here yet.
    const activeConnection = connection;
    const opened = read;
    const { path: saved, revision } = opened;
    if (!(await activeConnection.saveConflict(saved, crlf ? text.replace(/\n/g, "\r\n") : text, revision))) {
      if (read === opened) saveError = activeConnection.state?.problem || m.common_desktop_app_failed();
      return;
    }
    draftsFor(activeConnection).delete(draftKey(saved, revision));
    // A settled file leaves the conflicts, and the reader opens the next
    // conflicted file or closes the workspace when none is left. This closes
    // only when the file is still listed as conflicted, so the two do not race.
    if (read === opened && activeConnection.state?.status?.merging?.conflicts?.includes(saved)) onclose?.();
  }

  /** @param {"current" | "incoming"} keep */
  async function resolveWhole(keep) {
    if (!read?.wholeFile || !read.revision || busy) return;
    saveError = "";
    const saved = read.path;
    if (!(await connection.resolve(saved, keep, read.revision))) {
      saveError = connection?.state?.problem || m.common_desktop_app_failed();
      return;
    }
    if (connection?.state?.status?.merging?.conflicts?.includes(saved)) onclose?.();
  }
</script>

<div class="git-conflict-workspace">
  <div class="git-conflict-header">
    <p class="git-conflict-path" data-tip={path}>{path}</p>
    {#if !read?.wholeFile}<p class="git-conflict-count" role="status">
      {#if read}{remaining > 0 ? m.gitconflictworkspace_count({ count: remaining }) : m.gitconflictworkspace_none()}{/if}
    </p>{/if}
    <button type="button" class="btn btn-sm" onclick={() => onclose?.()}>{m.common_cancel()}</button>
    {#if read && !read.wholeFile}<button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={remaining > 0 || busy} onclick={save}>{m.common_save()}</button>{/if}
  </div>
  {#if problem || saveError}<p class="git-conflict-problem" role="alert">{saveError || problem}</p>{/if}
  {#if read?.wholeFile}
    <div class="git-conflict-whole-file">
      <p class="git-conflict-problem" role="status">{read.explanation}</p>
      <div class="git-conflict-whole-actions">
        <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={() => resolveWhole("current")}>{m.gitconflictworkspace_use_side({ label: currentLabel })}</button>
        <button type="button" class="btn btn-sm lp-control-tonal-brand" disabled={busy} onclick={() => resolveWhole("incoming")}>{m.gitconflictworkspace_use_side({ label: incomingLabel })}</button>
      </div>
    </div>
  {:else}
    <div class="git-conflict-host" bind:this={host}></div>
  {/if}
</div>

<style>
  .git-conflict-workspace { display: grid; grid-template-rows: auto auto minmax(0, 1fr); min-height: 0; height: 100%; }
  .git-conflict-header { display: flex; align-items: center; gap: calc(var(--spacing) * 2); min-width: 0; padding: calc(var(--spacing) * 2); border-bottom: 1px solid var(--color-border); }
  .git-conflict-path { flex: 1; min-width: 0; margin: 0; overflow: hidden; font-size: var(--text-sm); font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
  .git-conflict-count { margin: 0; font-size: var(--text-sm); white-space: nowrap; }
  .git-conflict-problem { margin: 0; padding: calc(var(--spacing) * 2); color: var(--color-error); }
  .git-conflict-host { min-height: 0; overflow: hidden; }
  .git-conflict-whole-file { min-height: 0; overflow: auto; padding: calc(var(--spacing) * 2); }
  .git-conflict-whole-actions { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 2); }
  .git-conflict-host :global(.cm-editor) { height: 100%; }
  .git-conflict-host :global(.cm-scroller) { overflow: auto; }
  .git-conflict-host :global(.git-conflict-bar) { display: flex; flex-wrap: wrap; gap: calc(var(--spacing) * 2); padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2); }
  .git-conflict-host :global(.git-conflict-marker) { background-color: color-mix(in srgb, currentColor 8%, transparent); opacity: .8; }
  .git-conflict-host :global(.git-conflict-current) { background-color: var(--color-error-bg); }
  .git-conflict-host :global(.git-conflict-incoming) { background-color: var(--color-success-bg); }
</style>
