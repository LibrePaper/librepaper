import * as vscode from "vscode";
import { spawn } from "child_process";
import { createHost, closeProject, openProject } from "./bridge";
import { entryOf, FilesProvider } from "./files";
import { createSync } from "./sync";
import { createSocial } from "./social";
import { createPreview } from "./preview";
import { chooseRunDirectory, runCode } from "./run";
import { Entry, Format, Host } from "./types";

let lifecycleHost: Host | undefined;

async function cliTask(host: Host, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(host.cli(), args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (value) => host.output.append(value.toString()));
    let prompt = "";
    child.stderr.on("data", (value) => {
      host.output.append(value.toString());
      if (args[0] !== "login") return;
      prompt += value.toString();
      const link = prompt.match(/(?:^|\n)\s*Open (https?:\/\/\S+)\s/);
      if (link) {
        prompt = "";
        void vscode.env.openExternal(vscode.Uri.parse(link[1]));
      }
    });
    child.on("error", reject);
    child.on("exit", (code) => (code ? reject(new Error(`LibrePaper exited with status ${code}`)) : resolve()));
  });
}
function dirty(host: Host) {
  return vscode.workspace.textDocuments.some(
    (document) => document.uri.scheme === "librepaper" && document.isDirty && !!host.entry(document.uri),
  );
}
async function switchGuard(host: Host) {
  if (!dirty(host)) return true;
  return (
    (await vscode.window.showWarningMessage(
      "Modified LibrePaper files will remain as local editor buffers.",
      "Continue",
      "Cancel",
    )) === "Continue"
  );
}

export async function activate(context: vscode.ExtensionContext): Promise<Host> {
  const host = createHost(context);
  let activeServer = "https://app.librepaper.org";
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = "librepaper.openProject";
  status.show();
  let state = "pending";
  const updateStatus = () => {
    status.text = host.project ? `LibrePaper: ${host.project.title} · ${state}` : "LibrePaper: Open Project";
    void vscode.commands.executeCommand("setContext", "librepaper.projectOpen", !!host.project);
  };
  host.onProject(updateStatus);
  host.onNotification((event) => {
    if (event.method === "status") {
      state = event.params.state;
      status.tooltip = event.params.message;
      updateStatus();
    }
  });
  updateStatus();
  const preview = createPreview(host);
  const sync = createSync(host);
  host.flush = async () => {
    if (host.project) await sync.flush();
  };
  lifecycleHost = host;
  const provider = new FilesProvider(host);
  context.subscriptions.push(sync, preview, vscode.window.registerTreeDataProvider("librepaper.files", provider));
  const command = (name: string, fn: (...args: any[]) => any) =>
    context.subscriptions.push(vscode.commands.registerCommand(`librepaper.${name}`, fn));

  command("signIn", async () => {
    const server = await vscode.window.showInputBox({
      prompt: "LibrePaper server",
      value: "https://app.librepaper.org",
    });
    if (server) {
      status.text = "LibrePaper: signing in…";
      host.output.show(true);
      try {
        await cliTask(host, ["login", "--server", server]);
        activeServer = server;
      } finally {
        updateStatus();
      }
    }
  });
  command("signOut", async () => {
    if (
      (await vscode.window.showWarningMessage(
        "Sign out of all cached LibrePaper CLI servers?",
        { modal: true },
        "Sign out",
      )) !== "Sign out"
    )
      return;
    await host.flush();
    await closeProject(host);
    await cliTask(host, ["logout"]);
    activeServer = "https://app.librepaper.org";
  });
  command("openProject", async (slug?: string, server?: string) => {
    if (!(await switchGuard(host))) return;

    const project = await openProject(host, slug, server || activeServer);
    if (!project) return;
    activeServer = project.server;
    updateStatus();

    const preferred =
      host.files.find((file) => file.path === "document.md" && file.kind === "text") ||
      host.files.find((file) => file.kind === "text");
    if (preferred) await host.open(preferred);
  });
  command("openWeb", () => {
    if (host.project?.url) return vscode.env.openExternal(vscode.Uri.parse(host.project.url));
  });
  const currentEntry = (value: unknown): Entry | undefined => {
    const item =
      value instanceof vscode.Uri ? value : !value ? vscode.window.activeTextEditor?.document.uri : undefined;
    const candidate = item ? host.entry(item) : entryOf(value);
    return host.files.find((file) => file.id === candidate?.id);
  };
  command("openFile", async (value: Entry | vscode.TreeItem) => {
    const file = currentEntry(value);
    if (file) await host.open(file);
  });
  command("preview", (file?: Entry) => preview.show(currentEntry(file)));
  command("runCode", (file?: Entry, format?: Format) => runCode(host, preview, currentEntry(file), format));
  command("chooseRunDirectory", () => chooseRunDirectory(host));
  const applyFile = async (params: object) => {
    const result = await host.rpc<any>("file", params);
    if (Array.isArray(result?.files)) host.files = result.files;
    return result;
  };
  command("addFile", async () => {
    const path = await vscode.window.showInputBox({ prompt: "New file path" });
    if (path) {
      const result = await applyFile({ action: "add", path });
      if (result.file?.kind === "text") await host.open(result.file);
    }
  });
  command("renameFile", async (value: Entry) => {
    const file = currentEntry(value);
    if (!file) return;
    const path = await vscode.window.showInputBox({ prompt: "New path", value: file.path });
    if (path && path !== file.path) {
      await host.flush();
      const result = await applyFile({ action: "rename", file: file.id, path });
      if (result.file?.kind === "text") await host.open(result.file);
    }
  });
  command("deleteFile", async (value: Entry) => {
    const file = currentEntry(value);
    if (!file) return;
    if ((await vscode.window.showWarningMessage(`Delete ${file.path}?`, "Delete", "Cancel")) === "Delete")
      await applyFile({ action: "delete", file: file.id });
  });
  context.subscriptions.push(createSocial(host));
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("librepaper.binaryPath"))
        host.output.appendLine("LibrePaper CLI path changed");
    }),
  );
  context.subscriptions.push(status);
  return host;
}
export async function deactivate() {
  if (lifecycleHost?.project) {
    await lifecycleHost.flush().catch(() => {});
    await closeProject(lifecycleHost).catch(() => {});
  }
}
