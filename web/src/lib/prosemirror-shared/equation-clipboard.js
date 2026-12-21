import { NodeSelection } from "prosemirror-state";

// A native block is reusable only in the editor that copied it. Never accept
// arbitrary clipboard text as source syntax, even if it looks like math.
export function equationClipboard() {
  const mime = "application/x-librepaper-equation";
  let saved;
  return {
    write(event, text, format) {
      const data = event.clipboardData;
      if (!data || !text) return false;
      const token = crypto.randomUUID();
      data.setData("text/plain", text);
      data.setData(mime, token);
      if (data.getData(mime) !== token || data.getData("text/plain") !== text) return false;
      event.preventDefault();
      saved = { text, format, token };
      return true;
    },
    read(data, format) {
      return saved && data && saved.format === format && data.getData(mime) === saved.token &&
        data.getData("text/plain").replace(/\r\n/g, "\n") === saved.text.replace(/\r\n/g, "\n") ? saved.text : null;
    },
  };
}

const display = '[data-rich="block"][data-equation][data-jump],.pmv2-rendered-display';

// Normalizing a DOM range around a single drawing as a TextSelection
// collapses it to the preceding text before the clipboard event fires.
export function equationSelection(view, anchor, head) {
  const from = Math.min(anchor.pos, head.pos);
  if (Math.abs(anchor.pos - head.pos) !== 1) return null;
  const node = view.state.doc.nodeAt(from);
  if (!node?.isBlock || !node.isAtom) return null;
  const dom = view.nodeDOM(from);
  return dom instanceof Element && dom.matches(display) ? NodeSelection.create(view.state.doc, from) : null;
}

export function selectedEquation(view, selector) {
  const selected = view.state.selection;
  if (selected instanceof NodeSelection) {
    const el = view.nodeDOM(selected.from);
    if (el instanceof Element && el.matches(selector)) return el;
  }
  const selection = view.dom.ownerDocument.getSelection();
  if (selection?.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const parent = range.startContainer;
  if (!view.dom.contains(parent) || parent !== range.endContainer ||
      range.startOffset + 1 !== range.endOffset) return null;
  const el = parent.childNodes[range.startOffset];
  return el?.nodeType === 1 && el.matches(selector) ? el : null;
}

export function equationPaste(source, at, insert, html) {
  if (!insert || !Number.isInteger(at) || at < 0 || at > source.length) return null;
  if (html) {
    if (at < 3 || source.slice(at - 3, at + 4) !== "<p></p>") return null;
    return { from: at - 3, to: at + 4, expected: "<p></p>", insert };
  }
  if ((at && source[at - 1] !== "\n") || (at < source.length && !/[\r\n]/.test(source[at]))) return null;
  return { from: at, to: at, expected: "", insert };
}
