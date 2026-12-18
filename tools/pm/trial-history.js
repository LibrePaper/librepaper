import { applySourceChanges } from "../../web/src/lib/prosemirror-shared/native.js";

/** Small source-authoritative host for the standalone trial, not shared-session history. */
export function createTrialHistory(source, limit = 50) {
  let current = source, selection = { anchor: 0, head: 0 }, last = null;
  const done = [], undone = [];
  const copy = value => ({ ...value });
  return {
    get source() { return current; },
    selection(value) {
      if (!value || !Number.isInteger(value.anchor) || !Number.isInteger(value.head)) return;
      if (last && (value.anchor !== selection.anchor || value.head !== selection.head)) last = null;
      selection = copy(value);
      if (done.length && done.at(-1).after === current) done.at(-1).afterSelection = copy(value);
    },
    commit(plan, now = Date.now()) {
      if (!this.canCommit(plan)) return false;
      if (plan.source === current) return true;
      const change = plan.changes.length === 1 ? plan.changes[0] : null;
      const typing = change && !plan.isolateUndo &&
        ((!change.expected && /^[A-Za-z0-9 ,.!?]+$/.test(change.insert)) || (!change.insert && /^[A-Za-z0-9 ,.!?]+$/.test(change.expected)));
      const direction = change?.insert ? "insert" : "delete";
      const adjacent = last && direction === last.direction && (direction === "insert" ? change?.from === last.end : change?.to === last.start);
      const grouped = typing && adjacent && now - last.at < 500 && done.length && !undone.length;
      const end = change ? change.from + change.insert.length : selection.head;
      const afterSelection = { anchor: end, head: end };
      if (grouped) Object.assign(done.at(-1), { after: plan.source, afterSelection });
      else done.push({ before: current, after: plan.source, beforeSelection: copy(selection), afterSelection });
      while (done.length > limit) done.shift();
      undone.length = 0;
      current = plan.source;
      selection = afterSelection;
      last = typing ? { at: now, direction, start: change.from, end } : null;
      return true;
    },
    canCommit(plan) {
      return Boolean(plan && plan.baseSource === current && typeof plan.source === "string" && Array.isArray(plan.changes) && applySourceChanges(current, plan.changes) === plan.source);
    },
    peek(direction) {
      const item = (direction === "undo" ? done : undone).at(-1);
      if (!item || current !== (direction === "undo" ? item.after : item.before)) return null;
      return { source: direction === "undo" ? item.before : item.after,
        selection: copy(direction === "undo" ? item.beforeSelection : item.afterSelection) };
    },
    move(direction) {
      const from = direction === "undo" ? done : undone;
      const to = direction === "undo" ? undone : done;
      const item = from.at(-1);
      if (!item || current !== (direction === "undo" ? item.after : item.before)) return null;
      from.pop(); to.push(item); last = null;
      current = direction === "undo" ? item.before : item.after;
      selection = copy(direction === "undo" ? item.beforeSelection : item.afterSelection);
      return { source: current, selection: copy(selection) };
    },
  };
}
