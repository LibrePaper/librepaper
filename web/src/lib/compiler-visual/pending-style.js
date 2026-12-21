import { styleDelimiter } from "../prosemirror-shared/styles.js";
import { parseDocument } from "../prosemirror-v2/parse.js";
import { planTypingStyle } from "../prosemirror-v2/typing-style.js";

const commands = { bold: "strong", italic: "em", superscript: "sup", subscript: "sub" };
const names = { strong: "strong", em: "em", sup: "superscript", sub: "subscript" };

export function toggleTyping(view, command) {
  const tag = commands[command];
  const { selection, storedMarks, schema, tr } = view.state;
  if (!tag || !selection.empty) return false;
  let marks = storedMarks ?? selection.$head.marks();
  if (marks.some(mark => mark.type.name === "code")) return false;
  const type = schema.marks[tag];
  if (type.isInSet(marks)) marks = type.removeFromSet(marks);
  else {
    if (tag === "sup" || tag === "sub")
      marks = schema.marks[tag === "sup" ? "sub" : "sup"].removeFromSet(marks);
    marks = type.create().addToSet(marks);
  }
  view.dispatch(tr.setStoredMarks(marks));
  view.focus();
  return true;
}

// Accept only one native insertion around literal text. The surface can
// keep typing locally inside it while the compiler confirms the new run.
export function typingEnvelope(format, source, at, text, run, marks) {
  if (!marks || !text.trim() || run.inlineCode) return null;
  const tags = set => set.map(mark => mark.type.name).filter(tag => names[tag]);
  const before = tags(run.marks), after = tags(marks);
  const added = after.filter(tag => !before.includes(tag));
  const removed = before.filter(tag => !after.includes(tag));
  if (!added.length && !removed.length) return null;

  if (format === "html" || (format === "markdown" && [...added, ...removed].every(t => t === "sup" || t === "sub"))) {
    const exit = removed.reverse().map(tag => "</" + tag + ">").join("");
    if (exit && (run.to !== at || !source.startsWith(exit, at))) return null;
    const open = added.map(tag => "<" + tag + ">").join("");
    const close = added.reverse().map(tag => "</" + tag + ">").join("");
    return { start: at + exit.length, insert: open + text + close, prefix: open.length };
  }
  if (run.from === run.to && !removed.length) {
    const delimiters = added.map(tag => styleDelimiter(format, names[tag]));
    if (delimiters.some(pair => !pair)) return null;
    const open = delimiters.map(pair => pair[0]).join("");
    const close = delimiters.reverse().map(pair => pair[1]).join("");
    return { start: at, insert: open + text + close, prefix: open.length };
  }
  const snapshot = parseDocument(source, format, { caret: at });
  const field = snapshot.fields.find(f => f.from <= at && f.to >= at &&
    f.marks.length === before.length && before.every(tag => f.marks.includes(names[tag])));
  if (!field) return null;
  const plan = planTypingStyle(snapshot, field, at, text, after.map(tag => names[tag]));
  if (plan?.changes.length !== 1) return null;
  const { from, to, insert } = plan.changes[0];
  const prefix = plan.caret - from - text.length;
  if (from !== to || prefix < 0 || !insert.startsWith(text, prefix) ||
      (from !== at && !(from > at && at === run.to))) return null;
  return { start: from, insert, prefix };
}
