import MarkdownIt from "markdown-it";
import katex from "katex";

const vscodeApi = acquireVsCodeApi();
const vscode = (message) => vscodeApi.postMessage(message);
const draft = document.getElementById("draftView");
const output = document.getElementById("outputView");
const state = document.getElementById("state");
const stale = document.getElementById("stale");
let sourceText = "";
const outputButton = document.getElementById("output");
outputButton.disabled = true;
let pdfZoom = 1;
let currentPdfBytes = null;
document.getElementById("zoomOut").hidden = true;
document.getElementById("zoomIn").hidden = true;

const escape = (value) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
const setDraft = (message) => {
  sourceText = message.text || "";
  document.getElementById("name").textContent = message.file || "Preview";
  const sourceKind = String(message.file || "")
    .toLowerCase()
    .split(".")
    .pop();
  document.getElementById("runHtml").hidden = sourceKind === "tex" || sourceKind === "typ";
  const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
  md.options.highlight = (code, language) =>
    `<pre><code class="language-${escape(language || "")}">${escape(code)}</code></pre>`;
  const defaultImage = md.renderer.rules.image || ((tokens, index) => tokens[index].attrGet("src") || "");
  md.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const src = token.attrGet("src") || "";
    token.attrSet("src", (message.images || {})[src] || (message.images || {})[src.replace(/^.*\//, "")] || "");
    return defaultImage(tokens, index, options, env, self);
  };
  const math = (text, display) => {
    try {
      return katex.renderToString(text, { displayMode: display, throwOnError: false });
    } catch {
      return escape(text);
    }
  };
  md.inline.ruler.before("escape", "librepaper_math", (state, silent) => {
    const match = /^(\$\$?)([\s\S]+?)\1/.exec(state.src.slice(state.pos));
    if (!match) return false;
    if (!silent) {
      const token = state.push("math_inline", "", 0);
      token.content = math(match[2], match[1] === "$$");
    }
    state.pos += match[0].length;
    return true;
  });
  md.renderer.rules.math_inline = (tokens, index) => tokens[index].content;
  const blockRules = [
    "heading_open",
    "paragraph_open",
    "blockquote_open",
    "bullet_list_open",
    "ordered_list_open",
    "fence",
  ];
  for (const ruleName of blockRules) {
    const fallback =
      md.renderer.rules[ruleName] ||
      ((tokens, index, options, env, self) => self.renderToken(tokens, index, options));
    md.renderer.rules[ruleName] = (tokens, index, options, env, self) => {
      const token = tokens[index];
      if (token.map) token.attrSet("data-line", String(token.map[0]));
      return fallback(tokens, index, options, env, self);
    };
  }
  draft.innerHTML = md.render(sourceText);
  stale.hidden = !message.stale;
  if (!message.stale) state.textContent = "Draft";
};
document.getElementById("draft").onclick = () => {
  draft.hidden = false;
  output.hidden = true;
  vscode({ type: "toggle", value: "draft" });
};
document.getElementById("output").onclick = () => {
  draft.hidden = true;
  output.hidden = false;
  vscode({ type: "toggle", value: "output" });
};
document.getElementById("runHtml").onclick = () => vscode({ type: "run", format: "html" });
document.getElementById("runPdf").onclick = () => vscode({ type: "run", format: "pdf" });
document.getElementById("runDir").onclick = () => vscode({ type: "chooseRunDirectory" });
document.getElementById("zoomOut").onclick = async () => {
  pdfZoom = Math.max(0.5, pdfZoom - 0.1);
  if (currentPdfBytes) await renderPdf(currentPdfBytes);
};
document.getElementById("zoomIn").onclick = async () => {
  pdfZoom = Math.min(3, pdfZoom + 0.1);
  if (currentPdfBytes) await renderPdf(currentPdfBytes);
};
draft.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (link) {
    event.preventDefault();
    return;
  }
  const node = event.target.closest("[data-line]");
  if (node) vscode({ type: "sourceClick", line: Number(node.dataset.line) });
});
window.addEventListener("message", async ({ data }) => {
  if (data.type === "source") setDraft(data);
  if (data.type === "cursor") {
    const node = draft.querySelector(`[data-line="${data.line}"]`);
    node?.scrollIntoView({ block: "center" });
  }
  if (data.type === "stale") {
    stale.hidden = false;
    state.textContent = "Stale";
  }
  if (data.type === "runStarted") {
    output.hidden = true;
    draft.hidden = false;
    state.textContent = "Draft";
  }
  if (data.type === "fileChanged") {
    outputButton.disabled = true;
    output.replaceChildren();
    output.hidden = true;
    draft.hidden = false;
    currentPdfBytes = null;
    document.getElementById("runHtml").hidden = data.sourceKind === "tex" || data.sourceKind === "typ";
  }
  if (data.type === "projectChanged") {
    draft.innerHTML = '<p class="empty">Project changed. Choose a source file to preview.</p>';
    output.innerHTML = "";
    currentPdfBytes = null;
    document.getElementById("zoomOut").hidden = true;
    document.getElementById("zoomIn").hidden = true;
  }
  if (data.type === "result") {
    outputButton.disabled = false;
    state.textContent = `Output (${data.format})`;
    stale.hidden = true;
    output.hidden = false;
    draft.hidden = true;
    if (data.format === "pdf") {
      document.getElementById("zoomOut").hidden = false;
      document.getElementById("zoomIn").hidden = false;
      renderPdf(data.bytes);
    } else {
      document.getElementById("zoomOut").hidden = true;
      document.getElementById("zoomIn").hidden = true;
      const frame = document.createElement("iframe");
      frame.title = "HTML output";
      frame.sandbox = "";
      frame.className = "html-output";
      const encoded = String(data.bytes);
      const html = encoded.startsWith("data:")
        ? new TextDecoder().decode(Uint8Array.from(atob(encoded.split(",")[1]), (char) => char.charCodeAt(0)))
        : encoded;
      frame.srcdoc = html.replace(/<script[\s\S]*?<\/script>/gi, "");
      output.replaceChildren(frame);
    }
  }
});
const renderPdf = async (url) => {
  currentPdfBytes = url;
  output.replaceChildren();
  try {
    const pdfjs = await import("./pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdf.worker.mjs", import.meta.url).toString();
    const bytes =
      url instanceof Uint8Array
        ? url
        : Uint8Array.from(atob(String(url).split(",")[1]), (char) => char.charCodeAt(0));
    const pdf = await pdfjs.getDocument({ data: bytes }).promise;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1.25 * pdfZoom });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.dataset.page = String(pageNumber);
      output.append(canvas);
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    }
  } catch (error) {
    output.textContent = `Unable to render PDF: ${error instanceof Error ? error.message : String(error)}`;
  }
};
vscode({ type: "ready" });
