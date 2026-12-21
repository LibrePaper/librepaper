import { orgSyntax } from "../org-language/syntax.js";
import { authoredBody, htmlElements } from "./html-elements.js";
import { cycle } from "../tasks/edit.js";
import { STATE_OF, TASK_LINE } from "../tasks/grammar.js";
import { m } from "../paraglide/messages.js";

const boxPrefix = /^\[([ xX/-])\][ \t]*/;
const latexTask = /^[ \t]*\\item(?:\{\})?[ \t]+\[([ xX/-])\](?=[ \t]|$)/;
const labels = {
  todo: m.syntax_state_todo, doing: m.syntax_state_doing,
  done: m.syntax_state_done, cancelled: m.syntax_state_cancelled,
};
const glyphs = { todo: "☐", doing: "◩", done: "☑", cancelled: "☒" };

// The anchor is an already validated literal in this list item, in UTF-16.
export function sourceTask(source, anchor, latex, renderedPrefix) {
  const start = Math.max(source.lastIndexOf("\n", anchor - 1), source.lastIndexOf("\r", anchor - 1)) + 1;
  const match = (latex ? latexTask : TASK_LINE).exec(source.slice(start));
  if (!match) return null;
  const end = start + match[0].length;
  if (renderedPrefix ? anchor !== end - 3 || renderedPrefix[1] !== match[latex ? 1 : 2]
    : anchor < end || !/^[ \t]*$/.test(source.slice(end, anchor))) return null;
  return { boxAt: end - 2, box: source[end - 2] };
}

// The Org tree owns the checkbox even when the first literal is inside
// emphasis, or the bullet uses an alphabetic counter.
function orgTask(source, anchor) {
  let node = orgSyntax()?.parse(source).resolveInner(anchor, 1);
  while (node && node.name !== "ListItem") node = node.parent;
  const box = node?.getChild("Checkbox");
  if (!box || box.to > anchor || box.to !== box.from + 3 || !STATE_OF[source[box.from + 1]]) return null;
  return { boxAt: box.from + 1, box: source[box.from + 1] };
}

function authoredInput(source, node, element) {
  if (!node) return null;
  const loc = node.sourceCodeLocation;
  if (!loc?.startTag || node.attrs.find(attr => attr.name === "type")?.value.toLowerCase() !== "checkbox" ||
      node.attrs.some(attr => attr.name === "disabled") ||
      node.attrs.some(attr => attr.name === "checked") !== element.checked) return null;
  const checked = loc.attrs?.checked;
  if (checked) {
    // Remove only a uniquely parsed attribute. A duplicate would silently
    // keep the control checked after removing the first occurrence.
    const from = source[checked.startOffset - 1] === " " ? checked.startOffset - 1 : checked.startOffset;
    const remainder = source.slice(loc.startOffset, from) + source.slice(checked.endOffset, loc.endOffset);
    const body = authoredBody(remainder);
    const input = body && "childNodes" in body ? body.childNodes[0] : null;
    if (!input || !("tagName" in input) || input.tagName !== "input" ||
        input.attrs.some(attr => attr.name === "checked")) return null;
    return { from, to: checked.endOffset, insert: "" };
  }
  const tag = source.slice(loc.startOffset, loc.endOffset);
  if (!/^<input(?=[ \t\r\n\f/>])/i.test(tag) || !tag.endsWith(">")) return null;
  const slash = loc.endOffset - 2;
  // A slash covered by an unquoted attribute belongs to its value.
  const selfClosing = source[slash] === "/" &&
    !Object.values(loc.attrs ?? {}).some(attr => attr.endOffset > slash);
  const from = loc.endOffset - (selfClosing ? 2 : 1);
  return { from, to: from, insert: " checked" };
}

export function taskProjection(project, runs, locateHtml = htmlElements(project.texts[project.active || project.main])) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const html = /\.html?$/i.test(file) && file === project.main;
  const latex = /\.tex$/i.test(file);
  const org = /\.org$/i.test(file);
  const quarto = /\.qmd$/i.test(file);
  const literal = latex || /\.(?:typ|md|markdown|qmd)$/i.test(file);
  const hidden = new WeakMap();
  function describe(item) {
    const first = item.firstElementChild;
    const element = [item, first].filter(Boolean).flatMap(parent => [...parent.children])
      .find(child => child.matches('input[type="checkbox" i]:not([hidden])') && child.closest("li") === item);
    const prefix = [];
    let text = "";
    function visit(node) {
      if (text.length >= 4) return;
      if (node.nodeType === 3) {
        if (!text && !node.data.trim()) return;
        prefix.push(node);
        text += node.data;
      } else if (node.nodeType === 1 && !node.matches("ul,ol,.ltx_tag_item,input,script,style,[hidden],[inert],[aria-hidden=true]")) {
        for (const child of node.childNodes) visit(child);
      }
    }
    visit(item);
    if (element && html) {
      const edit = authoredInput(source, locateHtml(element), element);
      return { state: element.checked ? "done" : "todo", target: edit && {
        ...edit, file, expected: source.slice(edit.from, edit.to),
      } };
    }
    const marker = !element && literal ? boxPrefix.exec(text) : null;
    // Q2 renders the contents of bracketed spans, so its unsupported task
    // states can appear as a leading slash or hyphen without brackets.
    const q2Marker = quarto && !element && !marker ? /^([/-])(?=[ \t]|$)[ \t]*/.exec(text) : null;
    if (!element && !marker && !q2Marker) return null;
    let target = null, renderedOffset = 0;
    for (const node of prefix) {
      for (const run of runs.get(node) ?? []) {
        if (!run.editable || run.file !== file || marker && (node !== prefix[0] || run.start !== 0)) continue;
        const offset = renderedOffset + run.start;
        const task = org ? orgTask(source, run.from) :
          q2Marker && offset < q2Marker[0].length
            ? offset === 0 && sourceTask(source, run.from - 1, false, q2Marker)
            : sourceTask(source, run.from, latex, marker);
        if (q2Marker && task?.box !== q2Marker[1]) continue;
        if (task && (!element || (STATE_OF[task.box] === "done") === element.checked)) {
          target = { file, from: task.boxAt - 1, to: task.boxAt + 2, box: task.box };
          break;
        }
      }
      if (target) break;
      renderedOffset += node.length;
    }
    if ((marker || q2Marker) && !target) return null;
    let remaining = (marker ?? q2Marker)?.[0].length ?? 0;
    for (const node of prefix) {
      if (!remaining) break;
      const skip = Math.min(node.length, remaining);
      hidden.set(node, skip);
      remaining -= skip;
    }
    if (quarto && target) return { state: STATE_OF[target.box], target };
    if (org && target) return { state: target.box === "-" ? "doing" : STATE_OF[target.box], target };
    return { state: marker ? STATE_OF[marker[1]] : element.checked ? "done" : "todo", target };
  }
  return { describe, hidden };
}

export function taskEdit(source, target) {
  if (target.box != null) {
    const { from, to, box } = target;
    if (source.slice(from, to) !== `[${box}]`) return null;
    if (/\.qmd$/i.test(target.file)) return { ...cycle({ boxAt: from + 1, box })[0], expected: box };
    return { from: from + 1, to: to - 1, expected: box, insert: STATE_OF[box] === "done" ? " " : /\.org$/i.test(target.file) ? "X" : "x" };
  }
  const { from, to, insert, expected } = target;
  return source.slice(from, to) === expected ? { from, to, insert, expected } : null;
}

/** @returns {import("prosemirror-model").DOMOutputSpec} */
export function taskItem({ taskState, taskTarget }) {
  if (!taskState) return ["li", 0];
  return ["li", { style: "list-style: none; position: relative" },
    ["button", {
      type: "button", class: "pmv2-task-box", contenteditable: "false",
      style: "inset-inline-start: -1.5em; inline-size: 1em",
      role: "checkbox", "aria-label": labels[taskState](),
      "aria-checked": taskState === "doing" ? "mixed" : String(taskState === "done"),
      "data-task-state": taskState,
      "data-compiler-task": taskTarget, disabled: taskTarget == null ? "" : null,
    }, glyphs[taskState]], ["div", 0]];
}
