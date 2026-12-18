#!/usr/bin/env bun

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, isAbsolute, join, resolve } from "node:path";

const [, , rustTarget, requestedOutput] = Bun.argv;
if (!rustTarget || !requestedOutput || !isAbsolute(requestedOutput)) {
  console.error("usage: bun editors/build-bridge.mjs <Rust TARGET> <absolute output path>");
  process.exit(2);
}

const targets = {
  "x86_64-unknown-linux-gnu": "bun-linux-x64",
  // Bun's musl runtime requires a musl loader and libstdc++ on the user's
  // machine. Release bridges must run on ordinary glibc desktop systems, so
  // both Rust Linux targets intentionally use Bun's glibc runtime.
  "x86_64-unknown-linux-musl": "bun-linux-x64",
  "aarch64-unknown-linux-gnu": "bun-linux-arm64",
  "aarch64-unknown-linux-musl": "bun-linux-arm64",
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
  if (platform === "linux") return arch === (bunTarget === "bun-linux-arm64" ? "arm64" : "x64") && bunTarget.startsWith("bun-linux-");
  if (platform === "darwin") return arch === (bunTarget === "bun-darwin-arm64" ? "arm64" : "x64") && bunTarget.startsWith("bun-darwin-");
  return platform === "win32" && arch === "x64" && bunTarget === "bun-windows-x64";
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
  define: { "globalThis.process": "undefined" },
  plugins: [{
    name: "bridge-loro-base64",
    setup(build) {
      const require = createRequire(import.meta.url);
      const loroBase64 = require.resolve("loro-crdt/base64");
      build.onResolve({ filter: /^loro-crdt$/ }, () => ({ path: loroBase64 }));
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
