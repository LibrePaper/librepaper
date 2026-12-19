const assert = require("node:assert/strict");
const { test } = require("node:test");
const esbuild = require("esbuild");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function runCodeModule() {
  const built = esbuild.buildSync({
    entryPoints: [require.resolve("../src/run.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    external: ["vscode"],
  });
  const module = { exports: {} };
  const vscode = {
    workspace: { isTrusted: true },
    ProgressLocation: { Notification: 1 },
    window: {
      async showWarningMessage(_message, options, action) {
        return typeof options === "object" ? action : "Run locally";
      },
      async showInformationMessage() {
        return undefined;
      },
      async showErrorMessage(message) {
        throw new Error(message);
      },
      async withProgress(_options, callback) {
        return callback(
          {},
          {
            onCancellationRequested() {
              return { dispose() {} };
            },
          },
        );
      },
    },
  };
  const req = (name) => (name === "vscode" ? vscode : require(name));
  new Function("module", "exports", "require", built.outputFiles[0].text)(module, module.exports, req);
  return module.exports;
}

test("Quarto HTML execution embeds resources and enables execution", () => {
  const { commandFor } = runCodeModule();
  const result = commandFor("html", "/tmp/project/nested/main.qmd", "/tmp/out", "/tmp/run");
  assert.equal(result.command, "quarto");
  assert.deepEqual(result.args, [
    "render",
    "/tmp/project/nested/main.qmd",
    "--to",
    "html",
    "--output-dir",
    "/tmp/out",
    "--embed-resources",
    "--execute",
    "--execute-dir",
    "/tmp/run",
  ]);
});

test("LaTeX always renders PDF into the requested output directory", () => {
  const { commandFor } = runCodeModule();
  const result = commandFor("pdf", "/tmp/project/nested/main.tex", "/tmp/out");
  assert.equal(result.command, "latexmk");
  assert.ok(result.args.includes("-outdir=/tmp/out"));
  assert.equal(result.args.at(-1), "/tmp/project/nested/main.tex");
});

test("runCode renders a harmless Quarto document and returns HTML", async (t) => {
  try {
    execFileSync("quarto", ["--version"], { stdio: "ignore" });
  } catch {
    t.skip("quarto is not installed");
    return;
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "librepaper-run-test-"));
  try {
    let knitr = false;
    try {
      execFileSync("Rscript", ["-e", "stopifnot(requireNamespace('knitr', quietly=TRUE))"], { stdio: "ignore" });
      knitr = true;
    } catch {}
    const source =
      "---\ntitle: LibrePaper test\nformat: html\n---\n\nThis is a harmless render fixture.\n" +
      (knitr ? "\n```{r}\n21 * 2\n```\n" : "");
    const file = { id: "main", path: "nested/main.qmd", kind: "text" };
    await fs.mkdir(path.join(root, "nested"), { recursive: true });
    const output = [];
    const { runCode } = runCodeModule();
    const host = {
      project: { server: "https://example.test", slug: "demo", root },
      files: [file],
      context: {
        globalState: {
          get() {
            return undefined;
          },
          async update() {},
        },
      },
      output: { appendLine() {} },
      async flush() {},
      async rpc(method) {
        if (method === "read") return { text: source, rev: 1 };
        throw new Error(method);
      },
    };
    const preview = {
      async result(value) {
        output.push(value);
      },
      stale() {},
    };
    await runCode(host, preview, file, "html");
    assert.equal(output.length, 1);
    assert.match(new TextDecoder().decode(output[0].bytes), /harmless render fixture/);
    if (knitr) assert.match(new TextDecoder().decode(output[0].bytes), /\[1\] 42/);
    assert.equal(output[0].file, file);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
