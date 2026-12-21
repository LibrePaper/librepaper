import { keydownHandler } from "prosemirror-keymap";
import { Plugin, TextSelection, Selection } from "prosemirror-state";
import { snap } from "../prosemirror-shared/graphemes.js";

// Cells may contain several source runs and locked drawings. Land on the
// first writable run of the next cell, staying inside the current table.
function moveCell(direction) {
  return (state, dispatch) => {
    const { doc, selection: { $head } } = state;
    let depth = $head.depth;
    while (depth && $head.node(depth).type.name !== "table") depth--;
    if (!depth || $head.depth < depth + 2) return false;
    const current = $head.before(depth + 2);
    const start = direction > 0 ? $head.after(depth + 2) : $head.start(depth);
    const end = direction > 0 ? $head.end(depth) : current;
    let target = null, cell = null;
    doc.nodesBetween(start, end, (node, pos) => {
      if (direction > 0 && target != null) return false;
      if (!node.isText || !node.marks.some(mark => mark.type.name === "run")) return;
      const owner = doc.resolve(pos).before(depth + 2);
      if (owner !== cell) { target = pos; cell = owner; }
    });
    if (target == null) return false;
    dispatch(state.tr.setSelection(TextSelection.create(doc, target)).scrollIntoView());
    return true;
  };
}

function edge(direction) {
  return ({ doc, tr }, dispatch) => {
    const selection = TextSelection.findFrom(doc.resolve(direction > 0 ? 0 : doc.content.size), direction, true);
    if (!selection) return false;
    dispatch(tr.setSelection(selection).scrollIntoView());
    return true;
  };
}

export function visualShortcuts(command, onSearch) {
  return keydownHandler({
    "Mod-b": () => { command("bold"); return true; },
    "Mod-i": () => { command("italic"); return true; },
    "Mod-Shift-7": () => { command("ordered"); return true; },
    "Mod-Shift-8": () => { command("bullet"); return true; },
    "Mod-Alt-1": () => { command("h1"); return true; },
    "Mod-Alt-2": () => { command("h2"); return true; },
    "Mod-Alt-3": () => { command("h3"); return true; },
    "Mod-Alt-4": () => { command("h4"); return true; },
    "Mod-Alt-5": () => { command("h5"); return true; },
    "Mod-Alt-6": () => { command("h6"); return true; },
    "Mod-f": () => { if (!onSearch) return false; onSearch(); return true; },
    "Mod-Alt-f": () => { if (!onSearch) return false; onSearch(true); return true; },
    "Mod-Home": edge(1), "Mod-End": edge(-1),
    Tab: (state, dispatch) => moveCell(1)(state, dispatch) || command("indent"),
    "Shift-Tab": (state, dispatch) => moveCell(-1)(state, dispatch) || command("outdent"),
  });
}

// Emacs-style movement is deliberately a small keymap over ProseMirror's
// verified surface. Deletions go through the host edit callback, never through
// an unguarded transaction.
export function visualEmacs({ edit, onUndo }) {
  const move = (view, pos) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)).scrollIntoView());
    return true;
  };
  const lineEdge = (view, end) => {
    const { $head } = view.state.selection;
    return move(view, end ? $head.end() : $head.start());
  };
  const handle = (view, event) => {
    if (!event.ctrlKey || event.isComposing || view.composing || event.metaKey || event.altKey ||
        event.shiftKey && !(event.ctrlKey && event.key === "_")) return false;
    const key = event.key.toLowerCase(), selection = view.state.selection, head = selection.$head;
    if (!head?.parent?.isTextblock || head.depth < 1 || !selection.empty) return false;
    const local = head.parentOffset;
    const text = head.parent.textBetween(0, head.parent.content.size, "", "\ufffc");
    const boundary = (direction, amount = 1) => {
      let offset = local;
      for (let i = 0; i < amount; i++) offset = snap(text, Math.max(0, Math.min(text.length, offset + direction)), direction < 0 ? -1 : 1);
      return head.start() + offset;
    };
    const changed = (from, to, value = "") => edit?.(from, to, value) === true;
    let handled = true;
    if (event.ctrlKey && key === "f") move(view, boundary(1));
    else if (event.ctrlKey && key === "b") move(view, boundary(-1));
    else if (event.ctrlKey && key === "a") lineEdge(view, false);
    else if (event.ctrlKey && key === "e") lineEdge(view, true);
    else if (event.ctrlKey && key === "n") {
      const next = Selection.findFrom(view.state.doc.resolve(head.after()), 1, true);
      if (next?.$head?.parent?.isTextblock) view.dispatch(view.state.tr.setSelection(next).scrollIntoView());
    } else if (event.ctrlKey && key === "p") {
      const previous = Selection.findFrom(view.state.doc.resolve(head.before()), -1, true);
      if (previous?.$head?.parent?.isTextblock) view.dispatch(view.state.tr.setSelection(previous).scrollIntoView());
    } else if (event.ctrlKey && key === "h") {
      if (local > 0) changed(boundary(-1), head.pos);
    } else if (event.ctrlKey && key === "d") {
      if (local < text.length) changed(head.pos, boundary(1));
    } else if (event.ctrlKey && key === "k") {
      if (head.pos < head.end()) changed(head.pos, head.end());
    } else if (event.ctrlKey && key === "z") onUndo?.();
    else if (event.ctrlKey && key === "_") onUndo?.();
    else handled = false;
    if (handled) event.preventDefault();
    return handled;
  };
  return new Plugin({ props: { handleKeyDown: handle } });
}
