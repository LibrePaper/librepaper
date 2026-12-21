import { keydownHandler } from "prosemirror-keymap";
import { TextSelection } from "prosemirror-state";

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
    "Mod-Home": edge(1), "Mod-End": edge(-1),
    Tab: (state, dispatch) => moveCell(1)(state, dispatch) || command("indent"),
    "Shift-Tab": (state, dispatch) => moveCell(-1)(state, dispatch) || command("outdent"),
  });
}
