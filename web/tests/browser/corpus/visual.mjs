import { TextSelection } from "prosemirror-state";
import { createCompilerEditor } from "../../../src/lib/compiler-visual/host.js";

let mounted = null;

const paint = async () => { await frame(); await frame(); };
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));

export async function inspectVisual(tree, format, preview) {
  cleanup();
  const root = document.getElementById("visual");
  const source = tree.texts[tree.main];
  const project = {
    main: tree.main, texts: tree.texts, assets: tree.digests,
    compilerAssets: async () => ({ assets: tree.assets }),
  };
  let fallback = false;
  const started = performance.now();
  const host = createCompilerEditor(root, {
    source, format, project: () => project, labels: { document: tree.main },
    active: () => mounted?.root === root,
    onSource: () => { fallback = true; },
    onSelect() {},
    onChange: plan => plan.baseSource === host.getSource() ? plan : false,
  });
  mounted = { root, host };
  // The outer runner bounds the entire case and discards timed-out pages.
  async function ready() {
    while (!fallback && !host.canRunCommands()) await frame();
    if (fallback) throw new Error("Compiler Visual requested Source mode");
    await paint();
  }
  await ready();
  const openMs = performance.now() - started;
  const view = host.view;
  let editableChars = 0, caret = null;
  view.state.doc.descendants((node, pos) => {
    if (!node.isText || !node.marks.some(mark => mark.type.name === "run")) return;
    editableChars += node.text.length;
    if (caret !== null) return;
    const match = /\p{L}{4}/u.exec(node.text);
    if (match) caret = pos + match.index + [...match[0]][0].length;
  });
  let typingMs = null;
  let editStatus = "no-prose-selection";
  if (caret !== null) {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)));
    const position = host.getSourceSelection()?.head;
    if (!Number.isInteger(position)) throw new Error("Missing compiler source selection");
    const startedTyping = performance.now();
    view.dispatch(view.state.tr.insertText("x"));
    await paint();
    typingMs = performance.now() - startedTyping;
    const expected = source.slice(0, position) + "x" + source.slice(position);
    editStatus = host.getSource() === expected ? "ok" : "source-mismatch";
    if (editStatus === "ok") {
      if (host.selectSource(position, position + 1, false)) view.dispatch(view.state.tr.deleteSelection());
      if (host.getSource() !== source) editStatus = "restore-mismatch";
    }
    if (host.getSource() !== source) host.setSource(source);
    await ready();
  }
  root.scrollTop = 0;
  return {
    openMs, typingMs, editableChars, sourceChars: source.length,
    heapBytes: performance.memory?.usedJSHeapSize ?? null,
    editStatus,
    textFiles: Object.keys(tree.texts).length,
    assets: Object.keys(tree.assets).length,
    blocks: root.querySelectorAll(".compiler-visual > *").length,
    paragraphs: root.querySelectorAll(".compiler-visual p").length,
    listItems: root.querySelectorAll(".compiler-visual li").length,
    previewOk: preview?.ok ?? null,
  };
}

export function cleanup() {
  if (!mounted) return;
  mounted.host.destroy();
  mounted.root.replaceChildren();
  mounted = null;
}
