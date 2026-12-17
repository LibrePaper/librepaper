import { m } from "../../web/src/lib/paraglide/messages.js";
import { createEditor } from "../../web/src/lib/prosemirror-v2/view.js";
import { samples } from "./samples.js";

const root = document.querySelector("#pmv2-demo");
const toolbar = document.createElement("nav");
toolbar.setAttribute("aria-label", m.pm_formatting());
const format = document.createElement("select");
format.setAttribute("aria-label", m.pm_format());
for (const value of ["latex", "typst", "markdown", "quarto"]) {
  const option = document.createElement("option");
  option.value = value;
  option.textContent = { latex: "LaTeX", typst: "Typst", markdown: "Markdown", quarto: "Quarto" }[value];
  format.append(option);
}
const visual = document.createElement("div");
visual.id = "v2-visual";
const native = document.createElement("textarea");
native.id = "v2-source";
native.setAttribute("aria-label", m.pm_native_source());
native.spellcheck = false;
const layout = document.createElement("div");
layout.className = "pmv2-demo-layout";
layout.append(visual, native);
root.append(toolbar, layout);
const style = document.createElement("style");
style.textContent = "body{margin:0;font:16px system-ui}nav{padding:1rem;display:flex;gap:.6rem}.pmv2-demo-layout{display:grid;grid-template-columns:1fr 1fr;min-height:80vh}.pmv2-demo-layout>textarea{font:14px/1.5 monospace;padding:1rem;resize:vertical;border:1px solid #aaa}#v2-visual{min-width:0;border:1px solid #aaa}@media(max-width:700px){.pmv2-demo-layout{grid-template-columns:1fr}}";
document.head.append(style);
let editor, currentFormat = "latex", source = samples.latex.source;
let undo = [], redo = [];
const drafts = new Map();
const show = () => { native.value = source; };
const restore = (from, to) => {
  const record = from.pop();
  if (!record) return false;
  to.push({ source, caret: selection.head });
  source = record.source;
  editor.setSource(source, currentFormat, record.caret);
  show();
  return true;
};
function mount() {
  editor?.destroy();
  editor = createEditor(visual, { source, format: currentFormat,
    onChange(plan) {
      if (plan.baseSource !== source) return false;
      undo.push({ source, caret: selection.head });
      if (undo.length > 100) undo.shift();
      redo = [];
      source = plan.source;
      show();
      return true;
    },
    onUndo: () => restore(undo, redo), onRedo: () => restore(redo, undo),
    onSelection(value) { selection = value; },
  });
  show();
}
let selection = { head: 0 };
const button = (label, action) => {
  const element = document.createElement("button");
  element.textContent = label;
  element.type = "button";
  element.addEventListener("mousedown", event => event.preventDefault());
  element.addEventListener("click", action);
  toolbar.append(element);
};
toolbar.append(format);
button(m.pm_undo(), () => restore(undo, redo));
button(m.pm_redo(), () => restore(redo, undo));
button(m.pm_bold(), () => editor.toggleMark("strong"));
button(m.pm_italic(), () => editor.toggleMark("em"));
native.addEventListener("input", () => {
  if (native.value === source) return;
  undo.push({ source, caret: selection.head });
  if (undo.length > 100) undo.shift();
  redo = [];
  source = native.value;
  editor.setSource(source, currentFormat);
});
format.addEventListener("change", () => {
  drafts.set(currentFormat, source);
  currentFormat = format.value;
  source = drafts.get(currentFormat) ?? samples[currentFormat]?.source ?? (currentFormat === "quarto"
    ? `---\ntitle: ${JSON.stringify(m.pm_document())}\n---\n\n${m.pm_source()}\n`
    : `# ${m.pm_document()}\n\n${m.pm_source()}\n`);
  undo = []; redo = []; selection = { head: 0 };
  mount();
});
mount();
window.pmV2Demo = { get editor() { return editor; }, get source() { return source; },
  mount(nextFormat, nextSource) { currentFormat = nextFormat; format.value = nextFormat; source = nextSource;
    undo = []; redo = []; selection = { head: 0 }; mount(); } };
