import { parse } from "parse5";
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

function authoredBody(source) {
  return parse(source, { sourceCodeLocationInfo: true }).childNodes
    .find(node => "tagName" in node)?.childNodes
    .filter(node => "tagName" in node).find(node => node.tagName === "body");
}

/** @param {ReturnType<typeof authoredBody>} root */
function authoredInput(source, root, element) {
  const path = [];
  for (let node = element; node !== element.ownerDocument.body; node = node.parentNode) {
    if (!node.parentNode) return null;
    path.push(node);
  }
  /** @type {import("parse5").DefaultTreeAdapterTypes.ChildNode | undefined} */
  let node = root;
  for (const child of path.reverse()) {
    const index = Array.prototype.indexOf.call(child.parentNode.childNodes, child);
    node = node && "childNodes" in node ? node.childNodes[index] : undefined;
    if (!node || !("tagName" in node) || node.tagName !== child.localName || node.namespaceURI !== child.namespaceURI) return null;
  }
  if (!node || !("tagName" in node)) return null;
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
    const input = authoredBody(remainder)?.childNodes[0];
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

export function taskProjection(project, runs) {
  const file = project.active || project.main;
  const source = project.texts[file];
  const html = /\.html?$/i.test(file) && file === project.main;
  const latex = /\.tex$/i.test(file);
  const literal = latex || /\.(?:typ|md|markdown)$/i.test(file);
  let root;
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
      root ??= authoredBody(source);
      const edit = authoredInput(source, root, element);
      return { state: element.checked ? "done" : "todo", target: edit && {
        ...edit, file, expected: source.slice(edit.from, edit.to),
      } };
    }
    const marker = !element && literal ? boxPrefix.exec(text) : null;
    if (!element && !marker) return null;
    let target = null;
    for (const node of prefix) {
      for (const run of runs.get(node) ?? []) {
        if (!run.editable || run.file !== file || marker && (node !== prefix[0] || run.start !== 0)) continue;
        const task = sourceTask(source, run.from, latex, marker);
        if (task && (!element || (STATE_OF[task.box] === "done") === element.checked)) {
          target = { file, from: task.boxAt - 1, to: task.boxAt + 2, box: task.box };
          break;
        }
      }
      if (target) break;
    }
    if (marker && !target) return null;
    let remaining = marker?.[0].length ?? 0;
    for (const node of prefix) {
      if (!remaining) break;
      const skip = Math.min(node.length, remaining);
      hidden.set(node, skip);
      remaining -= skip;
    }
    return { state: marker ? STATE_OF[marker[1]] : element.checked ? "done" : "todo", target };
  }
  return { describe, hidden };
}

export function taskEdit(source, target) {
  if (target.box != null) {
    const { from, to, box } = target;
    if (source.slice(from, to) !== `[${box}]`) return null;
    return { from: from + 1, to: to - 1, expected: box, insert: STATE_OF[box] === "done" ? " " : "x" };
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
