const fs = require("node:fs");
const fsp = require("node:fs/promises");
const vscode = require("vscode");

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function until(label, predicate, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`${label} timed out`);
}

async function extensionExports() {
  const extension = vscode.extensions.all.find((item) =>
    item.packageJSON?.contributes?.commands?.some((command) => command.command === "librepaper.openProject"),
  );
  if (!extension) throw new Error("LibrePaper extension was not discovered by the VS Code host");
  return extension.activate();
}

async function run() {
  const phaseFile = process.env.LIBREPAPER_VSCODE_PHASE;
  const markerFile = process.env.LIBREPAPER_VSCODE_MARKER;
  const slug = process.env.LIBREPAPER_VSCODE_SLUG;
  const server = process.env.LIBREPAPER_SERVER;
  if (!phaseFile || !markerFile || !slug || !server)
    throw new Error("VS Code integration environment is incomplete");
  const mark = async (value) => fsp.writeFile(markerFile, `${value}\n`, "utf8");
  const phase = async () => {
    try {
      return (await fsp.readFile(phaseFile, "utf8")).trim();
    } catch {
      return "";
    }
  };

  let host;
  let document;
  try {
    await vscode.commands.executeCommand("librepaper.openProject", slug, server);
    host = await extensionExports();
    if (!host || typeof host.rpc !== "function") throw new Error("LibrePaper activation did not return a Host");
    await until("project activation", () => host.project && host.files?.length);
    const file = host.files.find((entry) => entry.path === "document.md") || host.files[0];
    if (!file) throw new Error("LibrePaper project has no source file");
    await host.open(file);
    document = await vscode.workspace.openTextDocument(host.uri(file));
    await vscode.window.showTextDocument(document, { preview: false });
    await mark(`ready\n${file.id}`);

    await until(
      "browser edit",
      async () => {
        const snapshot = await host.rpc("read", { file: file.id });
        return snapshot?.text?.includes("Browser contribution");
      },
      90000,
    );
    await until("VS Code mirror", () => document.getText().includes("Browser contribution"), 30000);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, document.positionAt(document.getText().length), "\nVS Code contribution — café 🚀");
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error("VS Code edit was rejected");
    await host.flush();
    await host.rpc("presence", { file: file.id, offset: 0, selection_end: 4 });
    await host.rpc("comment", {
      file: file.id,
      start: 0,
      end: 18,
      motivation: "review",
      exact: document.getText().slice(0, 18),
      body: "VS Code integration comment",
    });
    await vscode.commands.executeCommand("librepaper.preview", file);
    await mark("done");
    await until("integration cleanup", async () => (await phase()) === "quit", 90000);
  } catch (error) {
    await mark(`error\n${error?.stack || error}`);
    throw error;
  }
}

exports.run = run;
