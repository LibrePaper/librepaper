import { escapeNativeText } from "../prosemirror-shared/native.js";
import { markupGroupEnd } from "./typst-content-calls.js";

// Literal angles only. The body bracket must touch the call, as Typst requires.
const rotateOpen = /^(#?)rotate\(\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|rad|turn))(?:\s*,\s*reflow:\s*(true|false))?\s*\)\[/;

// CSS transforms do not participate in table sizing. Use vertical writing for a
// quarter turn so the header row reserves the rotated label's actual height.
export function typstRotatePresentation(angle, reflow) {
  if (reflow !== true) return null;
  const match = /^([-+]?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|turn)$/.exec(angle || "");
  if (!match) return null;
  const value = Number(match[1]);
  const degrees = match[2] === "deg" ? value : match[2] === "turn" ? value * 360 : value * 180 / Math.PI;
  const normalized = ((degrees % 360) + 360) % 360;
  const quarter = Math.abs(normalized - 90) < 1e-8;
  const threeQuarter = Math.abs(normalized - 270) < 1e-8;
  return quarter || threeQuarter ? { vertical: true, reverse: threeQuarter } : null;
}

/**
 * A Typst table cell that is exactly one rotated label: `rotate(angle)[label]` in
 * code mode (`code`), or `#rotate(angle)[label]` inside a bracket cell. The call is
 * the paragraph's hidden leading and trailing source, so the label edits like the
 * content of any plain cell: it can be empty, and its escapes are ordinary atoms.
 * Returns the cell attributes and the paragraph mapping, or null for anything else.
 */
export function typstRotatedLabel(content, code, parseInline, format) {
  const lead = /^\s*/.exec(content)[0];
  const core = content.slice(lead.length).trimEnd();
  const open = rotateOpen.exec(core);
  if (!open || Boolean(open[1]) === code || markupGroupEnd(core, open[0].length - 1) !== core.length) return null;
  const body = core.slice(open[0].length, -1);
  if (/[\r\n]/.test(body)) return null;
  const before = /^[ \t]*/.exec(body)[0];
  const text = body.slice(before.length).replace(/[ \t]+$/, "");
  const leading = lead + open[0] + before;
  return {
    attrs: { rotate: open[2], rotateReflow: open[3] === undefined ? null : open[3] === "true" },
    mapping: { leading, trailing: content.slice(leading.length + text.length), text, content: parseInline(text, format) },
  };
}

// The planner keeps these wrappers when their text is deleted; it removes plain formatting such as bold.
const keptWrapper = /^(?:text_style|box|enquote|typst_\w+)$/;

/**
 * Markup typed into a styled part of a rotated label, or an emptied wrapper that stays in
 * the source, changes how many positions the label has once its source is parsed again.
 */
export function changesTypstRotatedLabel(step, doc) {
  if (!step.slice || !Number.isInteger(step.from)) return false;
  const $from = doc.resolve(step.from);
  if (!$from.parent.inlineContent || !$from.node(-1).attrs.rotate) return false;
  const marked = node => node.isText && node.marks.length > 0;
  let changed = false;
  step.slice.content.forEach(node => {
    if (marked(node) && escapeNativeText(node.text, "typst") !== node.text) changed = true;
  });
  doc.nodesBetween(step.from, step.to, (node, pos) => {
    if (marked(node) && node.marks.some(mark => keptWrapper.test(mark.type.name)) && step.from <= pos && pos + node.nodeSize <= step.to) changed = true;
  });
  return changed;
}
