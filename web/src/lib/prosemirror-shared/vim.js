import { snap } from "./graphemes.js";
import { snapCaret, graphemeSegments } from "./caret-boundary.js";
import { Plugin, NodeSelection, Selection, TextSelection } from "prosemirror-state";

const isComposing = (view, event) => Boolean(event.isComposing || event.keyCode === 229 || view.composing);
const isWord = value => /[\p{L}\p{N}_]/u.test(value || "");
const safeCall = (fn, ...args) => { try { fn?.(...args); } catch { /* UI callbacks must not break key handling. */ } };

function textMap(doc) {
  const chars = [];
  const positions = [];
  let pendingText = "", pendingPos = 0;
  const flush = () => {
    if (/^[\x00-\x7f]*$/.test(pendingText)) {
      for (let i = 0; i < pendingText.length; i++) { chars.push(pendingText[i]); positions.push(pendingPos + i); }
    } else {
      // Only this contiguous text run is segmented; retain strings/positions,
      // never Intl's per-segment objects for the whole book.
      const parts = graphemeSegments(pendingText);
      for (const part of parts) { chars.push(part.segment); positions.push(pendingPos + part.index); }
    }
    pendingText = "";
  };
  const append = (value, pos) => {
    if (pendingText && pendingPos + pendingText.length !== pos) flush();
    if (!pendingText) pendingPos = pos;
    pendingText += value;
  };
  const walk = (node, pos, root = false) => {
    if (node.isText) { append(node.text, pos); return; }
    if (node.isAtom) { flush(); chars.push("\ufffc"); positions.push(pos); return; }
    let childPos = pos + (root ? 0 : 1);
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (i && child.isBlock) {
        flush();
        chars.push("\n");
        positions.push(childPos);
      }
      walk(child, childPos);
      childPos += child.nodeSize;
    }
    if (node.isBlock) flush();
  };
  walk(doc, 0, true);
  flush();
  return { text: chars, positions };
}
function wordTarget(doc, pos, direction, flat) {
  const { text, positions } = flat;
  const word = index => isWord(text[index]);
  if (!text.length) return null;
  let i = positions.findIndex(at => at >= pos);
  if (i < 0) i = text.length - 1;
  if (direction > 0) {
    if (word(i)) while (i < text.length && word(i)) i++;
    while (i < text.length && !word(i)) i++;
  } else {
    if (i === text.length || positions[i] >= pos) i--;
    while (i >= 0 && !word(i)) i--;
    while (i > 0 && word(i - 1)) i--;
  }
  return i >= 0 && i < positions.length ? positions[i] : direction > 0 ? doc.content.size - 1 : 0;
}
function textSelectionAt(doc, pos, bias = 1) {
  const bounded = snapCaret(doc, Math.max(0, Math.min(pos, doc.content.size)), bias);
  try { return Selection.near(doc.resolve(bounded), bias); }
  catch { return Selection.atStart(doc); }
}
function blockRect(view, pos, bias) {
  try { return view.coordsAtPos(pos, bias); }
  catch { return null; }
}
function rowHeight(view) {
  const style = getComputedStyle(view.dom);
  const line = Number.parseFloat(style.lineHeight);
  if (Number.isFinite(line) && line > 0) return line;
  const font = Number.parseFloat(style.fontSize);
  return Number.isFinite(font) && font > 0 ? font * 1.4 : 20;
}
function atomSelectionAt(doc, pos, direction) {
  try {
    const $pos = doc.resolve(pos);
    const after = $pos.nodeAfter;
    if (after?.isAtom && after.isBlock) return NodeSelection.create(doc, pos);
    const before = $pos.nodeBefore;
    if (before?.isAtom && before.isBlock) return NodeSelection.create(doc, pos - before.nodeSize);
  } catch { /* A stale coordinate is handled by Selection.near below. */ }
  return textSelectionAt(doc, pos, direction);
}
function visibleRowTarget(view, direction, horizontal = null) {
  const { state } = view;
  const selection = state.selection;
  let pos = selection.head;
  let coords;
  if (selection instanceof NodeSelection) {
    pos = direction > 0 ? selection.to : selection.from;
    coords = blockRect(view, pos, direction);
  } else coords = blockRect(view, pos, direction);
  if (!coords) return null;
  const x = horizontal == null ? coords.left : horizontal;
  // A block selection has no text row. Resolve its immediate neighbor
  // before using coordinates, which can land past a second display.
  if (selection instanceof NodeSelection && selection.node.isBlock) {
    const next = Selection.findFrom(state.doc.resolve(pos), direction);
    if (!next || next instanceof NodeSelection) return next ? { selection: next, x } : null;
    const rect = blockRect(view, next.head, direction);
    const hit = rect && view.posAtCoords({ left: x, top: (rect.top + rect.bottom) / 2 });
    return { selection: hit ? textSelectionAt(state.doc, hit.pos, direction) : next, x };
  }
  const height = rowHeight(view);
  let y = coords.top + direction * height + height / 2;
  for (let attempts = 0; attempts < 128; attempts++, y += direction * height) {
    const hit = view.posAtCoords({ left: x, top: y });
    if (!hit) continue;
    const target = atomSelectionAt(state.doc, hit.pos, direction);
    const same = target.from === selection.from && target.to === selection.to && target.anchor === selection.anchor && target.head === selection.head;
    if (same) continue;
    const targetCoords = blockRect(view, target instanceof NodeSelection ? target.from : target.head, direction);
    if (targetCoords && Math.abs(targetCoords.top - coords.top) < height * 0.55) continue;
    // A gap between paragraphs may resolve to the last character of
    // the previous paragraph even when the intended column is the first.
    if (targetCoords && target instanceof TextSelection) {
      const row = view.posAtCoords({left:x, top:(targetCoords.top + targetCoords.bottom) / 2});
      if (row) return {selection: textSelectionAt(state.doc, row.pos, direction), x};
    }
    return { selection: target, x };
  }
  return null;
}
function currentLogicalBlock(doc, selection) {
  if (selection instanceof NodeSelection) return { node: selection.node, from: selection.from, to: selection.to, selected: true };
  const $pos = selection.$head;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === "list_item") return { node, from: $pos.before(depth), to: $pos.after(depth), selected: false, listDepth: depth - 1 };
  }
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.isTextblock) return { node, from: $pos.before(depth), to: $pos.after(depth), selected: false };
  }
  const rootOffset = $pos.parentOffset;
  const block = doc.childCount ? doc.child(0) : null;
  return block ? { node: block, from: 0, to: block.nodeSize, selected: false, rootOffset } : null;
}
function ancestorList(doc, selection) {
  if (selection instanceof NodeSelection) return null;
  const $pos = selection.$head;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name === "ordered_list" || node.type.name === "bullet_list") return { node, from: $pos.before(depth), to: $pos.after(depth), depth };
  }
  return null;
}
function pasteRegister(view, register, format) {
  const { state } = view;
  if (!register) return false;
  const { doc, selection } = state;
  if (register.isInline) {
    if (selection instanceof NodeSelection && !selection.node.isBlock) {
      const tr = state.tr.insert(selection.to, register).setMeta("visualVim", "p");
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, selection.to + register.nodeSize)));
      return true;
    }
    if (!selection.empty || !selection.$head.parent.inlineContent) return false;
    const pos = selection.head;
    const tr = state.tr.insert(pos, register).setMeta("visualVim", "p");
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + register.nodeSize)));
    return true;
  }
  const current = currentLogicalBlock(doc, selection);
  if (!current) return false;
  const list = ancestorList(doc, selection);
  if (register.type.name === "list_item") {
    if (!list) return false;
    const after = current.node.type.name === "list_item" ? current.to : list.to - 1;
    const tr = state.tr.insert(after, register).setMeta("visualVim", "p");
    view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(after + 1), 1)));
    return true;
  }
  if (list && current.node.type.name === "list_item" && register.type.name === "paragraph") {
    const itemType = state.schema.nodes.list_item;
    const item = itemType.create({ format }, register);
    const tr = state.tr.insert(current.to, item).setMeta("visualVim", "p");
    view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(current.to + 2), 1)));
    return true;
  }
  if (list && current.node.type.name === "list_item") return false;
  if (!register.isBlock) return false;
  const tr = state.tr.insert(current.to, register).setMeta("visualVim", "p");
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(current.to + 1), 1)));
  return true;
}
function deleteLogicalBlock(view, setRegister) {
  const { state } = view;
  const { doc, selection } = state;
  if (selection instanceof NodeSelection) {
    const node = selection.node;
    setRegister(node);
    const topLevelOnly = doc.childCount === 1 && selection.from === 0 && selection.to === node.nodeSize;
    if (topLevelOnly && node.isBlock) {
      const empty = state.schema.nodes.paragraph.create({ format: doc.attrs.format });
      view.dispatch(state.tr.replaceWith(selection.from, selection.to, empty).setMeta("visualVim", "dd"));
    } else view.dispatch(state.tr.deleteSelection().setMeta("visualVim", "dd"));
    return true;
  }
  const block = currentLogicalBlock(doc, selection);
  if (!block) return false;
  setRegister(block.node);
  const list = ancestorList(doc, selection);
  let from = block.from, to = block.to;
  if (block.node.type.name === "list_item" && list && list.node.childCount === 1) {
    const paragraph = state.schema.nodes.paragraph.create({ format: doc.attrs.format });
    view.dispatch(state.tr.replaceWith(list.from, list.to, paragraph).setMeta("visualVim", "dd"));
    return true;
  }
  const topLevelOnly = doc.childCount === 1 && from === 0 && to === block.node.nodeSize;
  if (topLevelOnly && block.node.isBlock && block.node.type.name !== "list_item") {
    const empty = state.schema.nodes.paragraph.create({ format: doc.attrs.format });
    view.dispatch(state.tr.replaceWith(from, to, empty).setMeta("visualVim", "dd"));
  } else {
    const tr = state.tr.delete(from, to).setMeta("visualVim", "dd");
    view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size)), 1)));
  }
  return true;
}
function innerWord(doc, pos) {
  let $head;
  try { $head = doc.resolve(pos); } catch { return null; }
  const parent = $head.parent;
  if (!parent.isTextblock) return null;
  const { text, positions } = textMap(parent);
  let index = positions.findIndex((at, i) => at + text[i].length > $head.parentOffset);
  if (index < 0) index = text.length - 1;
  if (index < 0 || !isWord(text[index])) return null;
  let from = index, to = index;
  while (from > 0 && isWord(text[from - 1])) from--;
  while (to + 1 < text.length && isWord(text[to + 1])) to++;
  return { from: $head.start() + positions[from], to: $head.start() + positions[to] + text[to].length };
}

/** A small, source-aware Vim keymap for the ProseMirror visual surface. */
export function visualVim({ onUndo, onRedo, onSearch, onMode, onUnsupported, onEdit = null, blockEdits = true, onDeleteBlock = null }) {
  let mode = "normal";
  let countText = "";
  let pending = "";
  let register = null;
  let preferredX = null;
  let lastSelectionKey = null;

  const announceMode = next => {
    if (mode === next) return;
    mode = next;
    countText = "";
    pending = "";
    safeCall(onMode, mode);
  };
  const unsupported = (keyName, sequence = pending + keyName) => safeCall(onUnsupported, sequence);
  const selectionKey = selection => `${selection.anchor}:${selection.head}:${selection.from}:${selection.to}`;
  const dispatchSelection = (view, selection) => {
    view.dispatch(view.state.tr.setSelection(selection).setMeta("addToHistory", false).scrollIntoView());
    lastSelectionKey = selectionKey(view.state.selection);
  };
  const invokeUndo = (redoMode = false) => {
    const callback = redoMode ? onRedo : onUndo;
    if (!callback) return false;
    safeCall(callback);
    return true;
  };
  const vertical = (view, direction, count, extend) => {
    let selection = view.state.selection;
    let x = preferredX;
    for (let i = 0; i < count; i++) {
      const moved = visibleRowTarget(view, direction, x);
      if (!moved) break;
      x = moved.x;
      if (extend && !(moved.selection instanceof NodeSelection)) {
        const anchor = selection.anchor;
        const head = moved.selection.head;
        selection = TextSelection.between(view.state.doc.resolve(anchor), view.state.doc.resolve(head), direction);
      } else selection = moved.selection;
      dispatchSelection(view, selection);
    }
    preferredX = x;
    return true;
  };
  const moveWords = (view, direction, count) => {
    let selection = view.state.selection;
    const flat = textMap(view.state.doc);
    for (let i = 0; i < count; i++) {
      const target = wordTarget(view.state.doc, selection.head, direction, flat);
      if (target == null) break;
      selection = textSelectionAt(view.state.doc, target, direction);
    }
    dispatchSelection(view, selection);
    return true;
  };
  const horizontal = (view, direction, count) => {
    const { doc, selection } = view.state;
    if (selection instanceof NodeSelection) {
      dispatchSelection(view, Selection.near(doc.resolve(direction < 0 ? selection.from : selection.to), direction));
      return true;
    }
    const { $head } = selection;
    let pos = $head.pos;
    const edge = direction < 0 ? $head.start() : $head.end();
    for (let i = 0; i < count && pos !== edge; i++) pos = snapCaret(doc, pos + direction, direction);
    if (pos !== $head.pos) dispatchSelection(view, textSelectionAt(doc, pos, direction));
    return true;
  };
  const topOrBottom = (view, bottom) => {
    dispatchSelection(view, bottom ? Selection.atEnd(view.state.doc) : Selection.atStart(view.state.doc));
    return true;
  };
  const setCaret = (view, pos, bias = 1) => dispatchSelection(view, textSelectionAt(view.state.doc, pos, bias));
  const deleteChars = (view, count) => {
    const { selection } = view.state, { $head } = selection;
    if (!selection.empty || !$head.parent.isTextblock || !onEdit) return false;
    const from = $head.pos, text = $head.parent.textBetween(0, $head.parent.content.size, "", "\ufffc");
    let offset = $head.parentOffset;
    for (let i = 0; i < count; i++) offset = snap(text, Math.min(text.length, offset + 1), 1);
    const to = $head.start() + offset;
    return to > from && onEdit(from, to, "") === true;
  };
  safeCall(onMode, "normal");
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (isComposing(view, event)) return false;
        if (mode === "insert") {
          if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault();
            const selection = view.state.selection;
            if (selection.empty && selection.head > 0) setCaret(view, selection.head - 1, -1);
            announceMode("normal");
            return true;
          }
          return false;
        }

        const selectionKey = `${view.state.selection.anchor}:${view.state.selection.head}:${view.state.selection.from}:${view.state.selection.to}`;
        if (lastSelectionKey != null && selectionKey !== lastSelectionKey) preferredX = null;
        lastSelectionKey = selectionKey;

        const modified = event.ctrlKey || event.metaKey || event.altKey;
        if (modified) {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "r" && !event.altKey) {
            event.preventDefault(); pending = ""; countText = ""; preferredX = null; return invokeUndo(true);
          }
          return false;
        }
        if (event.key === "Escape") {
          event.preventDefault(); pending = ""; countText = ""; preferredX = null; return true;
        }
        if (/^[0-9]$/.test(event.key) && (event.key !== "0" || countText)) {
          event.preventDefault(); countText += event.key; return true;
        }
        const count = countText ? Math.min(Number(countText), 999) : 1;
        countText = "";

        if (pending === "g") {
          pending = ""; preferredX = null;
          if (event.key === "g") return topOrBottom(view, false);
          unsupported("g" + event.key, "g" + event.key); event.preventDefault(); return true;
        }
        if (pending === "c") {
          if (event.key === "i") { pending = "ci"; event.preventDefault(); return true; }
          pending = ""; unsupported("c" + event.key, "c" + event.key); event.preventDefault(); return true;
        }
        if (pending === "ci") {
          pending = ""; preferredX = null;
          if (event.key === "w") {
            const word = innerWord(view.state.doc, view.state.selection.head);
            if (!word) { unsupported("ciw"); event.preventDefault(); return true; }
            const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, word.from, word.to)).scrollIntoView();
            view.dispatch(tr);
            announceMode("insert"); event.preventDefault(); return true;
          }
          unsupported("ci" + event.key, "ci" + event.key); event.preventDefault(); return true;
        }
        if (pending === "d") {
          pending = ""; preferredX = null;
          if (event.key === "d") {
            event.preventDefault();
            // A surface with its own source mapping deletes the block itself.
            if (!(onDeleteBlock ? onDeleteBlock() === true
              : blockEdits && deleteLogicalBlock(view, node => { register = node; }))) unsupported("dd");
            return true;
          }
          unsupported("d" + event.key, "d" + event.key); event.preventDefault(); return true;
        }
        pending = "";
        if (event.key !== "j" && event.key !== "k") preferredX = null;
        switch (event.key) {
          case "i": announceMode("insert"); event.preventDefault(); return true;
          case "a": {
            const selection = view.state.selection;
            const pos = selection instanceof NodeSelection ? selection.to : Math.min(selection.head + 1, view.state.doc.content.size - 1);
            setCaret(view, pos, 1); announceMode("insert"); event.preventDefault(); return true;
          }
          case "I": {
            const $head = view.state.selection.$head;
            setCaret(view, $head.start(), 1); announceMode("insert"); event.preventDefault(); return true;
          }
          case "A": {
            const $head = view.state.selection.$head;
            setCaret(view, $head.end(), -1); announceMode("insert"); event.preventDefault(); return true;
          }
          case "h": return horizontal(view, -1, count);
          case "l": return horizontal(view, 1, count);
          case "j": return vertical(view, 1, count, event.shiftKey);
          case "k": return vertical(view, -1, count, event.shiftKey);
          case "J": return vertical(view, 1, count, true);
          case "K": return vertical(view, -1, count, true);
          case "w": return moveWords(view, 1, count);
          case "b": return moveWords(view, -1, count);
          case "g": pending = "g"; event.preventDefault(); return true;
          case "G": return topOrBottom(view, true);
          case "c": pending = "c"; event.preventDefault(); return true;
          case "d": pending = "d"; event.preventDefault(); return true;
          case "x": {
            event.preventDefault();
            if (!deleteChars(view, count)) unsupported("x");
            return true;
          }
          case "p": preferredX = null; event.preventDefault(); if (!pasteRegister(view, register, view.state.doc.attrs.format)) unsupported("p"); return true;
          case "u": preferredX = null; event.preventDefault(); return invokeUndo();
          case "/": safeCall(onSearch); event.preventDefault(); return true;
          case "0": {
            const $head = view.state.selection.$head; setCaret(view, $head.start(), 1); event.preventDefault(); return true;
          }
          case "$": {
            const $head = view.state.selection.$head; setCaret(view, $head.end(), -1); event.preventDefault(); return true;
          }
          default:
            if (event.key.length === 1 || ["Backspace", "Delete", "Tab"].includes(event.key) ||
                (!blockEdits && event.key === "Enter")) {
              event.preventDefault(); unsupported(event.key); return true;
            }
            return false;
        }
      },
    },
  });
}
