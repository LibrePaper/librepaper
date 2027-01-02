import * as vscode from "vscode";
import { join, posix as pathPosix } from "path";
import { Entry, Format, Host, Preview, RenderResult } from "./types";

type PreviewMessage =
  | { type: "ready" }
  | { type: "sourceClick"; line: number }
  | { type: "run"; format: Format }
  | { type: "chooseRunDirectory" }
  | { type: "zoom"; value: number }
  | { type: "toggle"; value: "draft" | "output" };

const sourceExtensions = new Set(["md", "markdown", "qmd", "tex", "typ"]);

function extension(file: Entry): string {
  return file.path.toLowerCase().split(".").pop() ?? "";
}

function nonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function dataUrl(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

export function createPreview(host: Host): Preview {
  let panel: vscode.WebviewPanel | undefined;
  let current: Entry | undefined;
  let disposed = false;
  let revision = 0;
  let lastResult: RenderResult | undefined;
  const subscriptions: vscode.Disposable[] = [];

  const post = (message: unknown) => {
    void panel?.webview.postMessage(message);
  };

  const projectImageUris = () => {
    if (!panel) return {};
    const images: Record<string, string> = {};
    for (const file of host.files) {
      if (/\.(?:png|jpe?g|gif|svg|webp|bmp|avif)$/i.test(file.path)) {
        const root = host.project?.root;
        if (!root) continue;
        images[file.path] = panel.webview.asWebviewUri(vscode.Uri.file(join(root, file.path))).toString();
        if (current) images[pathPosix.relative(pathPosix.dirname(current.path), file.path)] = images[file.path];
        images[file.path.replace(/^\.\//, "")] = images[file.path];
      }
    }
    return images;
  };

  const sourceFor = async (file: Entry): Promise<string> => {
    const open = vscode.workspace.textDocuments.find((document) => host.entry(document.uri)?.id === file.id);
    if (open) return open.getText();
    try {
      const bytes = await vscode.workspace.fs.readFile(host.uri(file));
      return new TextDecoder().decode(bytes);
    } catch {
      return "";
    }
  };

  const update = async () => {
    if (!panel || !current) return;
    const myRevision = ++revision;
    const text = await sourceFor(current);
    if (myRevision !== revision || !current || !panel) return;
    post({
      type: "source",
      file: current.path,
      text,
      images: projectImageUris(),
      revision: myRevision,
      stale: Boolean(lastResult?.file.path === current.path),
    });
  };

  const sendResult = (result: RenderResult) => {
    if (!panel) return;
    const mime = result.format === "pdf" ? "application/pdf" : "text/html";
    post({
      type: "result",
      format: result.format,
      bytes: dataUrl(result.bytes, mime),
      file: result.file.path,
      log: result.log,
    });
  };

  const sourceOffset = async (line: number): Promise<number> => {
    if (!current) return 0;
    const text = await sourceFor(current);
    const lines = text.split(/\r?\n/);
    let offset = 0;
    for (let i = 0; i < Math.max(0, line); i += 1) offset += Buffer.byteLength(`${lines[i] ?? ""}\n`, "utf8");
    return offset;
  };

  const create = () => {
    if (panel) return panel;
    const n = nonce();
    panel = vscode.window.createWebviewPanel(
      "librepaper.preview",
      "Librepaper Preview",
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(host.context.extensionUri, "media")],
      },
    );
    const media = vscode.Uri.joinPath(host.context.extensionUri, "out", "media");
    const script = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "preview.js"));
    const style = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "preview.css"));
    const katex = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "katex", "katex.min.css"));
    const roots = [media];
    if (host.project?.root) roots.push(vscode.Uri.file(host.project.root));
    panel.webview.options = { enableScripts: true, localResourceRoots: roots };
    panel.webview.html = `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${panel.webview.cspSource} data:; style-src ${panel.webview.cspSource} 'unsafe-inline'; font-src ${panel.webview.cspSource} data:; script-src ${panel.webview.cspSource} 'nonce-${n}'; worker-src blob: ${panel.webview.cspSource}; frame-src ${panel.webview.cspSource} data: blob:;"><link rel="stylesheet" href="${style}"><link rel="stylesheet" href="${katex}"></head><body><header><strong id="name">Preview</strong><span id="state" role="status">Draft</span><button id="draft" type="button">Draft</button><button id="output" type="button">Output</button><button id="zoomOut" type="button" title="Zoom out">−</button><button id="zoomIn" type="button" title="Zoom in">+</button><button id="runHtml" type="button">Run HTML</button><button id="runPdf" type="button">Run PDF</button><button id="runDir" type="button">Run directory</button><span id="stale" hidden>Stale</span></header><main><article id="draftView" tabindex="0"></article><section id="outputView" hidden></section></main><script nonce="${n}" type="module" src="${script}"></script></body></html>`;
    panel.webview.onDidReceiveMessage(
      async (message: PreviewMessage) => {
        if (message.type === "ready") {
          await update();
          if (lastResult && current?.path === lastResult.file.path) sendResult(lastResult);
        } else if (message.type === "sourceClick" && current)
          await host.open(current, await sourceOffset(message.line));
        else if (message.type === "run" && current) {
          post({ type: "runStarted" });
          await vscode.commands.executeCommand("librepaper.runCode", current, message.format);
        } else if (message.type === "chooseRunDirectory")
          await vscode.commands.executeCommand("librepaper.chooseRunDirectory");
      },
      undefined,
      subscriptions,
    );
    panel.onDidDispose(() => {
      panel = undefined;
      current = undefined;
      lastResult = undefined;
    });
    return panel;
  };

  const sendCursor = (editor: vscode.TextEditor) => {
    if (!panel || !current) return;
    const entry = host.entry(editor.document.uri);
    if (!entry || entry.path !== current.path) return;
    post({ type: "cursor", line: editor.selection.active.line });
  };

  subscriptions.push(vscode.window.onDidChangeTextEditorSelection((event) => sendCursor(event.textEditor)));
  let debounce: ReturnType<typeof setTimeout> | undefined;
  subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!current || host.entry(event.document.uri)?.path !== current.path) return;
      if (lastResult && event.contentChanges.length) post({ type: "stale" });
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => {
        debounce = undefined;
        void update();
      }, 250);
    }),
  );
  subscriptions.push(
    host.onProject(() => {
      lastResult = undefined;
      current = undefined;
      panel?.dispose();
      panel = undefined;
    }),
  );
  subscriptions.push(
    host.onFiles(() => {
      if (panel) void update();
    }),
  );

  const preview: Preview = {
    async show(file?: Entry) {
      if (file && !sourceExtensions.has(extension(file))) return;
      const previous = current;
      current = file ?? host.entry(vscode.window.activeTextEditor?.document.uri ?? vscode.Uri.parse(""));
      if (!current || !sourceExtensions.has(extension(current))) return;
      if (previous?.path !== current.path) post({ type: "fileChanged", sourceKind: extension(current) });
      if (panel) panel.reveal(panel.viewColumn);
      else create();
      panel!.title = `Preview: ${current.path.split("/").pop() ?? current.path}`;
      await update();
    },
    async result(value: RenderResult) {
      lastResult = value;
      const previous = current;
      current = value.file;
      if (previous?.path !== current.path) post({ type: "fileChanged", sourceKind: extension(current) });
      if (panel) panel.reveal(panel.viewColumn);
      else create();
      panel!.title = `Preview: ${value.file.path.split("/").pop() ?? value.file.path}`;
      await update();
      sendResult(value);
    },
    stale() {
      post({ type: "stale" });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (debounce) clearTimeout(debounce);
      for (const subscription of subscriptions) subscription.dispose();
      panel?.dispose();
      panel = undefined;
    },
  };
  return preview;
}
