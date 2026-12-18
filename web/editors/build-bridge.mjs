#!/usr/bin/env bun

import { existsSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

const [, , rustTarget, requestedOutput] = Bun.argv;
if (!rustTarget || !requestedOutput || !isAbsolute(requestedOutput)) {
  console.error("usage: bun editors/build-bridge.mjs <Rust TARGET> <absolute output path>");
  process.exit(2);
}

const targets = {
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  "x86_64-unknown-linux-musl": "bun-linux-x64-musl",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
  "aarch64-unknown-linux-musl": "bun-linux-arm64-musl",
  "x86_64-pc-windows-gnu": "bun-windows-x64",
  "x86_64-pc-windows-msvc": "bun-windows-x64",
  "x86_64-apple-darwin": "bun-darwin-x64",
  "aarch64-apple-darwin": "bun-darwin-arm64",
};

const bunTarget = targets[rustTarget];
if (!bunTarget) {
  console.error(`unsupported Rust target for bridge: ${rustTarget}`);
  process.exit(2);
}
const output = resolve(requestedOutput);
if (process.platform === "win32" && !output.toLowerCase().endsWith(".exe")) {
  console.error("Windows bridge output must end in .exe");
  process.exit(2);
}

function nativeBunTarget() {
  const platform = process.platform;
  const arch = process.arch;
  if (platform === "darwin" && bunTarget.startsWith("bun-darwin-") && arch === (bunTarget.endsWith("arm64") ? "arm64" : "x64")) return true;
  if (platform === "win32" && arch === "x64" && bunTarget === "bun-windows-x64") return true;
  if (platform !== "linux") return false;
  const wantedArch = bunTarget.includes("arm64") ? "arm64" : "x64";
  if (arch !== wantedArch) return false;
  const isMusl = !process.report?.getReport?.().header?.glibcVersionRuntime;
  return bunTarget.endsWith("-musl") === isMusl;
}

const webRoot = resolve(import.meta.dirname, "..");
if (!existsSync(join(webRoot, "src", "lib", "paraglide", "messages.js"))) {
  const messages = Bun.spawnSync(
    ["bun", "x", "paraglide-js", "compile", "--project", "./project.inlang", "--silent", "--no-emit-ts-declarations"],
    { cwd: webRoot, stdout: "inherit", stderr: "inherit" },
  );
  if (messages.exitCode !== 0) process.exit(messages.exitCode || 1);
}

const result = await Bun.build({
  entrypoints: [join(webRoot, "editors", "bridge.mjs")],
  alias: { "loro-crdt": "loro-crdt/base64" },
  plugins: [{
    name: "bridge-loro-registry",
    setup(build) {
      build.onLoad({ filter: /[\\/]loro-classes\\.js$/ }, async ({ path }) => {
        const source = await Bun.file(path).text();
        const marker = "\nif (/** @type {any} */ (globalThis).process?.versions?.node) {";
        const start = source.indexOf(marker);
        return { contents: start < 0 ? source : source.slice(0, start) + "\n", loader: "js" };
      });
    },
  }],
  compile: {
    outfile: output,
    ...(nativeBunTarget() ? {} : { target: bunTarget }),
  },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
console.error(`built ${basename(output)} for ${rustTarget}`);
