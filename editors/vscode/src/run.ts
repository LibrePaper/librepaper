import * as vscode from "vscode";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import type { Entry, Format, Host, Preview, RenderResult } from "./types";
import { shareResults } from "./results";

type RunRecord = { path: string; server: string; slug: string };
const RUN_DIR_KEY = "librepaper.runDirectories";
const MAX_LOG = 256_000;

function projectKey(host: Host): string {
  return `${host.project?.server ?? ""}\u0000${host.project?.slug ?? ""}`;
}
async function runRecords(host: Host): Promise<RunRecord[]> {
  const value = host.context.globalState.get<unknown>(RUN_DIR_KEY);
  return Array.isArray(value)
    ? value.filter(
        (x): x is RunRecord =>
          !!x &&
          typeof x === "object" &&
          typeof (x as RunRecord).path === "string" &&
          typeof (x as RunRecord).server === "string" &&
          typeof (x as RunRecord).slug === "string",
      )
    : [];
}
async function runDirectory(host: Host): Promise<string | undefined> {
  const project = host.project;
  if (!project) return undefined;
  const record = (await runRecords(host)).find((x) => x.server === project.server && x.slug === project.slug);
  if (!record) return undefined;
  try {
    return (await fs.stat(record.path)).isDirectory() ? record.path : undefined;
  } catch {
    return undefined;
  }
}

export async function chooseRunDirectory(host: Host): Promise<void> {
  if (!host.project) {
    void vscode.window.showWarningMessage("Open a LibrePaper project first.");
    return;
  }
  const selected = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    canSelectMany: false,
    openLabel: "Use as Run directory",
    title: "Choose the folder where code runs",
  });
  if (!selected?.[0]) return;
  const project = host.project;
  const records = (await runRecords(host)).filter(
    (x) => !(x.server === project.server && x.slug === project.slug),
  );
  records.push({ path: selected[0].fsPath, server: project.server, slug: project.slug });
  await host.context.globalState.update(RUN_DIR_KEY, records);
  void vscode.window.showInformationMessage(`Run directory set to ${selected[0].fsPath}`);
}

function safeRelative(value: string): string {
  const normalized = value.split("\\").join("/");
  if (
    !normalized ||
    path.posix.isAbsolute(normalized) ||
    normalized.split("/").some((part) => part === ".." || part === "")
  )
    throw new Error(`Unsafe project path: ${value}`);
  return normalized;
}
async function copyAsset(source: string, target: string): Promise<void> {
  const info = await fs.lstat(source);
  if (!info.isFile() || info.isSymbolicLink()) return;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
}
async function snapshotProject(host: Host, root: string, target: string): Promise<Map<string, string>> {
  await host.flush();
  const texts = new Map<string, string>();
  for (const entry of host.files) {
    const relative = safeRelative(entry.path);
    let text: string | undefined;
    if (entry.kind === "text") {
      try {
        const result = await host.rpc<{ text?: string }>("read", { file: entry.id });
        if (typeof result?.text === "string") text = result.text;
      } catch {
        /* report below if the source is unavailable */
      }
      if (text !== undefined) texts.set(entry.id, text);
    }
    const destination = path.join(target, relative);
    if (text !== undefined) {
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, text, "utf8");
    } else if (entry.kind !== "text") {
      const source = path.join(root, relative);
      try {
        await copyAsset(source, destination);
      } catch {
        /* an unavailable asset is left out */
      }
    }
  }
  return texts;
}
export function commandFor(
  format: Format,
  source: string,
  output: string,
  runDir?: string,
): { command: string; args: string[] } {
  const ext = path.extname(source).toLowerCase();
  if (ext === ".qmd" || ext === ".md")
    return {
      command: "quarto",
      args: [
        "render",
        source,
        "--to",
        format,
        "--output-dir",
        output,
        ...(format === "html" ? ["--embed-resources"] : []),
        ...(ext === ".qmd" ? ["--execute"] : []),
        ...(runDir ? ["--execute-dir", runDir] : []),
      ],
    };
  if (ext === ".typ")
    return { command: "typst", args: ["compile", source, path.join(output, `${path.basename(source, ext)}.pdf`)] };
  if (ext === ".tex")
    return {
      command: "latexmk",
      args: ["-pdf", "-interaction=nonstopmode", "-halt-on-error", `-outdir=${output}`, source],
    };
  throw new Error(`No local renderer is available for ${ext || "this file"}.`);
}
async function execute(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
): Promise<{ code: number; log: string }> {
  return await new Promise((resolve, reject) => {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "LIBREPAPER_TOKEN"),
    );
    const child = spawn(command, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const append = (chunk: Buffer) => {
      log = (log + chunk.toString()).slice(-MAX_LOG);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const cancel = () => {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 1500).unref();
    };
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    child.once("error", reject);
    child.once("close", (code) => {
      signal.removeEventListener("abort", cancel);
      resolve({ code: code ?? 1, log });
    });
  });
}
async function outputFile(root: string, source: string, format: Format): Promise<string> {
  const wanted = `${path.basename(source, path.extname(source))}.${format}`;
  const output = path.join(root, "output");
  const walk = async (directory: string): Promise<string | undefined> => {
    for (const name of await fs.readdir(directory)) {
      const filename = path.join(directory, name);
      const info = await fs.stat(filename);
      if (info.isDirectory()) {
        const found = await walk(filename);
        if (found) return found;
      } else if (name === wanted) return filename;
    }
    return undefined;
  };
  try {
    const filename = await walk(output);
    if (filename) return filename;
  } catch {
    /* below */
  }
  throw new Error(`The renderer did not produce ${format.toUpperCase()} output.`);
}

export async function runCode(host: Host, preview: Preview, file?: Entry, format: Format = "html"): Promise<void> {
  const project = host.project;
  if (!project) {
    void vscode.window.showWarningMessage("Open a LibrePaper project first.");
    return;
  }
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage("Workspace trust is required before running local code.");
    return;
  }
  const entry = file ?? host.files.find((item) => /\.(qmd|md|tex|typ)$/i.test(item.path));
  if (!entry) {
    void vscode.window.showWarningMessage("Open a document to run.");
    return;
  }
  const runDir = await runDirectory(host);
  const confirmed = await vscode.window.showWarningMessage(
    "Run local code from this shared project? It may execute code and extensions supplied by collaborators.",
    { modal: true },
    "Run locally",
  );
  if (confirmed !== "Run locally" || project !== host.project) return;
  const source = safeRelative(entry.path);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "librepaper-run-"));
  const output = path.join(temp, "output");
  await fs.mkdir(output, { recursive: true });
  try {
    const texts = await snapshotProject(host, project.root, temp);
    if (!texts.has(entry.id)) throw new Error(`Could not read source file ${entry.path}.`);
    const sourceText = texts.get(entry.id) ?? "";
    const absoluteSource = path.join(temp, source);
    const effectiveFormat: Format = /\.(tex|typ)$/i.test(source) ? "pdf" : format;
    const { command, args } = commandFor(effectiveFormat, absoluteSource, output, runDir);
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Rendering ${entry.path}`, cancellable: true },
      async (_progress, token) => {
        const controller = new AbortController();
        const cancellation = token.onCancellationRequested(() => controller.abort());
        try {
          return await execute(command, args, temp, controller.signal);
        } finally {
          cancellation.dispose();
        }
      },
    );
    host.output.appendLine(`[local ${format}] ${result.log}`);
    if (result.code !== 0) throw new Error(`${command} exited with status ${result.code}.`);
    const artifact = await outputFile(temp, absoluteSource, effectiveFormat);
    const bytes = new Uint8Array(await fs.readFile(artifact));
    if (projectKey(host) !== `${project.server}\u0000${project.slug}`) {
      preview.stale();
      return;
    }
    await preview.result({ format: effectiveFormat, bytes, file: entry, log: result.log } satisfies RenderResult);
    if (effectiveFormat === "html" && /\.qmd$/i.test(source)) {
      void vscode.window.showInformationMessage("HTML rendered locally.", "Share cell outputs").then((share) => {
        if (share === "Share cell outputs" && projectKey(host) === `${project.server}\u0000${project.slug}`) {
          void shareResults(host, entry, bytes, sourceText)
            .then(() => vscode.window.showInformationMessage("Cell outputs shared with collaborators."))
            .catch((error) => {
              host.output.appendLine(`[results] ${(error as Error).message}`);
              void vscode.window.showErrorMessage(`Could not share cell outputs: ${(error as Error).message}`);
            });
        }
      });
    }
  } catch (error) {
    host.output.appendLine(`[local ${format}] ${(error as Error).message}`);
    void vscode.window.showErrorMessage(`Local render failed: ${(error as Error).message}`);
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
