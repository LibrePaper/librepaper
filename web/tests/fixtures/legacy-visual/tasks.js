import { Decoration, DecorationSet } from "prosemirror-view";
import { m } from "../../../src/lib/paraglide/messages.js";
import { STATE_OF } from "../../../src/lib/tasks/grammar.js";
import { cycle } from "../../../src/lib/tasks/edit.js";

const labels = {
  todo: m.syntax_state_todo,
  doing: m.syntax_state_doing,
  done: m.syntax_state_done,
  cancelled: m.syntax_state_cancelled,
};
const glyphs = { todo: "☐", doing: "◩", done: "☑", cancelled: "☒" };

export function planTaskCycle(source, task) {
  const { boxAt, box } = task;
  if (source.slice(boxAt - 1, boxAt + 2) !== `[${box}]`) return null;
  const change = task.format === "org"
    ? { from: boxAt, to: boxAt + 1, insert: STATE_OF[box] === "done" ? " " : "X" }
    : cycle(task)[0];
  return {
    source: source.slice(0, change.from) + change.insert + source.slice(change.to),
    changes: [{ ...change, expected: box }],
  };
}

/** A widget contributes no text or positions to the editable document. */
export function taskDecorations(doc, tasks, activate) {
  if (!tasks.length) return DecorationSet.empty;
  return DecorationSet.create(doc, tasks.map(task => Decoration.widget(task.pos, view => {
    const state = task.format === "org" && task.box === "-" ? "doing" : STATE_OF[task.box];
    const button = view.dom.ownerDocument.createElement("button");
    button.type = "button";
    button.className = "pmv2-task-box";
    button.dataset.taskBox = String(task.boxAt);
    button.dataset.taskState = state;
    button.setAttribute("aria-label", labels[state]());
    button.textContent = glyphs[state];
    button.addEventListener("click", () => {
      const focused = button.ownerDocument.activeElement === button;
      if (activate(task) && focused) {
        const next = view.dom.querySelector(`[data-task-box="${task.boxAt}"]`);
        if (next instanceof HTMLButtonElement) next.focus({ preventScroll: true });
      }
    });
    return button;
  }, { key: `task:${task.boxAt}:${task.box}`, side: -1, stopEvent: () => true })));
}
