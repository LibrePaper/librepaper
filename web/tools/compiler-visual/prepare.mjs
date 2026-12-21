// Built once on Linux for all platforms. Vite stages these modules alongside
// their workers. A supplied directory always belongs to the caller.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { oxideFiles } from "./oxide/assets.mjs";

export const probes = ["typst", "markdown", "citations", "org"].map(name => name + "-probe.wasm");

function fingerprint(tools, inputs) {
  const hash = createHash("sha256");
  for (const path of inputs.sort()) {
    // Windows jobs consume the same artifact despite checkout line endings.
    hash.update(path).update("\0").update(readFileSync(join(tools, path), "utf8").replaceAll("\r\n", "\n")).update("\0");
  }
  return hash.digest("hex");
}

export function prepare(web, env = process.env) {
  const tools = join(web, "tools/compiler-visual");
  function ensure(key, name, files, inputs, build) {
    if (env[key]) {
      if (!isAbsolute(env[key])) throw Error(key + " must be an absolute directory");
      return env[key];
    }
    const dir = join(web, "wasm", name);
    const stamp = join(dir, "sources.sha256");
    const digest = fingerprint(tools, ["stage.sh", ...inputs]);
    if (existsSync(stamp) && readFileSync(stamp, "utf8") === digest &&
        files.every(file => existsSync(join(dir, file)))) return dir;
    mkdirSync(dir, { recursive: true });
    rmSync(stamp, { force: true });
    build(dir);
    for (const file of files) {
      if (!existsSync(join(dir, file))) throw Error("Missing compiler output " + join(dir, file));
    }
    writeFileSync(stamp, digest);
    return dir;
  }
  const sources = dir => readdirSync(join(tools, dir)).sort().map(file => dir + "/" + file);
  const visual = ensure("LP_COMPILER_VISUAL", "compiler-visual", probes,
    ["build.sh", "wasm-probe.rs", ...sources("markdown"), ...sources("typst"), ...sources("citations"), "org/observer.patch"],
    dir => execFileSync("bash", [join(tools, "build.sh")], {
      cwd: web, stdio: "inherit", env: { ...env, LP_COMPILER_VISUAL: dir },
    }));
  const oxide = ensure("LP_OXIDE_WASM", "oxide", oxideFiles,
    ["oxide/oxide.ref", ...sources("oxide/wasm"), ...sources("oxide/latexml-provenance/src")], dir => {
      const tmp = mkdtempSync(join(tmpdir(), "librepaper-oxide-"));
      try {
        execFileSync("bash", [join(tools, "oxide/wasm/build.sh"), tmp], { cwd: web, stdio: "inherit", env });
        for (const file of oxideFiles) cpSync(join(tmp, "dist", file), join(dir, file));
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  return { visual, oxide };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepare(resolve(import.meta.dirname, "../.."));
}
