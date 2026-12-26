import * as vscode from "vscode";
import { spawn, ChildProcessWithoutNullStreams } from "child_process";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import { join } from "path";
import { Entry, Host, Project } from "./types";

type Frame = { id?: number; method?: string; params?: any; result?: any; error?: any };

export function createHost(context: vscode.ExtensionContext): Host {
  const output = vscode.window.createOutputChannel("LibrePaper");
  const projectEmitter = new vscode.EventEmitter<void>();
  const filesEmitter = new vscode.EventEmitter<void>();
  const notificationEmitter = new vscode.EventEmitter<{ method: string; params: any }>();
  let child: ChildProcessWithoutNullStreams | undefined;
  let authority = randomUUID();

  let buffer = "";
  let nextId = 1;
  let files: Entry[] = [];
  let project: Project | undefined;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  const cli = () => {
    const inspected = vscode.workspace.getConfiguration("librepaper").inspect<string>("binaryPath");
    const configured = inspected?.globalValue;
    if (configured) return configured;
    const bundled = join(
      context.extensionPath,
      "bin",
      process.platform === "win32" ? "librepaper.exe" : "librepaper",
    );
    return existsSync(bundled) ? bundled : "librepaper";
  };

  const stop = () => {
    for (const request of pending.values()) request.reject(new Error("LibrePaper bridge disconnected"));
    pending.clear();
    child?.kill();
    child = undefined;
  };
  const start = () => {
    if (child) return;
    child = spawn(cli(), ["bridge"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LIBREPAPER_NEOVIM_CACHE: join(context.globalStorageUri.fsPath, "bridge") },
    });
    buffer = "";
    child.stdin.on("error", (error) => output.appendLine(error.message));
    child.stdout.setEncoding("utf8");
    child.on("error", (error) => {
      output.appendLine(String(error.message));
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      child = undefined;
    });
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let line;
      while ((line = buffer.indexOf("\n")) >= 0) {
        const text = buffer.slice(0, line).trim();
        buffer = buffer.slice(line + 1);
        if (!text) continue;
        let frame: Frame;
        try {
          frame = JSON.parse(text);
        } catch {
          continue;
        }
        if (frame.id !== undefined) {
          const request = pending.get(frame.id);
          if (!request) continue;
          pending.delete(frame.id);
          if (frame.error) request.reject(new Error(String(frame.error)));
          else request.resolve(frame.result);
        } else if (frame.method) notificationEmitter.fire({ method: frame.method, params: frame.params });
      }
    });
    child.stderr.on("data", (chunk: Buffer) => output.append(chunk.toString()));
    child.on("exit", () => {
      child = undefined;
      notificationEmitter.fire({
        method: "status",
        params: { state: "offline", message: "Bridge stopped. Reopen the project." },
      });
      for (const request of pending.values()) request.reject(new Error("LibrePaper bridge exited"));
      pending.clear();
    });
  };
  const rpc = <T = any>(method: string, params: object = {}): Promise<T> => {
    start();
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      child!.stdin.write(`${JSON.stringify({ id, method, params })}\n`, (error) => {
        if (error) {
          pending.delete(id);
          reject(error);
        }
      });
    });
  };
  const uri = (file: Entry) => vscode.Uri.from({ scheme: "librepaper", authority, path: `/${file.path}` });
  const entry = (value: vscode.Uri) => {
    if (value.scheme !== "librepaper" || value.authority !== authority || !project) return undefined;
    const candidate = files.find((file) => file.path === value.path.replace(/^\//, ""));
    return candidate && candidate.id ? candidate : undefined;
  };
  const refresh = (params: any) => {
    if (Array.isArray(params?.files)) {
      files = params.files;
      filesEmitter.fire();
    }
  };
  notificationEmitter.event((event) => {
    if (event.method === "files" || event.method === "filesChanged") refresh(event.params);
  });
  const open = async (file: Entry, offset = 0) => {
    const current = files.find((candidate) => candidate.id === file.id);
    if (!current) throw new Error("That LibrePaper file is no longer in the open project");
    const document = await vscode.workspace.openTextDocument(uri(current));
    const editor = await vscode.window.showTextDocument(document);
    const position = document.positionAt(
      Buffer.from(document.getText(), "utf8").subarray(0, Math.max(0, offset)).toString("utf8").length,
    );
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position));
  };
  const host: Host = {
    context,
    output,
    cli,
    get project() {
      return project;
    },
    set project(value) {
      authority = randomUUID();
      project = value;
      projectEmitter.fire();
    },
    get files() {
      return files;
    },
    set files(value) {
      files = value;
      filesEmitter.fire();
    },
    rpc,
    onNotification: notificationEmitter.event,
    onProject: projectEmitter.event,
    onFiles: filesEmitter.event,
    uri,
    entry,
    open,
    async flush() {
      if (project) await rpc("save");
    },
  };

  context.subscriptions.push({
    dispose: () => {
      if (child)
        void rpc("close")
          .then(() => {
            child?.stdin.end();
            child?.kill();
          })
          .catch(() => stop());
      projectEmitter.dispose();
      filesEmitter.dispose();
      notificationEmitter.dispose();
      output.dispose();
    },
  });
  return host;
}

export async function closeProject(host: Host): Promise<void> {
  try {
    if (host.project) await host.rpc("close");
  } finally {
    host.project = undefined;
    host.files = [];
  }
}

export async function openProject(host: Host, slug?: string, server?: string): Promise<Project | undefined> {
  let selected = slug;
  if (!selected) {
    const listed = await host.rpc<any>("list", server ? { server } : {});
    const projects = Array.isArray(listed) ? listed : listed?.projects || listed?.items || [];
    const picks = [
      ...projects.map((item: any) => ({
        label: item.title || item.slug,
        description: item.slug,
        slug: item.slug,
      })),
      { label: "Paste a project link or slug…", slug: undefined },
    ];
    const picked = await vscode.window.showQuickPick(picks, { placeHolder: "LibrePaper projects" });
    if (!picked) return;
    selected = picked.slug || (await vscode.window.showInputBox({ prompt: "LibrePaper project link or slug" }));
  }
  if (!selected) return;
  if (host.project) {
    await host.flush();
    await closeProject(host);
  }
  const result = await host.rpc<any>("open", { slug: selected, ...(server ? { server } : {}) });

  const project = {
    slug: result.slug || selected,
    url: result.url || "",
    root: result.root || "",
    server: server || new URL(result.url).origin,
    title: result.title || result.slug || selected,
  };
  host.project = project;
  const listed = await host.rpc<Entry[]>("files");
  host.files = listed;
  return project;
}
