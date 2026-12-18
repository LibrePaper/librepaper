import { splitListItem } from "prosemirror-schema-list";
import { TextSelection } from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";
import { optionalLabelEnd } from "../prosemirror-shared/advanced.js";
import { balancedGroupEnd } from "../prosemirror-shared/inline-scanner.js";

const balanced = text => optionalLabelEnd(`[${text}]`, 0) === text.length + 2 &&
  balancedGroupEnd(`{${text}}`, 0, "{", "}") === text.length + 2;

/**
 * Enter inside an \item label. A plain split would leave the label's tail and
 * the body as two paragraphs that the source cannot keep apart. Join them with
 * one space here, so that the live item is what the new source parses to.
 */
function splitLatexItemLabel(state, dispatch) {
  const { $from, $to } = state.selection;
  if ($from.depth < 3 || !$from.sameParent($to)) return false;
  const item = $from.node(-1), label = $from.parent;
  if (!item.attrs.hasLabel || $from.index(-1) !== 0 || item.childCount < 2) return false;
  const body = item.child(1);
  if (body.type !== label.type) return false;

  const tail = label.content.cut($to.parentOffset);
  let trailing = body.attrs.trailing;
  if (tail.size && !body.content.size && item.childCount > 2) {
    // A nested list or another environment stays on its own line.
    const next = item.child(2).attrs;
    if (!/^\s*\\begin\b/.test(next.raw ?? next.value ?? "")) return true;
    trailing = /\r?\n[ \t]*$/.exec(item.attrs.marker)?.[0] || (item.attrs.raw?.includes("\r\n") ? "\r\n" : "\n");
  }
  // Leave the item alone when a group in the label would be cut in two, or the
  // body starts with a hidden command such as \noindent.
  if (!balanced(label.textBetween(0, $from.parentOffset)) ||
      !balanced(label.textBetween($to.parentOffset, label.content.size)) || /\S/.test(body.attrs.leading || "")) return true;
  if (!dispatch) return true;

  const spaced = /\s$/.test(tail.lastChild?.text || "") || /^\s/.test(body.firstChild?.text || "");
  const text = tail.size && body.content.size && !spaced ? tail.append(label.type.create(null, state.schema.text(" ")).content) : tail;
  const halves = $from.node(-2).type.create(null, [
    item.type.create(null, [label.type.create(), label.type.create()]),
    item.type.create({ format: "latex", hasLabel: false }, [
      label.type.create({ ...body.attrs, raw: null, original: null, leading: "", trailing }, text),
    ]),
  ]);
  const slice = halves.slice(2, halves.content.size - 2);
  const tr = state.tr.step(new ReplaceStep($from.pos, $from.after() + 1, slice));
  // Past the label, the empty body and both item boundaries.
  dispatch(tr.setSelection(TextSelection.create(tr.doc, $from.pos + 6)).scrollIntoView());
  return true;
}

/**
 * Split a list item at the caret, as Enter does. The type goes in an array since
 * splitListItem tests a single one with instanceof, which fails across packages.
 */
export const splitItem = itemType => (state, dispatch, view) =>
  splitLatexItemLabel(state, dispatch) || splitListItem([itemType])(state, dispatch, view);
