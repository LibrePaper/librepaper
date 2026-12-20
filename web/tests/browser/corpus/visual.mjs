import { createAppEditor, prepareAppEditor } from "../../../src/lib/prosemirror-v2/host.js";
import { refsFromLatexmlHtml, refsFromTypstHtml } from "../../../src/lib/reader/preview-refs.js";

let mounted = null;

const paint = async () => { await frame(); await frame(); };
const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));

export async function inspectVisual(tree, format, preview) {
  cleanup();
  const root = document.getElementById("visual");
  root.replaceChildren();
  const source = tree.texts?.[tree.main] ?? "";
  await prepareAppEditor(format, source);
  const started = performance.now();
  const host = createAppEditor(root, {
    source,
    format,
    project: () => tree,
    resolved: preview?.html ? (format === "latex" ? refsFromLatexmlHtml(preview.html, tree.texts, preview.sources) : refsFromTypstHtml(preview.html, tree.texts, preview.sources)) : null,
    onChange: () => true,
    onUndo: () => false,
    onRedo: () => false,
  });
  mounted = { root, host };
  await paint();
  const openMs = performance.now() - started;
  const view = host.view;
  const snapshot = root.pmV2.getSnapshot();
  let nativeOffset = null;
  for (const field of snapshot.fields ?? []) {
    if (field.kind !== "prose" || field.value != null) continue;
    const match = /\p{L}{4}/u.exec(field.text ?? "");
    if (match) { nativeOffset = field.from + match.index + [...match[0]][0].length; break; }
  }
  const position = nativeOffset;
  let typingMs = null;
  let editStatus = position === null ? "no-prose-selection" : "failed";
  if (position !== null) {
    const before = host.getSource();
    const marker = "x";
    host.selectSource(position, position, false);
    const startedTyping = performance.now();
    view.dispatch(view.state.tr.insertText(marker));
    await paint();
    typingMs = performance.now() - startedTyping;
    const edited = host.getSource();
    const expected = before.slice(0, position) + marker + before.slice(position);
    const changed = edited === expected;
    editStatus = changed ? "ok" : "source-mismatch";
    host.setSource(before);
    await paint();
    if (host.getSource() !== before) editStatus = "restore-mismatch";
  }
  await new Promise(resolve => setTimeout(resolve, 350));
  root.scrollTop = 0;
  return {
    openMs,
    typingMs,
    heapBytes: performance.memory?.usedJSHeapSize ?? null,
    editStatus,
    textFiles: Object.keys(tree.texts ?? {}).length,
    assets: Object.keys(tree.assets ?? {}).length,
    blocks: root.querySelectorAll(".pmv2-content > *").length,
    paragraphs: root.querySelectorAll(".pmv2-content p").length,
    listItems: root.querySelectorAll(".pmv2-content [data-kind=item]").length,
    previewOk: preview?.ok ?? null,
  };
}

export function cleanup() {
  if (!mounted) return;
  mounted.host.destroy();
  mounted.root.replaceChildren();
  mounted = null;
}
