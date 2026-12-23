import { createLanding } from "../prosemirror-shared/landing.js";
import { hiddenComment } from "./hidden-comment.js";
import { compilerReview } from "./review.js";
import { flushPendingSelection } from "../prosemirror-shared/review.js";
import { objectPaste } from "./object-clipboard.js";
import { importClipboard } from "../clipboard-import.js";
import { clipboardSeams, clipboardSource } from "../clipboard-write.js";
import { balanced, blockRemoval, textblockSource } from "./source-blocks.js";
import { escapeParagraphStart } from "../prosemirror-shared/native.js";
import { compoundBefore } from "../prosemirror-shared/graphemes.js";
import { emptyList } from "./source/list-actions.js";
import { equationClipboard, equationPaste, equationSelection, selectedEquation } from "../prosemirror-shared/equation-clipboard.js";
import { mathmlPositions } from "./mathml.js";
import { htmlElements } from "./html-elements.js";
import { m } from "../paraglide/messages.js";
import { DOMSerializer, Schema } from "prosemirror-model";
import { AllSelection, EditorState, NodeSelection, Plugin, Selection, TextSelection } from "prosemirror-state";
import { ReplaceStep, StepMap, liftTarget } from "prosemirror-transform";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { bindSourceControl } from "../prosemirror-shared/source-control.js";
import { headingEnvelope } from "./format.js";
import { typingEnvelope } from "./pending-style.js";
import { encode, formatFor, literalGaps } from "./encode.js";
import { snapshot as identity } from "./contract.js";
import { structure } from "./structure.js";
import { paragraphSplice } from "./paragraph-splice.js";
import { paragraphAfter } from "./paragraph.js";
import { q2TitleParagraph } from "./q2-title.js";
import { emptyCellRun } from "./empty-cell.js";
import { mathRange, mathPositions } from "./math.js";
import { typstCallRange, typstCallTargets } from "./typst-edges.js";
import { latexObjects } from "./latex-objects.js";
import { markdownObjects } from "./markdown-object.js";
import { linkObjects } from "./link-objects.js";
import { imagePositions } from "./image-position.js";
import { latexFigures } from "./latex-figure.js";
import { typstCaptionTargets } from "./typst-caption.js";
import { typstImageTargets } from "./typst-image.js";
import { taskEdit, taskItem, taskProjection } from "./tasks.js";
import { richKind, richDOM } from "./rich.js";
import { projectFrameSource } from "./html-frame.js";
import { codeBlockTargets, verifiedQuartoCode } from "./code-block.js";
import { embeddedProjectHtml } from "./shared-html.js";
import { q2IncludeJumps } from "./q2-include.js";
import { iconElement } from "../icons.js";
import { parseDocument } from "./source/parse.js";
import { planReplaceRange } from "./source/replace-range.js";
import { visualProofing } from "./proofing.js";

/** @returns {import("prosemirror-model").NodeSpec} */
const block = tag => ({ group: "block", content: "inline*", toDOM: () => [tag, 0] });
/** @returns {import("prosemirror-model").NodeSpec} */
const container = (tag, content) => ({ group: "block", content, toDOM: () => [tag, 0] });
function cellAlignment(element) {
  if (element.classList.contains("ltx_align_right")) return "right";
  if (element.classList.contains("ltx_align_center")) return "center";
  for (const value of [element.style.textAlign, element.getAttribute("align")]) {
    const align = value?.toLowerCase();
    if (["left", "center", "right", "justify", "start", "end"].includes(align)) return align;
  }
  return null;
}
/** @returns {import("prosemirror-model").NodeSpec} */
const cell = tag => ({ content: "block+", attrs: {
  colspan: { default: 1 }, rowspan: { default: 1 }, align: { default: null },
}, toDOM: ({ attrs: { colspan, rowspan, align } }) =>
  [tag, { colspan, rowspan, style: align ? "text-align: " + align : null }, 0] });
/** @returns {import("prosemirror-model").NodeSpec} */
const rich = kind => ({
  group: kind, inline: kind === "inline", atom: true, selectable: kind === "block",
  // The drawing lives in a shadow root, so plain text comes from `plain`.
  attrs: { html: {}, jump: { default: null }, plain: { default: "" } }, leafText: node => node.attrs.plain,
  toDOM: node => {
    const dom = richDOM(node.attrs.html, kind);
    if (node.attrs.jump != null) dom.dataset.jump = String(node.attrs.jump);
    return dom;
  },
});
const schema = new Schema({
  nodes: {
    doc: { content: "block+" }, text: { group: "inline" },
    p: { ...block("p"), attrs: { standaloneImage: { default: false }, authorLine: { default: null } },
      toDOM: node => ["p", { "data-standalone-image": node.attrs.standaloneImage ? "" : null,
        "data-author-line": node.attrs.authorLine }, 0] },
    pre: { ...block("pre"), attrs: { jump: { default: null } },
      // Not `data-jump`: its hover underline would mark the whole block.
      toDOM: ({ attrs: { jump } }) => ["pre", { "data-compiler-code": "", "data-code-jump": jump }, ["code", 0]] },
    ...Object.fromEntries(["h1","h2","h3","h4","h5","h6","figcaption","caption"].map(tag => [tag, block(tag)])),
    ul: { ...container("ul", "li+"), attrs: { bibliography: { default: false } },
      toDOM: node => ["ul", { class: node.attrs.bibliography ? "ltx_biblist" : null }, 0] },
    ol: container("ol", "li+"),
    li: { content: "block+", attrs: { taskState: { default: null }, taskTarget: { default: null }, bibliography: { default: false } },
      toDOM: node => node.attrs.taskState ? taskItem({ taskState: node.attrs.taskState, taskTarget: node.attrs.taskTarget }) : ["li", { class: node.attrs.bibliography ? "ltx_bibitem" : null }, 0] },
    bibliography: { ...container("section", "block+"), toDOM: () => ["section", { class: "ltx_bibliography" }, 0] },
    visualWindow: { ...container("div", "block+"), toDOM: () => ["div", { class: "compiler-visual-window" }, 0] },
    blockquote: container("blockquote", "block+"),
    table: { group: "block", content: "row+", toDOM: () => ["table", ["tbody", 0]] },
    row: { content: "(td|th)+", toDOM: () => ["tr", 0] }, td: cell("td"), th: cell("th"),
    richInline: rich("inline"), richBlock: rich("block"),
    projectFrame: { group: "block", atom: true, attrs: { html: {}, title: {} },
      toDOM: ({ attrs: { html, title } }) => {
        const frame = document.createElement("iframe");
        frame.dataset.projectFrame = "";
        frame.setAttribute("sandbox", "");
        if (title) frame.title = title;
        frame.srcdoc = html;
        return frame;
      } },
    locked: { inline: true, group: "inline", atom: true, selectable: false,
      attrs: { id: {}, text: {}, jump: {}, hardBreak: { default: false } }, leafText: n => n.attrs.text,
      toDOM: n => ["span", { "data-locked": "", "data-hard-break": n.attrs.hardBreak ? "" : null,
        "data-jump": n.attrs.jump ? n.attrs.id : null,
        contenteditable: "false" }, n.attrs.text] },
  },
  marks: {
    sourceObject: { attrs: { id: {} }, toDOM: () => ["span", 0] },
    run: { attrs: { id: {}, multiline: { default: false } },
      toDOM: m => ["span", { "data-editable": m.attrs.id, "data-collapse-lines": m.attrs.multiline ? "" : null }, 0] },
    cite: { toDOM: () => ["cite", { class: "ltx_cite" }, 0] },
    bibblock: { toDOM: () => ["span", { class: "ltx_bibblock" }, 0] },
    a: { attrs: { reference: { default: false }, href: { default: null } },
      toDOM: mark => ["a", { class: mark.attrs.reference ? "ltx_ref" : null }, 0] },
    ...Object.fromEntries(["strong","em","u","s","sup","sub","code"].map(tag =>
      [tag, /** @type {import("prosemirror-model").MarkSpec} */ ({ toDOM: () => [tag, 0] })])),
  },
});
const clipboardSerializer = new DOMSerializer({
  ...DOMSerializer.nodesFromSchema(schema),
  richInline: node => ["span", node.attrs.plain],
  richBlock: node => ["div", node.attrs.plain],
}, {
  ...DOMSerializer.marksFromSchema(schema),
  a: mark => ["a", { href: mark.attrs.href }, 0],
});

const omitted = "script,style,head,template,noscript,iframe,object,embed,input,textarea,select,button,[hidden],[inert],[aria-hidden=true]";
const protectedText = "math,svg,pre,kbd,samp,[contenteditable=false],.ltx_equation,.ltx_equationgroup";
const structural = "p,h1,h2,h3,h4,h5,h6,table,ul,ol,blockquote,figcaption,caption,div,article,section,main,header,footer,figure,aside,nav,pre,dl,dt,dd";
const htmlWhitespace = /^[\t\n\f\r ]*$/;
const indentedLine = /^[\t\n\f\r ]*[\n\r][\t\n\f\r ]*$/;
const QUARTO_WINDOWING_SOURCE_LENGTH = 200_000;
const styles = Object.entries({ cite:"cite.ltx_cite", bibblock:".ltx_bibblock", strong:"strong,b,.ltx_font_bold", em:"em,i,.ltx_font_italic", u:"u,.ltx_underline",
  s:"del,s", sup:"sup", sub:"sub", code:"code,kbd,samp" });

function supportsQuartoWindowing(project) {
  if (!/\.qmd$/i.test(project.main) || (project.texts[project.main]?.length ?? 0) < QUARTO_WINDOWING_SOURCE_LENGTH) return false;
  return globalThis.CSS?.supports?.("content-visibility", "auto") ?? false;
}

// A readable spelling of a drawing: its TeX, description or caption.
function plainOf(element, math) {
  const clean = text => (text ?? "").replace(/\s+/g, " ").trim();
  if (math) {
    const tex = element.getAttribute("alttext") || element.querySelector("[alttext]")?.getAttribute("alttext") ||
      element.querySelector("annotation[encoding='application/x-tex']")?.textContent ||
      (element.matches("span[data-math-style]") ? element.textContent : "");
    if (clean(tex)) {
      const delimiter = element.matches("[data-math-style=display],.ltx_equation,.ltx_equationgroup,[display=block]") ? "$$" : "$";
      return delimiter + clean(tex) + delimiter;
    }
  }
  if (element.matches("table")) return [...element.rows].map(row => [...row.cells].map(c => clean(c.textContent)).join("\t")).join("\n");
  const image = element.matches("img") ? element : element.querySelector("img");
  return clean(element.querySelector("figcaption,caption")?.textContent) || clean(image?.getAttribute("alt")) ||
    clean(element.getAttribute("aria-label")) || clean(element.textContent) || "▧";
}

function richAtom(element, kind, jumps, position, images, quarto, sourceObject = null) {
  // Moving an unchanged drawing down a line must not remount its shadow DOM.
  // Strip navigation metadata from the copy only, leaving Preview intact.
  const copy = element.cloneNode(true);
  copy.removeAttribute("data-sourcepos");
  for (const child of copy.querySelectorAll("[data-sourcepos]")) child.removeAttribute("data-sourcepos");
  const q2Tex = quarto && element.matches("span.math.inline,span.math.display")
    ? /^\\(?:\(([\s\S]*)\\\)|\[([\s\S]*)\\\])$/.exec(element.textContent)
    : null;
  const tex = q2Tex && (q2Tex[1] ?? q2Tex[2]);
  if (tex != null) {
    copy.setAttribute("data-math-style", element.classList.contains("display") ? "display" : "inline");
    copy.textContent = tex;
  }
  const math = q2Tex || element.matches("math,.ltx_equation,.ltx_equationgroup,.ltx_Math,.typst-equation,span[data-math-style]");
  const target = math ? position(element) : images.get(element) ?? false;
  const jump = sourceObject ? sourceObject.id : target === false ? null :
    jumps.push(target ?? (tex != null ? { tex } : null)) - 1;
  const plain = tex != null
    ? (element.classList.contains("display") ? `$$${tex}$$` : `$${tex}$`)
    : plainOf(element, math);
  return schema.node(kind === "inline" ? "richInline" : "richBlock", { html: copy.outerHTML, jump, plain });
}

function projectBody(doc, runs, project, edges) {
  const landings = new Map();
  const owners = new Map(), intervals = [], jumps = [];
  const imageAtoms = new WeakSet(), indentation = new WeakSet();
  const active = project.active || project.main;
  const quarto = /\.qmd$/i.test(project.main);
  const includeJumps = quarto ? q2IncludeJumps(project) : null;
  const authoredHtml = /\.html?$/i.test(active);
  const org = /\.org$/i.test(active);
  const locateHtml = htmlElements(project.texts[active]);
  const tasks = taskProjection(project, runs, locateHtml);
  const position = authoredHtml ? mathmlPositions(project.texts[active], active, locateHtml) : mathPositions(project);
  const images = typstImageTargets(doc, project);
  if (!/\.typ$/i.test(project.main)) {
    const locateImage = /\.tex$/i.test(project.main) ? latexFigures(project, runs) : imagePositions(project, position, locateHtml, runs);
    for (const element of doc.querySelectorAll("img")) {
      const target = locateImage(element);
      if (target) images.set(element, target);
    }
  }
  const latex = /\.tex$/i.test(project.main);
  const omit = latex ? omitted + ",footer.ltx_page_footer" : omitted;
  // A single writable caption or cell keeps the whole path to that text
  // open. Its siblings (such as an SVG in the same figure) can still be atoms.
  const editable = new Set();
  for (const [node, entries] of runs) {
    if (!entries.some(run => run.editable)) continue;
    for (let el = node.parentElement; el && !editable.has(el); el = el.parentElement) {
      editable.add(el);
    }
  }
  const codeBlocks = codeBlockTargets(doc, project, runs, locateHtml);
  const sourceObjects = new Map();
  const savedCells = project.savedCells;
  if (Array.isArray(savedCells)) {
    const outputs = [...doc.querySelectorAll(".lp-cell-output")];
    if (outputs.length === savedCells.length) {
      for (const [index, cell] of savedCells.entries()) {
        if (cell.file !== active) continue;
        const target = { ...cell, raw: project.texts[cell.file].slice(cell.from, cell.to), sourceObject: "code-block" };
        const output = outputs[index];
        if (cell.hidden) {
          sourceObjects.set(output, [{ id: jumps.push(target) - 1, hidden: true }]);
        } else {
          const scaffold = output.previousElementSibling?.matches(".code-copy-outer-scaffold")
            ? output.previousElementSibling : null;
          const pre = scaffold?.querySelector("pre");
          if (pre && verifiedQuartoCode(pre, target.raw, cell.file)) codeBlocks.set(pre, target);
        }
      }
    }
  }
  for (const [caption, target] of typstCaptionTargets(doc, project, editable, images)) {
    sourceObjects.set(caption, [{ id: jumps.push(target) - 1 }]);
    editable.add(caption.parentElement);
  }
  for (const [element, target] of markdownObjects(doc, runs, project, position))
    sourceObjects.set(element, [{ id: jumps.push(target) - 1 }]);
  for (const [element, target] of linkObjects(doc, runs, project, position, locateHtml))
    sourceObjects.set(element, [{ id: jumps.push(target) - 1 }]);
  for (const [node, targets] of typstCallTargets(project, runs))
    sourceObjects.set(node, targets.map(target => ({ id: jumps.push(target) - 1, start: target.start })));
  for (const [node, targets] of latexObjects(doc, runs, project))
    sourceObjects.set(node, targets.map(target => ({ id: jumps.push(target) - 1, start: target.start })));
  function appendText(node, content) {
    const el = node.parentElement;
    // Figure markup can contain source-owned indentation between its tags.
    // It is whitespace between block elements, even when the map owns it.
    if (el.localName === "figure" && indentedLine.test(node.data)) return;
    const author = el.closest(".ltx_authors");
    const pre = el.closest("pre");
    const baseMarks = styles.filter(([key, sel]) => !(pre && key === "code") && el.closest(sel))
      .map(([key]) => schema.mark(key));
    const anchor = el.closest("a");
    if (anchor) {
      const href = anchor.getAttribute("href");
      baseMarks.push(schema.mark("a", { reference: anchor.classList.contains("ltx_ref"),
        href: href && /^(?:https?:|mailto:|#)/i.test(href) ? href : null }));
    }
    let enclosing;
    for (let parent = el; parent && !enclosing; parent = parent.parentElement)
      enclosing = sourceObjects.get(parent)?.[0];
    const textObjects = sourceObjects.get(node);
    function append(text, run) {
      if (!text) return;
      if (author && !run && indentedLine.test(text)) return;
      const object = enclosing ?? textObjects?.find(target => target.start === run?.start);
      const marks = object ? [...baseMarks, schema.mark("sourceObject", { id: object.id })] : baseMarks;
      if (run?.editable && run.file === active && !el.closest(protectedText) &&
          (run.inlineCode || !el.closest("code")) &&
          project.texts[run.file]?.slice(run.from, run.to) === text) {
        // Distinguish neighboring runs without renumbering the rest of the
        // document when a paragraph is inserted. Ownership stays out of PM.
        const marked = [...marks, schema.mark("run", { id: content.length,
          multiline: authoredHtml && !el.closest("pre") && /[\r\n]/.test(text) })];
        const leaf = schema.text(text, marked);
        owners.set(leaf, { file: run.file, from: run.from, to: run.to, marks: marked,
          origin: run.origin, protectEmpty: run.protectEmpty, inlineCode: run.inlineCode });
        content.push(leaf);
      } else {
        const include = run?.origin === "literal" && text.trim() && includeJumps
          ? includeJumps.get(run.file) : null;
        if (include) includeJumps.delete(run.file);
        const jump = run?.glyphEdit ? { ...run.glyphEdit, glyphEdit: run.glyphEdit } : (latex ? null : include ?? run?.jump ??
          (run?.file && Number.isInteger(run.from) ? { file: run.file, from: run.from, to: run.to } : null));
        const id = jump ? jumps.push({ ...jump, ...(run?.markSpace ? { markSpace: true } : {}) }) - 1 : -1;
        const leaf = schema.node("locked", { id, text, jump: !!jump }, null, marks);
        if (!run && !el.closest("pre") && /^[\t\n\f\r ]+$/.test(text)) indentation.add(leaf);
        content.push(leaf);
      }
    }
    let cursor = tasks.hidden.get(node) ?? 0;
    for (const run of runs.get(node) ?? []) {
      if (run.end <= cursor || run.end <= run.start || run.end > node.length) continue;
      const start = Math.max(run.start, cursor);
      append(node.data.slice(cursor, start));
      const clipped = start === run.start ? run : {
        ...run, from: run.from + start - run.start, jump: undefined,
      };
      append(node.data.slice(start, run.end), clipped);
      cursor = run.end;
    }
    append(node.data.slice(cursor));
  }
  function blocks(parent) {
    const out = [];
    let pending = [];
    const inAuthors = latex && parent.closest(".ltx_authors");
    function collapsible(node) {
      // HTML's collapsible space excludes nonbreaking spaces and actual breaks.
      return (node.isText || node.type === schema.nodes.locked) &&
        !node.attrs.hardBreak && htmlWhitespace.test(node.text ?? node.attrs.text);
    }
    function trimLiteralTail(pattern) {
      const tail = pending.at(-1);
      const owner = owners.get(tail);
      const suffix = owner && pattern.exec(tail.text);
      if (!suffix) return;
      pending.pop();
      owners.delete(tail);
      if (suffix.index) {
        const leaf = tail.cut(0, suffix.index);
        owners.set(leaf, { ...owner, to: owner.to - suffix[0].length });
        pending.push(leaf);
      }
    }
    function takeBlock(tag, attrs = null) {
      // Org emits the paragraph's terminating newline with its last text
      // token. In PM that creates a second caret line and a trailing break.
      // Keep the separator in source, outside the visible run and its edits.
      if (org) {
        if (indentation.has(pending.at(-1))) pending.pop();
        else trimLiteralTail(/\r?\n$/);
      }
      if (quarto && tag === "figcaption") {
        // Q2 indents generated caption markup. Keep edge indentation out of
        // the pre-wrapped PM textblock while retaining spaces between spans.
        while (indentation.has(pending.at(-1))) pending.pop();
        while (indentation.has(pending[0])) pending.shift();
        trimLiteralTail(/[ \t]*[\r\n][ \t\r\n]*$/);
      }
      const content = pending;
      pending = [];
      if (tag === "p") {
        // Compiler HTML may put formatting whitespace around a single image.
        // Keep mapped text and explicit breaks, including their positions.
        const image = content.find(node => imageAtoms.has(node));
        if (image && content.every(node => node === image || indentation.has(node) ||
            (authoredHtml && collapsible(node))))
          return schema.node(tag, { standaloneImage: true }, [image]);
      }
      return schema.node(tag, attrs, content);
    }
    function flush(tag = "p", attrs = null) {
      // Source-owned indentation can collapse completely around block content.
      // Keep source runs intact in mixed inline content and let CSS collapse it.
      const visible = authoredHtml
        ? pending.some(node => !collapsible(node))
        : pending.some(node => node.type !== schema.nodes.locked || node.attrs.text.trim());
      if (visible) out.push(takeBlock(tag, attrs));
      else pending = [];
    }
    function visit(child, textBlock = "p", authorLine = null) {
      if (child.nodeType === 3) return appendText(child, pending);
      if (child.nodeType !== 1) return;
      if (authoredHtml && child.localName === "iframe" && !child.matches("[hidden],[inert],[aria-hidden=true]")) {
        const source = projectFrameSource(child.getAttribute("src"), project);
        if (source === null || child.hasAttribute("srcdoc")) return;
        flush(textBlock);
        out.push(schema.node("projectFrame", { html: embeddedProjectHtml(source), title: child.getAttribute("title") }));
        return;
      }
      if (child.matches(omit)) return;
      if (child.matches(".ltx_itemize > .ltx_item > .ltx_tag_item") && child.textContent.trim() === "•") return;
      const kind = editable.has(child) ? null : richKind(child);
      if (kind === "inline") {
        const sourceObject = sourceObjects.get(child.parentElement)?.[0]?.hidden
          ? sourceObjects.get(child.parentElement)[0] : null;
        const atom = richAtom(child, kind, jumps, position, images, quarto, sourceObject);
        if (child.localName === "img") imageAtoms.add(atom);
        pending.push(atom);
        return;
      }
      if (kind === "block") {
        // The browser collapses trailing HTML whitespace before a block.
        // Leave source indentation outside the writable paragraph so a DOM
        // edit at its visual end cannot consume that indentation.
        if (authoredHtml && textBlock !== "pre") trimLiteralTail(/[\t\f ]*[\r\n][\t\n\f\r ]*$/);
        flush(textBlock);
        const sourceObject = sourceObjects.get(child.parentElement)?.[0]?.hidden
          ? sourceObjects.get(child.parentElement)[0] : null;
        out.push(richAtom(child, kind, jumps, position, images, quarto, sourceObject));
        return;
      }
      const tag = child.localName;
      if (child.matches(".ltx_authors")) {
        flush(textBlock);
        out.push(...blocks(child));
        return;
      }
      if (inAuthors && child.matches(".ltx_creator")) {
        flush(textBlock);
        out.push(...blocks(child));
        return;
      }
      if (inAuthors && !authorLine && child.matches(".ltx_annotated_personname, .ltx_personname, .ltx_role_affiliation, .ltx_contact")) {
        const authorLine = child.matches(".ltx_annotated_personname, .ltx_personname") ? "name" : "detail";
        flush(textBlock);
        for (const item of child.childNodes) visit(item, "p", authorLine);
        flush("p", { authorLine });
        return;
      }
      if (tag === "br") {
        pending.push(schema.node("locked", { id: -1, text: "\n", jump: false, hardBreak: authoredHtml }));
        return;
      }
      if (!child.matches(structural)) {
        for (const item of child.childNodes) visit(item, textBlock, authorLine);
        return;
      }
      flush(textBlock);
      if (tag === "table") {
        if (child.caption) visit(child.caption);
        const rows = [];
        for (const tr of child.rows) {
          if (tr.closest(omit)) continue;
          const cells = [...tr.cells].filter(c => !c.matches(omit)).map(c =>
            schema.node(c.localName, { colspan: c.colSpan, rowspan: c.rowSpan, align: cellAlignment(c) }, blocks(c)));
          if (cells.length) rows.push(schema.node("row", null, cells));
        }
        if (rows.length) out.push(schema.node("table", null, rows));
      } else if (tag === "ul" || tag === "ol") {
        const items = [...child.children].filter(c => c.matches("li") && !c.matches(omit))
          .map(c => {
            if (c.classList.contains("ltx_bibitem")) return schema.node("li", { bibliography: true }, blocks(c));
            const task = tasks.describe(c);
            const attrs = task && { taskState: task.state,
              taskTarget: task.target ? jumps.push(task.target) - 1 : null };
            return schema.node("li", attrs, blocks(c));
          });
        const attrs = tag === "ul" ? { bibliography: child.classList.contains("ltx_biblist") } : null;
        if (items.length) out.push(schema.node(tag, attrs, items));
      } else if (child.matches("section.ltx_bibliography")) {
        out.push(schema.node("bibliography", null, blocks(child)));
      } else if (tag === "blockquote") out.push(schema.node(tag, null, blocks(child)));
      else if (/^(p|h[1-6]|figcaption|caption|pre)$/.test(tag)) {
        const label = tag === "caption" ? "figcaption" : tag;
        for (const item of child.childNodes) visit(item, label);
        const edge = edges?.get(child);
        if (tag === "pre") {
          const target = codeBlocks.get(child);
          const jump = target ? jumps.push(target) - 1 : null;
          out.push(schema.node("pre", { jump }, pending));
          pending = [];
        } else if (edge != null) {
          const paragraph = takeBlock("p");
          landings.set(paragraph, edge);
          out.push(paragraph);
        } else flush(label);
      } else out.push(...blocks(child));
    }
    for (const child of parent.childNodes) visit(child);
    flush();
    return out.length ? out : [schema.node("p")];
  }
  const projectedBlocks = blocks(doc.body);
  let modelBlocks = projectedBlocks;
  if (supportsQuartoWindowing(project)) {
    modelBlocks = [];
    const canGroup = node => {
      if (node.type !== schema.nodes.p || node.attrs.standaloneImage || node.attrs.authorLine != null) return false;
      let safe = true;
      node.descendants(child => {
        if (child.type === schema.nodes.richInline || child.type === schema.nodes.richBlock ||
            child.type === schema.nodes.pre ||
            (child.type === schema.nodes.locked && jumps[child.attrs.id]?.sourceObject) ||
            child.marks.some(mark => mark.type === schema.marks.sourceObject)) safe = false;
      });
      return safe;
    };
    for (let i = 0; i < projectedBlocks.length;) {
      if (!canGroup(projectedBlocks[i])) {
        modelBlocks.push(projectedBlocks[i++]);
        continue;
      }
      let end = i;
      while (end < projectedBlocks.length && canGroup(projectedBlocks[end])) end++;
      if (end - i < 40) modelBlocks.push(...projectedBlocks.slice(i, end));
      else for (let at = i; at < end; at += 40)
        modelBlocks.push(schema.node("visualWindow", null, projectedBlocks.slice(at, Math.min(at + 40, end))));
      i = end;
    }
  }
  const model = schema.node("doc", null, modelBlocks);
  // Associate a single drawing between unique, current-file source runs.
  // Edits before the drawing rebase its bounds with the other jump targets.
  let left = null, formula = null;
  function boundary(right) {
    if (formula != null && formula >= 0 && (left || right)) {
      jumps[formula] = { ...jumps[formula], math: true, file: active, from: left?.to ?? 0,
        to: right?.from ?? project.texts[active].length, left: !!left, right: !!right };
    }
    left = right;
    formula = null;
  }
  model.descendants((n, pos) => {
    if ((n.type === schema.nodes.richInline || n.type === schema.nodes.richBlock) && n.attrs.jump != null) {
      // A LaTeX image with verified caption provenance owns its entire float.
      // Its opening is a right boundary, not a second possible equation.
      const target = jumps[n.attrs.jump];
      if (latex && imageAtoms.has(n) && target?.file === active) boundary(target);
      else formula = formula == null && (!target || "tex" in target) ? n.attrs.jump : -1;
    }
    const owner = owners.get(n);
    if (owner) boundary(owner);
    if (owner) intervals.push(Object.assign(owner, { lo: pos, hi: pos + n.nodeSize }));
  });
  boundary(null);
  if (landings.size) {
    model.forEach((node, pos) => {
      const edge = landings.get(node);
      if (!edge) return;
      function landing(offset, at, id) {
        intervals.push({ file: active, from: offset, to: offset, lo: at, hi: at,
          origin: "literal", callEdge: true, marks: [schema.mark("run", { id })] });
      }
      if (edge.before != null && node.firstChild?.type === schema.nodes.locked)
        landing(edge.before, pos + 1, 0);
      if (edge.after != null) landing(edge.after, pos + 1 + node.content.size, node.childCount);
    });
    intervals.sort((a, b) => a.lo - b.lo);
  }
  return { model, intervals, jumps };
}

// Only our encoder can introduce these gaps inside a verified literal.
// Exclude every escaped glyph from editable positions. An empty suffix
// still owns the insertion point immediately after a terminal escape.
function splitLiteral(r, from, start, gaps) {
  const pieces = [];
  let lo = r.lo, source = r.from;
  for (const gap of gaps) {
    const hi = from + gap.at, to = start + gap.source;
    if (lo < hi) pieces.push({ ...r, lo, hi, from: source, to });
    lo = hi + 1;
    source = to + gap.length;
  }
  pieces.push({ ...r, lo, from: source });
  return pieces;
}

function isVisualTextblock($pos) {
  return $pos.depth === 1 || ($pos.depth === 2 && $pos.node(1).type === schema.nodes.visualWindow);
}

export function surface(host, { onEdit, onEditRejected = null, onLockedInput = null, onLockedBackspace = null, onSelfLock = null, onHiddenComment = null, objectClipboard = null, onJump = null, onHistory = null, onSelect = null, review = null, source = null, format = null, proofing = "off", dialect = "american" }) {
  let localCaret, lastEscape, partial = false;
  let intervals = [], jumps = [], snapshot, locked = true, pending, disposed = false;
  // Leaves are disjoint and sorted by PM position. For a point selection
  // exactly between adjacent leaves, neither owns an insertion.
  function hit(from, to) {
    let lo = 0, hi = intervals.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (intervals[mid].hi < to) lo = mid + 1;
      else hi = mid;
    }
    // An invisible trailing call shares its screen position with the end
    // of the preceding literal. Insert after the call, never before it.
    const edge = intervals[lo + 1];
    if (from === to && edge?.callEdge && edge.lo === from) return edge;
    const r = intervals[lo];
    // A freshly styled insertion has two visible neighbours but only
    // one source offset matching the caret we just wrote.
    if (from === to && r?.hi === from && edge?.lo === from && localCaret) {
      if (localCaret.file === r.file && localCaret.offset === r.to) return r;
      if (localCaret.file === edge.file && localCaret.offset === edge.from) return edge;
    }
    // At a formatting seam, only choose the plain owner when the source gap
    // is made entirely of delimiters. This keeps typing at `**word**|` out of
    // the closing markers while refusing ambiguous transformed boundaries.
    if (from === to && r?.hi === from && edge?.lo === from && edge.from > r.to && edge.file === r.file && r.to !== edge.from) {
      const gap = snapshot?.texts[r.file]?.slice(Math.min(r.to, edge.from), Math.max(r.to, edge.from));
      const plain = owner => owner.origin === "literal" && owner.marks?.every(mark => mark.type.name === "run");
      if (gap && /^[*_~`\[\](){}<>]+$/.test(gap) && plain(r) !== plain(edge)) return plain(r) ? r : edge;
    }
    if (!r || r.lo > from || (from === to && intervals[lo + 1]?.lo === from && intervals[lo + 1].from !== r.to)) return null;
    return r;
  }
  function getSelection(forMark = false) {
    if (disposed) return null;
    if (view.state.selection instanceof AllSelection) {
      // AllSelection includes the PM paragraph boundaries, which have no
      // source owner. Only expose the full range when the visible runs cover
      // one complete paragraph, allowing gaps for inline markup delimiters.
      const { doc } = view.state;
      const file = snapshot?.active || snapshot?.main;
      if (locked || partial || !file || file !== snapshot.main || doc.childCount !== 1 ||
          doc.firstChild.type !== schema.nodes.p || !intervals.length) return null;
      const source = snapshot.texts[file];
      let pos = 1, offset = 0;
      for (const r of intervals) {
        if (r.file !== file || r.origin !== "literal" || r.lo !== pos || r.hi <= pos ||
            r.from < offset || (r.from !== offset && (!offset || !/^[*_~`]+$/.test(source.slice(offset, r.from))))) return null;
        pos = r.hi;
        offset = r.to;
      }
      return pos === doc.content.size - 1 && offset === source.length ? { file, anchor: 0, head: offset } : null;
    }
    const { anchor, head } = view.state.selection;
    // At a delimiter boundary a selection owns the character on its
    // inside. A collapsed insertion still needs an unambiguous owner.
    const direction = Math.sign(head - anchor);
    const left = hit(Math.min(anchor, head), Math.min(anchor, head) + Math.abs(direction));
    const right = hit(Math.max(anchor, head) - Math.abs(direction), Math.max(anchor, head));
    const [a, b] = direction < 0 ? [right, left] : [left, right];
    if (!a || !b || a.file !== b.file || (partial && a !== b)) return null;
    const range = { file: a.file, anchor: a.from + anchor - a.lo, head: b.from + head - b.lo };
    if (!forMark || !direction) return range;
    const { $from, $to, from, to } = view.state.selection;
    if (!$from.sameParent($to)) return null;
    const markSpans = [];
    let covered = from;
    view.state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isInline || covered >= to) return;
      const start = Math.max(pos, from), end = Math.min(pos + node.nodeSize, to);
      if (start !== covered) return;
      const owner = node.isText ? hit(start, end) : null;
      const gap = node.type === schema.nodes.locked ? jumps[node.attrs.id] : null;
      if (owner?.file === range.file) {
        markSpans.push({ from: owner.from + start - owner.lo, to: owner.from + end - owner.lo });
      } else if (gap?.markSpace && gap.file === range.file) {
        markSpans.push({ from: gap.from, to: gap.to, markSpace: true });
      } else return;
      covered = end;
    });
    return covered === to ? { ...range, markSpans } : null;
  }
  function locate(file, offset, ranges = intervals) {
    const matches = ranges.filter(r => r && r.file === file && r.from <= offset && offset <= r.to);
    // Separate compiler emissions can meet at the same mapped point.
    const positions = new Set(matches.map(r => r.lo + offset - r.from));
    return positions.size === 1 ? positions.values().next().value : null;
  }
  function sourceRange(from, to) {
    if (!snapshot || from >= to) return null;
    const first = hit(from, from + 1);
    const last = hit(to - 1, to);
    if (!first || !last || first !== last || first.origin !== "literal" || first.file !== (snapshot.active || snapshot.main)) return null;
    const sourceText = snapshot.texts[first.file];
    const sourceFrom = first.from + from - first.lo;
    const sourceTo = first.from + to - first.lo;
    if (sourceFrom < first.from || sourceTo > first.to || sourceText.slice(sourceFrom, sourceTo) !== view.state.doc.textBetween(from, to, "\n", "\n")) return null;
    return { file: first.file, from: sourceFrom, to: sourceTo };
  }
  // Keep typing in an unchanged literal while a peer's other edits compile.
  // Drop changed runs and all derived object targets until the next projection.
  function rebaseRemote(before, after, map) {
    if (locked || disposed || !snapshot || view.composing) return false;
    const file = snapshot.active || snapshot.main;
    const { from, to } = view.state.selection;
    const owner = hit(from, to);
    if (snapshot.texts[file] !== before || owner?.file !== file || !map(owner.from, owner.to) ||
        before.slice(owner.from, owner.to) !== view.state.doc.textBetween(owner.lo, owner.hi)) return false;
    const mapped = [];
    for (const run of intervals) {
      const range = run.file === file && map(run.from, run.to);
      if (range) mapped.push({ ...run, ...range });
    }
    intervals = mapped;
    jumps = [];
    lastEscape = pending = null;
    snapshot.texts[file] = after;
    partial = true;
    if (localCaret) {
      const moved = map(localCaret.offset, localCaret.offset);
      localCaret = moved ? { file, offset: moved.from } : null;
    }
    return true;
  }
  function rebase(r, a, b, insert, to, visual) {
    lastEscape = null;
    pending = null;
    const old = snapshot.texts[r.file];
    snapshot.texts[r.file] = old.slice(0,a) + insert + old.slice(b);
    const native = insert.length - (b - a);
    if (native || visual) for (const other of intervals) {
      if (other === r) continue;
      if (other.lo >= to) { other.lo += visual; other.hi += visual; }
      if (other.file === r.file && other.from >= b) { other.from += native; other.to += native; }
    }
    for (let i = 0; i < jumps.length; i++) {
      const j = jumps[i];
      if (!j || j.file !== r.file || j.to <= a) continue;
      if (j.from >= b) { j.from += native; j.to += native; }
      else jumps[i] = null;
    }
  }
  // Project only the structural change locally. A compiler may omit an
  // empty paragraph or item, but typing must already have a native owner.
  function startList(format, name) {
    const { selection, tr } = view.state;
    const { $head } = selection;
    if (locked || !selection.empty || !isVisualTextblock($head) || $head.parent.type !== schema.nodes.p ||
        $head.parent.content.size) return false;
    const r = hit($head.pos, $head.pos);
    if (!r || r.lo !== r.hi || r.from !== r.to || r.callEdge) return false;
    const plan = emptyList(snapshot.texts[r.file], format, r.from, name);
    if (!plan) return false;
    const list = name === "bullet" ? schema.nodes.ul : schema.nodes.ol;
    tr.replaceWith($head.before(), $head.after(), list.create(null, schema.nodes.li.create(null, $head.parent)));
    const pos = $head.pos + 2;
    tr.setSelection(TextSelection.create(tr.doc, pos));
    if (!onEdit({ file: r.file, changes: plan.changes, isolateUndo: true }, false)) return false;
    const { from, to, insert } = plan.changes[0];
    rebase(r, from, to, insert, $head.pos, 4);
    r.lo = r.hi = pos;
    r.from = r.to = plan.caret.head;
    localCaret = { file: r.file, offset: r.from };
    view.updateState(view.state.apply(tr.scrollIntoView()));
    view.focus();
    return true;
  }
  function projectHeading(name, file, plan) {
    const { selection, storedMarks, tr } = view.state;
    const { $from, $to, anchor, head } = selection;
    if (formatFor(snapshot, file) !== "quarto" || !isVisualTextblock($from) || !isVisualTextblock($to) || !$from.sameParent($to) ||
        !/^(?:p|h[1-6])$/.test($from.parent.type.name) ||
        (name !== "paragraph" && !/^h[1-6]$/.test(name))) return null;
    // A Q2 document title is source metadata with a generated heading.
    if (intervals.some(r => r.origin === "q2-title" && r.lo >= $from.start() && r.hi <= $from.end())) return null;
    const native = new StepMap(plan.changes.flatMap(c => [c.from, c.to - c.from, c.insert.length]));
    const mapped = [];
    for (const run of intervals) {
      if (run.file !== file) {
        mapped.push(run);
        continue;
      }
      const from = native.map(run.from), to = native.map(run.to, -1);
      if (to - from === run.hi - run.lo &&
          plan.source.slice(from, to) === snapshot.texts[file].slice(run.from, run.to)) {
        mapped.push({ ...run, from, to });
      } else if (run.lo >= $from.start() && run.hi <= $from.end()) return null;
    }
    if (locate(file, plan.caret.anchor, mapped) !== anchor ||
        locate(file, plan.caret.head, mapped) !== head) return null;

    // Changing the block type leaves inline positions intact.
    tr.setBlockType($from.pos, $to.pos, schema.nodes[name === "paragraph" ? "p" : name]);
    if (!tr.docChanged) return null;
    tr.setSelection(TextSelection.create(tr.doc, anchor, head)).setStoredMarks(storedMarks);
    if (onEdit({ file, changes: plan.changes, isolateUndo: true }, false) !== true) return false;
    intervals = mapped;
    jumps = jumps.map(j => {
      if (!j || j.file !== file) return j;
      const from = native.map(j.from), to = native.map(j.to, -1);
      return to >= from && plan.source.slice(from, to) === snapshot.texts[file].slice(j.from, j.to)
        ? { ...j, from, to } : null;
    });
    snapshot.texts[file] = plan.source;
    pending = lastEscape = null;
    localCaret = selection.empty ? { file, offset: plan.caret.head } : null;
    view.updateState(view.state.apply(tr.scrollIntoView()));
    view.focus();
    return true;
  }
  function boundaryEdit(action) {
    if (disposed || locked || view.composing) return false;
    // Include the neighbouring wrapper when joining its first or last paragraph.
    const initial = view.state.selection.$head;
    const adjacent = initial.depth === 1 && action !== "split" &&
      (action === "join" ? view.state.doc.resolve(initial.before()).nodeBefore : view.state.doc.resolve(initial.after()).nodeAfter);
    if (adjacent?.type === schema.nodes.visualWindow ||
        (initial.depth === 2 && initial.node(1).type === schema.nodes.visualWindow)) {
      const from = initial.before() - (action === "join" ? 2 : 0);
      const to = initial.after() + (action === "next" ? 2 : 0);
      if (!unwrapVisualWindows(from, to)) return false;
    }
    const { empty, $head } = view.state.selection;
    const item = $head.depth === 3 && $head.node(2).type === schema.nodes.li;
    if (!empty || (!item && !isVisualTextblock($head)) || !/^(?:p|h[1-6])$/.test($head.parent.type.name)) return false;
    const r = hit($head.pos, $head.pos);
    if (!r || r.inlineCode ||
        snapshot.texts[r.file].slice(r.from, r.to) !== view.state.doc.textBetween(r.lo, r.hi)) return false;
    const file = r.file, offset = r.from + $head.pos - r.lo;
    if (partial && action !== "split") {
      // A peer may have put text between the blocks that the DOM does not show.
      const at = action === "join" ? $head.before() - 1 : $head.after() + 1;
      const other = !item && hit(at, at);
      if (!other || other.file !== file) return false;
      const text = snapshot.texts[file];
      const [a, b] = action === "join" ? [other.to, r.from] : [r.to, other.from];
      if (a > b || !/^\s*$/.test(text.slice(a, b)) ||
          text.slice(other.from, other.to) !== view.state.doc.textBetween(other.lo, other.hi)) return false;
    }
    const append = action === "split" && !item && $head.pos === $head.end();
    const title = r.origin === "q2-title";
    const after = append && (title ? q2TitleParagraph(snapshot.texts[file], r) : paragraphAfter(snapshot, file, offset));
    if (title && !after) return false;
    if (action !== "split" && !item) {
      const neighbor = action === "next" ? $head.after() + 1 : $head.before() - 1;
      if (hit(neighbor, neighbor)?.origin === "q2-title") return false;
    }
    const plan = after ? { changes: [{ from: after.at, to: after.at, insert: after.insert, expected: "" }],
      source: snapshot.texts[file].slice(0, after.at) + after.insert + snapshot.texts[file].slice(after.at),
      caret: after.caret } : structure(snapshot, file, offset, action);
    if (!plan) return false;
    const tr = view.state.tr;
    let pos, caret = plan.caret;
    if (plan.result === "paragraph") {
      if (!item || $head.node(2).childCount !== 1) return false;
      const range = $head.blockRange($head, parent => parent.type === schema.nodes.li);
      if (!range) return false;
      tr.lift(range, 0);
      pos = tr.mapping.map($head.pos);
    } else if (action === "split") {
      if (append) {
        tr.insert($head.after(), schema.nodes.p.create());
        pos = $head.after() + 1;
      } else {
        // A split copies node attributes by default. Never give the new
        // checkbox the original item's source target while awaiting a run.
        const task = item && $head.node(2).attrs.taskState;
        const after = task ? [{ type: schema.nodes.li, attrs: { taskState: "todo" } },
          { type: $head.parent.type }] : undefined;
        tr.split($head.pos, item ? 2 : 1, after);
        // Enter at the start creates a new, empty left paragraph. Give it
        // its own writable source position before the inserted separator.
        // Compilers omit empty paragraphs, so keep that landing selected.
        const [change] = plan.changes;
        const before = !item && !$head.parentOffset && $head.parent.type === schema.nodes.p &&
          plan.changes.length === 1 && change.from === change.to && change.from === offset;
        pos = tr.mapping.map($head.pos, before ? -1 : 1);
        if (before) caret = change.from;
      }
    } else {
      if (item) return false;
      const at = action === "next" ? $head.after() : $head.before();
      const { nodeBefore, nodeAfter } = tr.doc.resolve(at);
      if (plan.result === "mergeList") {
        if (!nodeBefore || $head.parent.content.size || !["ul", "ol"].includes(nodeBefore.type.name)) return false;
        tr.delete(at, $head.after());
        const next = tr.doc.resolve(at).nodeAfter;
        if (next?.type === nodeBefore.type) tr.join(at);
        pos = at - 3;
      } else {
        if (!nodeBefore?.isTextblock || !nodeAfter?.isTextblock) return false;
        tr.join(at);
        pos = at - 1;
      }
    }
    if (pos < 0 || !tr.doc.resolve(pos).parent.isTextblock) return false;
    tr.setSelection(TextSelection.create(tr.doc, pos));
    const native = new StepMap(plan.changes.flatMap(c => [c.from, c.to - c.from, c.insert.length]));
    const mapped = [];
    for (const old of intervals) {
      const pieces = action === "split" && old === r && old.lo < $head.pos && $head.pos < old.hi ?
        [{ ...old, hi: $head.pos, to: offset }, { ...old, lo: $head.pos, from: offset }] : [old];
      for (const piece of pieces) {
        const lo = tr.mapping.map(piece.lo), hi = tr.mapping.map(piece.hi, -1);
        const from = native.map(piece.from), to = native.map(piece.to, -1);
        if (hi > lo && to - from === hi - lo && plan.source.slice(from, to) === tr.doc.textBetween(lo, hi))
          mapped.push({ ...piece, lo, hi, from, to });
      }
    }
    if (!tr.selection.$head.parent.content.size) {
      mapped.push({ file, from: caret, to: caret, lo: pos, hi: pos,
        marks: [schema.mark("run", { id: 0 })], origin: "literal" });
      mapped.sort((a,b) => a.lo - b.lo);
    }
    if (!mapped.some(m => m.lo <= pos && pos <= m.hi && m.from + pos - m.lo === caret)) return false;
    if (onEdit({ file, changes: plan.changes, isolateUndo: true }, false) !== true) return false;
    intervals = mapped;
    jumps = jumps.map(j => {
      if (!j || j.file !== file) return j;
      if (plan.changes.some(c => c.from < j.to && c.to > j.from)) return null;
      return { ...j, from: native.map(j.from), to: native.map(j.to, -1) };
    });
    snapshot.texts[file] = plan.source;
    pending = lastEscape = null;
    // Compilers omit the new empty block, so even a partial projection has to
    // stay until something is typed into it.
    localCaret = { file, offset: caret, keep: !tr.selection.$head.parent.content.size };
    view.updateState(view.state.apply(tr.scrollIntoView()));
    return true;
  }
  function deleteTransformedGlyph() {
    const selection = view.state.selection, head = selection.$head;
    if (locked || partial || disposed || view.composing || !snapshot || !selection.empty ||
        !head.nodeBefore || head.nodeBefore.type !== schema.nodes.locked) return false;
    const jump = jumps[head.nodeBefore.attrs.id];
    // The jump follows edits made since the last compile; its glyphEdit does not.
    const change = jump?.glyphEdit && { ...jump.glyphEdit, from: jump.from, to: jump.to };
    const file = snapshot?.active || snapshot?.main;
    if (!change || jump.duplicate || change.file !== file || head.nodeBefore.attrs.text !== change.rendered ||
        snapshot.texts[file].slice(change.from, change.to) !== change.expected) return false;
    if (onEdit({ file, from: change.from, to: change.to, insert: "", isolateUndo: true }, false) !== true) return true;
    lockAt(change.from);
    return true;
  }
  function unwrapVisualWindows(from, to) {
    const doc = view.state.doc, windows = [];
    doc.forEach((node, pos) => {
      if (node.type === schema.nodes.visualWindow && pos < to && pos + node.nodeSize > from)
        windows.push({ node, pos });
    });
    if (!windows.length) return null;
    const tr = view.state.tr;
    for (let i = windows.length - 1; i >= 0; i--) {
      const { node, pos } = windows[i];
      const range = tr.doc.resolve(pos + 1).blockRange(tr.doc.resolve(pos + node.nodeSize - 1));
      const target = range && liftTarget(range);
      if (target == null) return null;
      tr.lift(range, target);
    }
    intervals = intervals.map(r => ({ ...r, lo: tr.mapping.map(r.lo), hi: tr.mapping.map(r.hi, -1) }));
    view.updateState(view.state.apply(tr));
    return tr.mapping;
  }
  function replaceParagraphs($from, $to, text) {
    if (partial || view.composing) return false;
    // A heading, item, cell or marked-up paragraph holds one line.
    const oneLine = () => $from.sameParent($to) && /[\r\n]/.test(text) &&
      applyEditInternal($from.pos, $to.pos, text.replace(/(?:\r\n?|\n)+/g, " "), null, false);
    if (!isVisualTextblock($from) || !isVisualTextblock($to)) return oneLine();
    const mapping = $from.depth !== 1 || $to.depth !== 1 ||
      ($from.index(0) !== $to.index(0) && supportsQuartoWindowing(snapshot))
      ? unwrapVisualWindows($from.pos, $to.pos) : null;
    if (mapping) {
      $from = view.state.doc.resolve(mapping.map($from.pos));
      $to = view.state.doc.resolve(mapping.map($to.pos));
    }
    if ($from.depth !== 1 || $to.depth !== 1) return oneLine();
    const { doc, tr } = view.state;
    const lo = $from.before(), hi = $to.after(), file = snapshot.active || snapshot.main;
    const rows = [];
    const owners = intervals.filter(r => r.lo >= lo && r.hi < hi);
    let index = 0;
    for (let pos = lo; pos < hi;) {
      const node = doc.nodeAt(pos);
      if (node.type !== schema.nodes.p) return oneLine();
      const start = owners[index]?.from, end = pos + 1 + node.content.size;
      let cursor = pos + 1;
      do {
        const r = owners[index++];
        if (!r || r.file !== file || r.lo !== cursor || r.hi > end || r.origin !== "literal" ||
            r.callEdge || r.marks.length !== 1 || r.from !== start + cursor - pos - 1 ||
            r.to - r.from !== r.hi - r.lo) return oneLine();
        cursor = r.hi;
      } while (cursor < end);
      const stop = start + node.content.size;
      if (snapshot.texts[file].slice(start, stop) !== node.textContent) return oneLine();
      rows.push({ from: start, to: stop });
      pos += node.nodeSize;
    }
    if (index !== owners.length) return oneLine();
    const plan = paragraphSplice(snapshot, rows, rows[0].from + $from.parentOffset,
      rows.at(-1).from + $to.parentOffset, text);
    if (!plan) return oneLine();

    const marks = [schema.mark("run", { id: 0 })];
    const nodes = plan.parts.map(part => schema.node("p", null,
      part.text ? schema.text(part.text, marks) : null));
    tr.replaceWith(lo, hi, nodes);
    const delta = tr.doc.content.size - doc.content.size;
    const caret = hi + delta - 1 - ($to.parent.content.size - $to.parentOffset);
    tr.setSelection(TextSelection.create(tr.doc, caret));
    const { from, to, insert } = plan;
    if (!onEdit({ file, from, to, insert, isolateUndo: true }, false)) return false;
    intervals = intervals.filter(r => r.lo < lo || r.lo >= hi);
    rebase({ file }, from, to, insert, hi, delta);
    let pos = lo + 1;
    for (const part of plan.parts) {
      const r = { lo: pos, hi: pos + part.text.length, file, from: part.from, to: part.to,
        origin: "literal", marks };
      intervals.push(...splitLiteral(r, pos, part.from, part.gaps));
      pos = r.hi + 2;
    }
    intervals.sort((a, b) => a.lo - b.lo);
    localCaret = { file, offset: plan.caret };
    view.updateState(view.state.apply(tr.scrollIntoView()));
    return true;
  }
  // Hand a verified multi-run selection to the existing native replacement
  // planner. The source is submitted as one structural change and the next
  // compiler projection rebuilds all intervals; Visual does not guess how
  // formatting delimiters should be rewritten.
  function replaceWithNativePlan(from, to, text) {
    const selection = getSelection(true);
    const file = snapshot.active || snapshot.main;
    if (partial || view.state.selection.from !== from || view.state.selection.to !== to || !selection || selection.file !== file || selection.anchor === selection.head) return false;
    const a = Math.min(selection.anchor, selection.head), b = Math.max(selection.anchor, selection.head);
    try {
      if (selection.markSpans.some((span, i, spans) =>
          span.from < (i ? spans[i - 1].to : a) || span.to > b)) return false;
      const parsed = parseDocument(snapshot.texts[file], formatFor(snapshot, file));
      const fields = parsed.fields.filter(field => field.id && field.from < b && field.to > a);
      const pieces = fields.map(field => ({ id: field.id,
        from: Math.max(0, a - field.from), to: Math.min(field.to, b) - field.from }));
      const plan = planReplaceRange(parsed, { pieces, from: a, to: b, text });
      if (!plan || onEdit({ file, changes: plan.changes, isolateUndo: true,
        clipboardCaret: { from: plan.caret, to: plan.caret } }, false) !== true) return false;
      lock();
      return true;
    } catch {
      return false;
    }
  }
  function applyEditInternal(from, to, text, input, direct) {
    if (disposed || locked || !Number.isInteger(from) || !Number.isInteger(to) || from > to || typeof text !== "string") return false;
    if (from < to && !partial && !hit(from, to)) {
      const file = snapshot.active || snapshot.main;
      const left = hit(from, from + 1), right = hit(to - 1, to);
      if (left?.file === file && right?.file === file && left.to < right.from) {
        const span = hiddenComment(snapshot.texts[file], formatFor(snapshot, file), left.to, right.from);
        if (span) {
          onHiddenComment?.(span, text);
          return false;
        }
      }
    }
    const doc = view.state.doc;
    if (/[\r\n]/.test(text) || (from < to && !doc.resolve(from).sameParent(doc.resolve(to))))
      return replaceParagraphs(doc.resolve(from), doc.resolve(to), text);
    // One-step inverse only for a freshly inserted, locally owned escape.
    // Its source characters are deliberately outside the literal runs.
    const undo = !text && lastEscape && from === lastEscape.at && to === from + 1 &&
      view.state.selection.empty && view.state.selection.head === to ? lastEscape : null;
    const r = undo ? undo.range : hit(from, to) ??
      (!partial && from === to && text && emptyCellRun(snapshot, view.state.doc.resolve(from), intervals));
    if (!r) return from < to && replaceWithNativePlan(from, to, text);
    const old = snapshot.texts[r.file];
    const { $head } = view.state.selection;
    const replacementEnd = from + text.length;
    // The browser's diff can retain part of the selection as an unchanged
    // prefix or suffix. Minimize the write without moving the DOM caret.
    if (input && from < to && text) {
      const previous = view.state.doc.textBetween(from, to);
      let start = 0, end = 0;
      const limit = Math.min(previous.length, text.length);
      while (start < limit && previous[start] === text[start]) start++;
      if (start && /[\uDC00-\uDFFF]/.test(previous[start] ?? "")) start--;
      while (end < limit - start && previous.at(-1 - end) === text.at(-1 - end)) end++;
      if (end && /[\uDC00-\uDFFF]/.test(previous.at(-end))) end--;
      from += start;
      to -= end;
      text = text.slice(start, text.length - end);
    }
    const a = r.from + from - r.lo, b = undo ? a + undo.insert.length : r.from + to - r.lo;
    if (undo) {
      if (undo.source !== old || old.slice(a, b) !== undo.insert ||
          view.state.doc.textBetween(from, to) !== undo.char) return false;
    } else {
      if (/[\uDC00-\uDFFF]/.test(old[a] ?? "") || /[\uDC00-\uDFFF]/.test(old[b] ?? "")) return false;
      const start = $head.start();
      const literal = $head.parent.isTextblock && r.lo >= start && r.hi <= $head.end()
        ? $head.parent.textBetween(r.lo - start, r.hi - start)
        : doc.textBetween(r.lo, r.hi);
      if (old.slice(r.from, r.to) !== literal) return false;
    }
    if (!text && from === r.lo && to === r.hi &&
        (r.marks.length > 1 || r.protectEmpty || r.origin === "argument")) return false;
    const insert = encode(snapshot, r.file, a, b, text, r);
    if (insert == null) return false;
    const tr = view.state.tr;
    const { storedMarks } = view.state;
    const heading = r.from === r.to && !$head.parent.content.size && /^h([1-6])$/.exec($head.parent.type.name);
    const style = r.origin !== "q2-title" && from === to && insert === text && (heading
      ? headingEnvelope(formatFor(snapshot, r.file), old, a, text, Number(heading[1]))
      : storedMarks && typingEnvelope(formatFor(snapshot, r.file), old, a, text, r, storedMarks));
    if (style) {
      const marks = heading ? r.marks : [
        ...storedMarks.filter(mark => mark.type.name !== "run"),
        ...r.marks.filter(mark => mark.type.name === "run"),
      ];
      const { start, end: stop = start, insert, prefix } = style;
      if (partial && (start < r.from || stop > r.to)) return false;
      if (onEdit({ file: r.file, from: start, to: stop, insert, isolateUndo: true }, false) !== true) return false;
      const caret = from + text.length, end = start + prefix + text.length;
      tr.replaceWith(from, to, schema.text(text, marks));
      tr.setSelection(TextSelection.create(tr.doc, caret));
      rebase(r, start, stop, insert, to, text.length);
      const parts = [];
      if (r.lo < from) parts.push({ ...r, hi: from, to: a });
      parts.push({ file: r.file, lo: from, hi: caret, from: start + prefix, to: end, marks, origin: "literal" });
      if (r.hi > from) parts.push({ ...r, lo: caret, hi: r.hi + text.length,
        from: a + insert.length, to: r.to + insert.length });
      intervals.splice(intervals.indexOf(r), 1, ...parts);
      localCaret = { file: r.file, offset: end };
      view.updateState(view.state.apply(tr));
      return true;
    }
    if (text) tr.replaceWith(from, to, schema.text(text, r.marks));
    else tr.delete(from, to);
    const selection = input?.selectionSet && input.selection;
    const caret = from + text.length;
    const runEnd = r.hi + caret - to;
    if (selection instanceof TextSelection && (selection.empty
      ? selection.head >= r.lo && selection.head <= runEnd
      : selection.from >= from && selection.to <= replacementEnd))
      tr.setSelection(TextSelection.create(tr.doc, selection.anchor, selection.head));
    else tr.setSelection(TextSelection.create(tr.doc, replacementEnd));
    if (storedMarks && text && !text.trim() && from === to) tr.setStoredMarks(storedMarks);
    if (!text && from === to) {
      view.updateState(view.state.apply(tr));
      return true;
    }
    if (onEdit({ file: r.file, from: a, to: b, insert }, direct) !== true) return false;
    if (undo) intervals.splice(undo.index, undo.count, r);
    const native = insert.length - (b - a), visual = text.length - (to - from);
    rebase(r, a, b, insert, to, visual);
    r.to += native;
    r.hi += visual;
    const literal = r.origin === "literal";
    const gaps = literal && insert !== text && literalGaps(snapshot, r.file, text, insert);
    const split = gaps && splitLiteral(r, from, a, gaps);
    if (split) {
      const index = intervals.indexOf(r);
      intervals.splice(index, 1, ...split);
      if (from === to && text.length === 1) lastEscape = {
        index, count: split.length, range: r, at: from, char: text, insert, source: snapshot.texts[r.file],
      };
    }
    // A verified argument can share a visible boundary with unrelated
    // prose after its closing brace. Continue typing inside the argument.
    const head = tr.selection.head;
    localCaret = (literal || r.origin === "argument" || r.origin === "q2-title") && (head <= from || head >= caret || insert === text)
      ? { file: r.file, offset: head < caret ? a + head - from : a + insert.length + head - caret }
      : null;
    view.updateState(view.state.apply(tr));
    if ((insert !== text && !split) || (!literal && r.hi === r.lo))
      lockAt(head < caret ? a : a + insert.length + head - caret);
    return true;
  }
  function applyEdit(from, to, text, input, direct) {
    const accepted = applyEditInternal(from, to, text, input, direct);
    if (!accepted) onEditRejected?.({ reason: "pm_edit_not_applied", from, to, text, direct });
    return accepted;
  }
  function edit(from, to, text, input = null) {
    return applyEdit(from, to, text, input, false);
  }
  function jumpRange(jump, { pencil = false, callOnly = false } = {}) {
    if (locked || disposed || !snapshot || !onJump || !jump || jump.duplicate) return null;
    let range;
    if (jump.sourceObject) {
      if (snapshot.texts[jump.file]?.slice(jump.from, jump.to) !== jump.raw) return null;
      range = { file: jump.file, from: jump.from, to: jump.to };
    } else if (!jump.math) range = typstCallRange(jump, snapshot, callOnly);
    else if (!pencil) range = mathRange(jump, snapshot);
    else if (jump.pencilMath) range = {
      file: jump.file,
      from: jump.from + jump.pencilMath.start,
      to: jump.from + jump.pencilMath.end,
    };
    if (!range || range.file !== (snapshot.active || snapshot.main)) return null;
    const source = snapshot.texts[range.file];
    if (!source || !Number.isInteger(range.from) || !Number.isInteger(range.to) ||
        range.from < 0 || range.to > source.length || range.from >= range.to ||
        !source.slice(range.from, range.to).trim()) return null;
    return range;
  }
  let pencilDoc, pencilJumps, pencils;
  // ProseMirror reuses unchanged blocks. Remember blocks without any
  // potential widgets so ordinary typing doesn't revisit their inline nodes.
  let blocksWithoutPencils = new WeakSet(), pencilFile;
  function pencilDecorations(state) {
    if (locked || disposed || !snapshot || !onJump || !jumps.length) return DecorationSet.empty;
    const file = snapshot.active || snapshot.main;
    if (pencilJumps !== jumps || pencilFile !== file) {
      blocksWithoutPencils = new WeakSet();
      pencilFile = file;
    } else if (pencilDoc === state.doc) return pencils;
    const targets = [];
    const counts = new Map();
    const seenObjects = new Set();
    const callPencils = /\.typ$/i.test(file);
    function collect(node, pos) {
      const rich = node.type === schema.nodes.richBlock || node.type === schema.nodes.richInline ||
        node.type === schema.nodes.pre;
      const lockedText = node.type === schema.nodes.locked && node.attrs.jump && node.attrs.text.trim();
      const sourceObject = node.marks.find(mark => mark.type === schema.marks.sourceObject);
      if (!rich && !lockedText && !sourceObject) return false;
      const id = sourceObject?.attrs.id ?? (rich ? node.attrs.jump : node.attrs.id);
      if (sourceObject) {
        if (seenObjects.has(id)) return true;
        seenObjects.add(id);
      }
      const jump = jumps[id];
      const sourceKind = jump?.sourceObject;
      // Plain locked runs only support Typst call pencils. Rebasing can
      // shift or remove a jump but cannot change its file or kind.
      if (!rich && !sourceObject && (jump?.file !== file || (!callPencils && !sourceKind && !jump.math)))
        return false;
      const range = jumpRange(jump, { pencil: true, callOnly: Boolean(lockedText) });
      if (!range) return true;
      const key = `${range.file}:${range.from}:${range.to}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      targets.push({ id, pos, key, block: node.isBlock, sourceKind, callOnly: Boolean(lockedText) });
      return true;
    }
    state.doc.forEach((block, pos) => {
      if (blocksWithoutPencils.has(block)) return;
      let candidate = collect(block, pos);
      block.descendants((node, offset) => {
        if (collect(node, pos + 1 + offset)) candidate = true;
      });
      if (!candidate) blocksWithoutPencils.add(block);
    });
    const decorations = targets.filter(({ key }) => counts.get(key) === 1)
      .map(({ id, pos, block, sourceKind, callOnly }) => Decoration.widget(pos, () => {
        const wrap = document.createElement(block ? "div" : "span");
        wrap.className = block ? "compiler-source-block" : "compiler-source-inline";
        if (sourceKind) {
          wrap.dataset.sourceObject = sourceKind;
          if (sourceKind.startsWith("md-")) wrap.dataset.markdownSource = sourceKind.slice(3);
        }
        const button = document.createElement("button");
        button.className = block ? "pmv2-figure-source" : "pmv2-link-source";
        const jump = jumps[id];
        button.title = sourceKind === "q2-include"
          ? m.markdown_widgets_include_chip({ file: jump?.target ?? "" })
          : m.pm_edit_source();
        button.append(iconElement("pencil"));
        bindSourceControl(button, () => {
          const range = jumpRange(jumps[id], { callOnly });
          if (range) onJump({ ...range, block });
        });
        if (sourceKind === "q2-include") button.setAttribute("aria-label", button.title);
        wrap.append(button);
        return wrap;
      }, { key: `compiler-source:${id}:${block}:${callOnly}:${sourceKind ?? ""}:${jumps[id]?.target ?? ""}`, side: -1, marks: [],
        stopEvent: event => event.target instanceof HTMLButtonElement }));
    pencilDoc = state.doc;
    pencilJumps = jumps;
    pencils = DecorationSet.create(state.doc, decorations);
    return pencils;
  }
  const equations = equationClipboard();
  function copyEquation(current, event) {
    if (!snapshot || locked || disposed) return false;
    const el = selectedEquation(current, '[data-rich="block"][data-equation][data-jump]');
    if (!el) return false;
    const pos = current.posAtDOM(el.parentNode, Array.prototype.indexOf.call(el.parentNode.childNodes, el));
    const node = current.state.doc.nodeAt(pos);
    if (node?.type !== schema.nodes.richBlock || current.nodeDOM(pos) !== el) return false;
    const jump = jumps[node.attrs.jump];
    if (!jump || jump.duplicate) return false;
    const range = jump.math ? mathRange(jump, snapshot) : jump.mathml ? jump : null;
    if (!range || range.file !== (snapshot.active || snapshot.main)) return false;
    const { file, from, to } = range;
    const text = snapshot.texts[file].slice(from, to);
    if (!equations.write(event, text, file)) return false;
    if (event.type === "cut") {
      const tr = current.state.tr.delete(pos, pos + node.nodeSize);
      if (onEdit({ file, from, to, insert: "", isolateUndo: true }, false) === true) {
        rebase({ file }, from, to, "", pos + node.nodeSize, -node.nodeSize);
        localCaret = null;
        current.updateState(current.state.apply(tr));
      }
    }
    return true;
  }
  function pasteEquation(current, event) {
    const moved = objectClipboard?.read(event.clipboardData);
    if (moved) {
      event.preventDefault();
      if (!snapshot || locked || disposed || current.composing || !current.state.selection.empty) return true;
      const file = snapshot.active || snapshot.main;
      const range = getSelection();
      if (range?.file !== file) return true;
      const { $head } = current.state.selection;
      if (hit($head.pos, $head.pos)?.origin === "q2-title") return true;
      const change = objectPaste(snapshot.texts[file], range.head, moved, {
        html: /\.html?$/i.test(file),
        emptyParagraph: isVisualTextblock($head) && $head.parent.type === schema.nodes.p && !$head.parent.content.size,
      });
      if (change && onEdit({ file, changes: [change], isolateUndo: true }, false) === true) lock();
      return true;
    }
    if (!snapshot || locked || disposed) return false;
    const file = snapshot.active || snapshot.main;
    const text = equations.read(event.clipboardData, file);
    if (!text) return false;
    event.preventDefault();
    const { empty, $head } = current.state.selection;
    if (!empty || !isVisualTextblock($head) || $head.parent.content.size) return true;
    const at = getSelection()?.head;
    const change = equationPaste(snapshot.texts[file], at, text, /\.html?$/i.test(file));
    if (change && onEdit({ file, changes: [change], isolateUndo: true }, false) === true) lock();
    return true;
  }
  // The verified source behind a caret or selection inside one plain run of a
  // paragraph, table cell or list item.
  function pasteTarget(current) {
    const { from, to, $from, $to } = current.state.selection;
    const r = hit(from, to);
    if (!r || !snapshot || current.composing || locked || disposed ||
        r.file !== (snapshot.active || snapshot.main) || r.origin !== "literal" ||
        r.callEdge || r.inlineCode || r.marks.length !== 1 ||
        !$from.sameParent($to) || $from.parent.type !== schema.nodes.p) return null;
    const file = r.file, source = snapshot.texts[file];
    if (source.slice(r.from, r.to) !== current.state.doc.textBetween(r.lo, r.hi)) return null;
    const a = r.from + from - r.lo, b = r.from + to - r.lo;
    if ([a, b].some(pos => /[\uDC00-\uDFFF]/.test(source[pos] ?? ""))) return null;
    return { r, file, source, a, b, format: formatFor(snapshot, file) };
  }
  function replaceSource(file, a, b, insert) {
    const native = insert.replace(/\r\n?/g, "\n");
    const change = { from: a, to: b, insert: native, expected: snapshot.texts[file].slice(a, b) };
    return onEdit({ file, changes: [change], isolateUndo: true,
      clipboardCaret: { from: a, to: a + native.length } }, false) === true;
  }
  function pasteRich(current, blocks) {
    const target = pasteTarget(current);
    if (!target) return false;
    const { from, to, $from, $to } = current.state.selection;
    const { r, file, source, format } = target;
    let { a, b } = target;
    const top = isVisualTextblock($from);
    const whole = top && !$from.parentOffset && $to.pos === $from.end() &&
      r.lo === from && r.hi === to &&
      (format === "html"
        ? source.slice(a - 3, a) === "<p>" && source.startsWith("</p>", b)
        : /(?:^|\n[ \t]*\r?\n)$/.test(source.slice(0, a)) &&
          /^(?:$|\r?\n(?:[ \t]*\r?\n|$))/.test(source.slice(b)));
    // A cell or item is one source line: a hard break would end it.
    if (!top) blocks = blocks.map(block => ({ ...block,
      runs: block.runs.map(run => ({ ...run, text: run.text.replace(/[\r\n]+/g, " ") })) }));
    const insert = clipboardSource(format, blocks,
      { whole, before: source.slice(Math.max(0, a - 16), a), after: source.slice(b, b + 2) });
    if (!insert) return false;
    if (whole && format === "html") {
      a -= 3;
      b += 4;
    }
    return replaceSource(file, a, b, insert);
  }
  // The parsed source lines behind the textblock at `$pos`.
  function textblockSpan($pos) {
    if (!snapshot || locked || disposed || partial || !$pos.parent.isTextblock) return null;
    const file = snapshot.active || snapshot.main, source = snapshot.texts[file];
    const runs = [], others = [];
    for (const r of intervals) {
      if (r.file !== file) continue;
      if (r.lo < $pos.start() || r.hi > $pos.end()) others.push(r);
      else if (source.slice(r.from, r.to) === view.state.doc.textBetween(r.lo, r.hi)) runs.push(r);
      else return null;
    }
    const span = textblockSource(source, formatFor(snapshot, file), runs, others);
    if (!span) return null;
    // A displayed formula on the paragraph's own line is drawn as a separate
    // block, so those lines are more than this textblock shows.
    const parent = $pos.node($pos.depth - 1), index = $pos.index($pos.depth - 1);
    if ([index - 1, index + 1].some(i => parent.maybeChild(i)?.type === schema.nodes.richBlock) &&
        /\$\$|\\\[|\\begin\{|\$\s[^$]*\s\$/.test(source.slice(span.from, span.to))) return null;
    return { ...span, file, source, runs };
  }
  // The native source of a selection with markup or objects in it. Each end
  // must be the textblock's edge, unformatted text or a verified formula.
  function selectionSource() {
    const { selection, doc } = view.state;
    const { from, to, $from, $to } = selection;
    if (!(selection instanceof TextSelection) || selection.empty || !$from.sameParent($to)) return null;
    const span = textblockSpan($from);
    if (!span) return null;
    const end = (pos, after) => {
      if (after ? pos === $from.start() : pos === $from.end()) return after ? span.contentFrom : span.contentTo;
      const r = after ? hit(pos, pos + 1) : hit(pos - 1, pos);
      if (r) return r.file === span.file && r.origin === "literal" && r.marks.length === 1
        ? r.from + pos - r.lo : null;
      const node = after ? doc.nodeAt(pos) : doc.resolve(pos).nodeBefore;
      const jump = node?.type === schema.nodes.richInline && jumps[node.attrs.jump];
      const math = jump && jump.math && !jump.duplicate && mathRange(jump, snapshot);
      return math && math.file === span.file ? (after ? math.from : math.to) : null;
    };
    const a = end(from, true), b = end(to, false);
    if (a == null || b == null || !balanced(span.source, span, a, b) ||
        span.runs.some(r => r.lo < to && r.hi > from && (r.to < a || r.from > b)) ||
        [a, b].some(pos => /[\uDC00-\uDFFF]/.test(span.source[pos] ?? ""))) return null;
    return { file: span.file, from: a, to: b };
  }
  // What copying or moving the selection must carry. Null for plain text,
  // which needs no source of its own.
  function markedSelection() {
    const { from, to } = view.state.selection;
    return hit(from, to) ? null : selectionSource();
  }
  let copied;
  function sourceEntry() {
    const range = markedSelection();
    if (!range) return null;
    const { dom, text } = view.serializeForClipboard(view.state.selection.content());
    const marker = `librepaper-source-${crypto.randomUUID()}`;
    // The marker survives both the copy event and the async clipboard.
    const holder = document.createElement("div");
    holder.title = marker;
    holder.innerHTML = dom.innerHTML;
    return { range, text, html: holder.outerHTML, remember() {
      copied = { marker, text, format: formatFor(snapshot, range.file),
        source: snapshot.texts[range.file].slice(range.from, range.to) };
    } };
  }
  function copySelection(current, event) {
    if (copyEquation(current, event)) return true;
    const data = event.clipboardData, entry = data && sourceEntry();
    if (!entry) return false;
    event.preventDefault();
    data.setData("text/plain", entry.text);
    data.setData("text/html", entry.html);
    entry.remember();
    if (event.type === "cut") replaceSource(entry.range.file, entry.range.from, entry.range.to, "");
    return true;
  }
  // Source inserted at a verified offset, adjusted to where it lands.
  function sourceAt(current, $pos, a, b, text, file) {
    const source = snapshot.texts[file], format = formatFor(snapshot, file);
    const cell = ["td", "th"].includes($pos.node($pos.depth - 1).type.name);
    if (!isVisualTextblock($pos) || $pos.parent.type !== schema.nodes.p) text = text.replace(/[ \t]*(?:\r?\n)+[ \t]*/g, " ");
    if (cell && ((format === "markdown" || format === "quarto") && /(?<!\\)\|/.test(text) ||
        format === "latex" && /(?<!\\)&|\\\\/.test(text))) return null;
    if (/(?:^|\n)[ \t]*$/.test(source.slice(0, a))) text = escapeParagraphStart(text, format);
    return clipboardSeams(format, text, { before: source.slice(Math.max(0, a - 16), a), after: source.slice(b, b + 2) });
  }
  function pasteSource(current, data) {
    const normalize = text => text.replace(/\r\n?/g, "\n");
    if (!copied || !data?.getData("text/html").includes(`title="${copied.marker}"`) ||
        normalize(data.getData("text/plain")) !== normalize(copied.text)) return false;
    const target = pasteTarget(current);
    if (!target || target.format !== copied.format) return false;
    const { file, a, b } = target;
    const insert = sourceAt(current, current.state.selection.$from, a, b, copied.source, file);
    return insert != null && replaceSource(file, a, b, insert);
  }
  // Move dragged text as one change, when both ends have verified source.
  function handleDrop(current, event, slice, moved) {
    const refuse = () => {
      // Files belong to the upload handler around the editor.
      if (!event.dataTransfer?.files?.length) onEditRejected?.({ reason: "drop_not_mapped" });
      return true;
    };
    const { selection, doc } = current.state;
    if (!moved || !snapshot || locked || disposed || partial || current.composing ||
        !(selection instanceof TextSelection) || selection.empty) return refuse();
    const pos = current.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
    if (pos == null) return refuse();
    const { from, to, $from } = selection;
    if (pos >= from && pos <= to) return true;
    const file = snapshot.active || snapshot.main, source = snapshot.texts[file];
    const verified = r => r && r.file === file && r.origin === "literal" && !r.inlineCode && !r.callEdge &&
      source.slice(r.from, r.to) === doc.textBetween(r.lo, r.hi);
    const run = hit(from, to);
    let range = null;
    if (!run) range = selectionSource();
    else if (verified(run) && !(from === run.lo && to === run.hi && (run.marks.length > 1 || run.protectEmpty)))
      range = { file, from: run.from + from - run.lo, to: run.from + to - run.lo };
    const target = hit(pos, pos), $pos = doc.resolve(pos);
    if (!range || range.file !== file || !verified(target) || target.marks.length !== 1 ||
        !$from.parent.isTextblock || !/^(?:p|h[1-6])$/.test($pos.parent.type.name)) return refuse();
    const at = target.from + pos - target.lo;
    if (at >= range.from && at <= range.to) return refuse();
    if ([range.from, range.to, at].some(offset => /[\uDC00-\uDFFF]/.test(source[offset] ?? ""))) return refuse();
    const text = source.slice(range.from, range.to).replace(/\r\n?/g, "\n");
    const insert = sourceAt(current, $pos, at, at, text, file);
    if (insert == null) return refuse();
    const caret = at < range.from ? at : at - (range.to - range.from);
    onEdit({ file, isolateUndo: true, clipboardCaret: { from: caret, to: caret + insert.length }, changes: [
      { from: range.from, to: range.to, insert: "", expected: source.slice(range.from, range.to) },
      { from: at, to: at, insert, expected: "" },
    ] }, false);
    return true;
  }
  // Vim "dd": remove the caret's block, only when all of its source is known.
  function deleteBlock() {
    const { selection } = view.state;
    const { $head, $anchor } = selection;
    if (!snapshot || locked || disposed || partial || view.composing) return false;
    const file = snapshot.active || snapshot.main, source = snapshot.texts[file];
    const atom = selection instanceof NodeSelection ? selection.node : ($head.parent.type === schema.nodes.pre ? $head.parent : null);
    let span;
    if (atom) {
      // Code blocks and displayed formulas have a verified range of their own.
      const jump = jumps[atom.attrs.jump];
      const range = jump?.sourceObject === "code-block"
        ? source.slice(jump.from, jump.to) === jump.raw && jump.file === file && jump
        : jump?.math && !jump.duplicate && mathRange(jump, snapshot);
      span = range && range.file === file ? { kind: "object", from: range.from, to: range.to, comments: [] } : null;
    } else {
      if (!$head.sameParent($anchor)) return false;
      const item = $head.depth > 1 && $head.node($head.depth - 1).type === schema.nodes.li;
      if (item ? $head.node($head.depth - 1).childCount !== 1 : !isVisualTextblock($head)) return false;
      const kind = item ? "item" : /^h[1-6]$/.test($head.parent.type.name) ? "heading" : "prose";
      span = textblockSpan($head);
      if (span?.kind !== kind) return false;
    }
    const range = blockRemoval(source, formatFor(snapshot, file), span);
    return Boolean(range) && replaceSource(file, range.from, range.to, "");
  }
  let plainPaste = false, pressed = null;
  function handleClipboard(current, event, plain) {
    event.preventDefault();
    if (!partial && !plain && pasteEquation(current, event)) return true;
    if (current.composing || locked || disposed) return true;
    if (!partial && !plain && pasteSource(current, event.clipboardData)) return true;
    const content = !plain && event.clipboardData ? importClipboard(event.clipboardData) : null;
    if (!partial && content?.blocks && pasteRich(current, content.blocks)) return true;
    // A spreadsheet cell or a copied line ends with a newline of its own.
    const text = (content?.plain || event.clipboardData?.getData("text/plain"))?.replace(/[\r\n]+$/, "");
    if (text) edit(current.state.selection.from, current.state.selection.to, text);
    return true;
  }
  function paste(current, event) {
    const plain = plainPaste;
    plainPaste = false;
    return handleClipboard(current, event, plain);
  }
  function pasteClipboard({ html, text, rtf, plain }) {
    const clipboardData = new DataTransfer();
    if (text) clipboardData.setData("text/plain", text);
    if (html) clipboardData.setData("text/html", html);
    if (rtf) clipboardData.setData("text/rtf", rtf);
    handleClipboard(view, { clipboardData, preventDefault() {} }, plain);
  }
  function clipboardSelection() {
    const { selection } = view.state;
    if (selection.empty) return null;
    const entry = sourceEntry();
    if (entry) return entry;
    const { dom, text } = view.serializeForClipboard(selection.content());
    return { text, html: dom.innerHTML, remember() {} };
  }
  function prepareCut() {
    const state = view.state;
    const { empty, from, to, $from, $to } = state.selection;
    const r = hit(from, to);
    if (!r && !empty && !view.composing) {
      const range = markedSelection();
      return range ? () => view.state === state && replaceSource(range.file, range.from, range.to, "") : null;
    }
    if (!snapshot || locked || disposed || view.composing || empty || !$from.sameParent($to) ||
        !r || r.file !== (snapshot.active || snapshot.main) || r.origin !== "literal" ||
        r.inlineCode || r.callEdge || (from === r.lo && to === r.hi && (r.marks.length > 1 || r.protectEmpty))) return null;
    const source = snapshot.texts[r.file];
    const a = r.from + from - r.lo, b = r.from + to - r.lo;
    if (source.slice(r.from, r.to) !== state.doc.textBetween(r.lo, r.hi) ||
        [a, b].some(pos => /[\uDC00-\uDFFF]/.test(source[pos] ?? ""))) return null;
    return () => view.state === state && edit(from, to, "");
  }
  function structuralKey(action) {
    const { doc, selection } = view.state;
    // There is nothing to join at either end of the document.
    if ((action === "join" && selection.head === Selection.atStart(doc).head) ||
        (action === "next" && selection.head === Selection.atEnd(doc).head)) return;
    if (!boundaryEdit(action)) onEditRejected?.({ reason: "pm_edit_not_applied" });
  }
  const input = new Plugin({
    view: () => ({ update(current, previous) {
      if (!current.state.selection.eq(previous.selection) || current.state.storedMarks !== previous.storedMarks) onSelect?.();
    } }),
    props: {
    decorations: pencilDecorations,
    clipboardSerializer,
    handleTextInput(current, from, to, text, defaultTransaction) {
      const direct = from === to && !current.composing && [...text].length === 1;
      const replacement = from < to || !current.state.selection.empty;
      applyEdit(from, to, text, replacement ? defaultTransaction?.() : null, direct);
      return true;
    },
    handleDrop,
    handleKeyDown(_, e) {
      const key = e.key.toLowerCase();
      plainPaste = key === "v" && e.shiftKey && (e.ctrlKey || e.metaKey);
      if (e.isComposing || view.composing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
      const { empty, $head } = view.state.selection;
      if (!empty && (key === "backspace" || key === "delete") &&
          !$head.sameParent(view.state.selection.$anchor)) {
        edit(view.state.selection.from, view.state.selection.to, "");
        return true;
      }
      const cluster = empty && key === "backspace" && compoundBefore($head);
      if (cluster) edit($head.pos - cluster, $head.pos, "");
      else if (key === "enter") structuralKey("split");
      else if (empty && key === "backspace" && deleteTransformedGlyph()) return true;
      else if (empty && key === "backspace" && !$head.parentOffset) structuralKey("join");
      else if (empty && key === "delete" && $head.pos === $head.end()) structuralKey("next");
      else return false;
      return true;
    },
    handleDOMEvents: {
      copy: copySelection, cut: copySelection, paste,
      keyup(_, event) {
        if (event.key.toLowerCase() === "v") plainPaste = false;
        return false;
      },
      blur() { plainPaste = false; return false; },
      mousedown(_, e) { pressed = [e.clientX, e.clientY]; return false; },
      click(_, e) {
        const button = e.target instanceof Element && e.target.closest("[data-compiler-task]");
        if (button) {
          if (locked || disposed || view.composing || !snapshot) return true;
          const task = jumps[Number(button.getAttribute("data-compiler-task"))];
          if (!task || task.file !== (snapshot.active || snapshot.main)) return true;
          const change = taskEdit(snapshot.texts[task.file], task);
          if (change && onEdit({ file: task.file, changes: [change], isolateUndo: true }, false) === true) lock();
          return true;
        }
        // Code from a source target is locked text, so a click anywhere in the
        // block opens its source. A drag across the code does not.
        const code = e.target instanceof Element && e.target.closest("pre[data-code-jump]");
        if (code && pressed && Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) > 4) return false;
        const target = code || (e.target instanceof Element && e.target.closest("[data-jump]"));
        const jump = target && jumps[Number(target.getAttribute(code ? "data-code-jump" : "data-jump"))];
        const range = jumpRange(jump);
        if (!range) return false;
        onJump({ ...range, block: Boolean(code) || target.getAttribute("data-rich") === "block" });
        return true;
      },
      compositionend() {
        setTimeout(() => {
          if (!disposed && pending && !view.composing) reconcile(pending.doc, pending.runs, pending.project, pending.edges);
        }, 30);
        return false;
      },
    },
  } });
  const landing = createLanding();
  const annotations = compilerReview(format, source, review, () => {
    if (!snapshot || locked || disposed) return null;
    const file = snapshot.active || snapshot.main;
    return { file, source: snapshot.texts[file], intervals, doc: view.state.doc };
  });
  let diagnosticDoc, diagnosticSet = DecorationSet.empty;
  const diagnostics = new Plugin({ props: {
    decorations: state => state.doc === diagnosticDoc ? diagnosticSet : null,
  } });
  function setDiagnostics(list = []) {
    flushPendingSelection(view);
    const current = snapshot?.active || snapshot?.main;
    diagnosticDoc = view.state.doc;
    if (!current || !snapshot) return;
    const decorations = [];
    for (const diagnostic of list) for (const run of intervals) {
      if (run.file !== current || run.origin !== "literal" || run.to <= diagnostic.from || run.from >= diagnostic.to) continue;
      if (snapshot.texts[current].slice(run.from, run.to) !== view.state.doc.textBetween(run.lo, run.hi)) continue;
      const from = run.lo + Math.max(0, diagnostic.from - run.from);
      const to = Math.min(run.hi, run.lo + diagnostic.to - run.from);
      if (to > from) decorations.push(Decoration.inline(from, to, { class: "pm-compiler-diagnostic pm-compiler-diagnostic-" + diagnostic.severity, title: diagnostic.message }));
    }
    diagnosticSet = DecorationSet.create(view.state.doc, decorations);
    view.updateState(view.state);
  }
  const plugins = () => [landing.plugin, annotations.plugin, input, diagnostics,
    visualProofing({ dialect, enabled: proofing === "harper", mapRange: sourceRange })].filter(Boolean);
  const view = new EditorView(host, {
    createSelectionBetween: equationSelection,
    state: EditorState.create({ schema, plugins: plugins() }),
    // Do not override the host/editor spellcheck preference in Visual.
    attributes: () => ({ role: "textbox", "aria-multiline": "true",
      "aria-readonly": String(locked), "aria-label": host.getAttribute("aria-label") || m.common_visual() }),
    editable: () => Boolean(snapshot),
    dispatchTransaction(tr) {
      if (!tr.docChanged) { view.updateState(view.state.apply(tr)); return; }
      const step = tr.steps[0];
      if (!(step instanceof ReplaceStep)) return view.updateState(view.state);
      const slice = step.slice;
      if (tr.steps.length === 1 && slice && !slice.openStart && !slice.openEnd &&
          (!slice.size || (slice.content.childCount === 1 && slice.content.firstChild.isText)) &&
          edit(step.from, step.to, slice.content.firstChild?.text ?? "", tr)) return;
      view.updateState(view.state);
    },
  });
  // History belongs to the source document even while PM is waiting for a
  // fresh projection. Never hand undo or redo to browser DOM history.
  function historyKey(e) {
    if (e.isComposing || e.altKey || !(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    e.preventDefault();
    e.stopPropagation();
    onHistory?.(e.shiftKey || key === "y" ? 1 : -1);
  }
  function historyInput(event) {
    if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return;
    event.preventDefault();
    event.stopPropagation();
    onHistory?.(event.inputType === "historyUndo" ? -1 : 1);
  }
  // While locked, only typed text and Backspace over it can be queued. Every
  // other edit is refused here so that none disappears from the middle.
  function lockedInput(event) {
    if (!locked || event.isComposing || /^history/.test(event.inputType)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    flushPendingSelection(view);
    if (event.inputType === "insertText" && event.data && !/[\r\n]/.test(event.data)) onLockedInput?.(event.data);
    else if (event.inputType === "deleteContentBackward") onLockedBackspace?.();
    else onEditRejected?.({ reason: "locked" });
  }
  function lockedKey(event) {
    const mod = event.ctrlKey || event.metaKey;
    if (!locked || event.isComposing || !["Enter", "Backspace", "Delete"].includes(event.key) ||
        (mod && event.key === "Enter")) return;
    event.preventDefault();
    event.stopPropagation();
    flushPendingSelection(view);
    if (event.key === "Backspace" && !mod && !event.altKey) onLockedBackspace?.();
    else onEditRejected?.({ reason: "locked" });
  }
  function lockedPaste() {
    if (locked) onEditRejected?.({ reason: "locked" });
  }
  view.dom.addEventListener("keydown", historyKey, true);
  view.dom.addEventListener("beforeinput", historyInput, true);
  view.dom.addEventListener("beforeinput", lockedInput, true);
  view.dom.addEventListener("keydown", lockedKey, true);
  view.dom.addEventListener("paste", lockedPaste, true);
  // Lock until the next compile, with the caret's place in the new source, so
  // that the host can keep what is typed meanwhile.
  function lockAt(offset) {
    lock();
    onSelfLock?.(offset);
  }
  function lock() {
    if (disposed) return;
    localCaret = lastEscape = null;
    pending = null;
    if (locked) return;
    // Keep the DOM focusable so the next shortcut reaches this editor.
    // applyEdit and structural commands reject stale writes while locked.
    locked = true;
    view.updateState(view.state);
  }
  function reconcile(doc, runs, project, edges = undefined) {
    if (disposed) return 0;
    if (view.composing) { pending = { doc, runs, project, edges }; return 0; }
    pending = null;
    const saved = getSelection();
    const initialProjection = !snapshot;
    const projection = projectBody(doc, runs, project, edges);
    // Compilers can trim a final space or transform a quote. Replacing PM
    // then moves the next keystroke to an earlier position. Keep the
    // verified local ranges until the compiler represents that caret.
    if (!locked && (!partial || localCaret?.keep) && localCaret && saved?.file === localCaret.file &&
        saved.anchor === saved.head && saved.head === localCaret.offset &&
        locate(saved.file, saved.head, projection.intervals) == null &&
        identity(snapshot) === identity(project)) return 0;
    if (!saved || saved.head !== localCaret?.offset || saved.anchor !== saved.head) localCaret = null;
    lastEscape = null;
    snapshot = { ...project, texts: { ...project.texts } };
    partial = false;
    intervals = projection.intervals;
    jumps = projection.jumps;
    // Local edits can shift an untouched source gap. Store the formula
    // relative to its gap so it remains valid until that gap is invalidated.
    if (onJump) for (const jump of jumps) {
      if (!jump?.math || jump.duplicate) continue;
      const range = mathRange(jump, snapshot);
      if (!range) continue;
      // Once both anchors prove a complete LaTeX display, rebase only
      // the environment. Adjacent list edits can change the enclosing gap.
      if (jump.left && jump.right && /\.tex$/i.test(range.file) &&
          snapshot.texts[range.file].startsWith("\\begin{", range.from)) {
        jump.from = range.from;
        jump.to = range.to;
      }
      jump.pencilMath = { start: range.from - jump.from, end: range.to - jump.from };
    }
    const before = view.state.doc, after = projection.model;
    const tr = view.state.tr;
    let changed = 0;
    if (before.childCount === after.childCount) {
      // One step per contiguous set of changed blocks, preserving unchanged
      // islands and avoiding repeated mapping through earlier replacements.
      let offset = 0;
      for (let i = 0; i < before.childCount;) {
        if (before.child(i).eq(after.child(i))) { offset += before.child(i++).nodeSize; continue; }
        const start = i;
        let size = 0, replacement = 0;
        do {
          size += before.child(i).nodeSize;
          replacement += after.child(i++).nodeSize;
        }
        while (i < before.childCount && !before.child(i).eq(after.child(i)));
        const fragment = after.content.cut(offset, offset + replacement);
        tr.replaceWith(offset, offset + size, fragment);
        offset += fragment.size;
        changed += i - start;
      }
    } else {
      let start = 0, end = 0;
      const min = Math.min(before.childCount, after.childCount);
      let lo = 0, suffix = 0;
      while (start < min && before.child(start).eq(after.child(start))) {
        lo += before.child(start++).nodeSize;
      }
      while (end < min - start && before.child(before.childCount - end - 1).eq(after.child(after.childCount - end - 1))) {
        end++;
        suffix += before.child(before.childCount - end).nodeSize;
      }
      tr.replaceWith(lo, before.content.size - suffix, after.content.cut(lo, after.content.size - suffix));
      changed = Math.max(before.childCount, after.childCount) - start - end;
    }
    if (!changed && !locked) {
      annotations.refresh(view);
      return 0;
    }
    if (initialProjection) {
      // Replacing the empty placeholder maps its caret to the end of the new
      // document. Start at the top until the host restores a real selection.
      tr.setSelection(Selection.atStart(tr.doc));
    } else if (saved) {
      const anchor = locate(saved.file, saved.anchor), head = locate(saved.file, saved.head);
      if (anchor != null && head != null) tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    }
    const focus = locked && view.hasFocus();
    locked = false;
    view.updateState(view.state.apply(tr));
    annotations.refresh(view);
    if (focus) view.focus();
    return changed;
  }
  function selectSource(anchor, head = anchor, focus = true, flashMs = undefined) {
    if (disposed || locked || !snapshot) return false;
    const file = snapshot.active || snapshot.main;
    const a = locate(file, anchor), b = locate(file, head);
    if (a == null || b == null) return false;
    const selection = TextSelection.create(view.state.doc, a, b);
    if (flashMs !== undefined) return landing.select(view, selection, focus, flashMs);
    const tr = view.state.tr.setSelection(selection);
    view.dispatch(focus ? tr.scrollIntoView() : tr);
    if (focus) view.focus();
    return true;
  }
  function focusSource(file, offset) {
    return file === (snapshot?.active || snapshot?.main) && selectSource(offset);
  }
  function selectClipboard(from, to) {
    const file = snapshot.active || snapshot.main;
    for (let i = intervals.length - 1; i >= 0; i--) {
      const r = intervals[i];
      if (r.file === file && r.from < to && r.to >= from &&
          selectSource(Math.min(to, r.to))) return true;
    }
    return selectSource(to);
  }
  return { view, edit, startList, projectHeading, reconcile, focusSource, selectSource, selectClipboard, getSelection, lock, locate,
    clipboardSelection, prepareCut, pasteClipboard, deleteBlock,
    rebaseRemote, get partial() { return partial; },
    setDiagnostics, sourceChanged: annotations.sourceChanged,
    setProofing(mode, language) {
      if (mode === proofing && language === dialect) return;
      proofing = mode;
      dialect = language;
      view.updateState(view.state.reconfigure({ plugins: plugins() }));
    },
    setReview: next => annotations.setReview(view, next),
    setPresence: (peers = []) => annotations.setPresence(view, peers),
    get locked() { return locked; },
    get composing() { return view.composing; },
    destroy() {
      if (disposed) return;
      disposed = true;
      landing.destroy();
      pending = snapshot = null;
      intervals = jumps = [];
      view.dom.removeEventListener("keydown", historyKey, true);
      view.dom.removeEventListener("beforeinput", historyInput, true);
      view.dom.removeEventListener("beforeinput", lockedInput, true);
      view.dom.removeEventListener("keydown", lockedKey, true);
      view.dom.removeEventListener("paste", lockedPaste, true);
      view.destroy();
    } };
}
