import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = dirname(fileURLToPath(import.meta.url));
const repo = resolve(root, "../..");
const args = process.argv.slice(2);
const value = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const target = value("--target");
const binary = value("--binary");
const cargo = await readFile(join(repo, "Cargo.toml"), "utf8");
const version = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
if (!version) throw new Error("Could not read workspace version from Cargo.toml");
if (target && !binary) throw new Error("--target requires --binary");

await execFileSync(process.execPath, [join(root, "build.mjs")], { cwd: root, stdio: "inherit" });
const packagePath = join(root, "package.json");
const original = await readFile(packagePath, "utf8");
const manifest = JSON.parse(original);
manifest.version = version;
await writeFile(packagePath, `${JSON.stringify(manifest, null, 2)}\n`);
try {
  await rm(join(root, "bin"), { recursive: true, force: true });
  if (target) {
    const extension = process.platform === "win32" || binary.endsWith(".exe") ? ".exe" : "";
    await mkdir(join(root, "bin"), { recursive: true });
    await cp(binary, join(root, "bin", `librepaper${extension}`));
  }
  await mkdir(join(root, "dist"), { recursive: true });
  const suffix = target ? `-${target}` : "-universal";
  const output = join(root, "dist", `librepaper-${version}${suffix}.vsix`);
  const vsce = process.platform === "win32" ? "npx.cmd" : "npx";
  const packageArgs = ["--no-install", "vsce", "package", "--no-dependencies"];
  if (target) packageArgs.push("--target", target);
  packageArgs.push("--out", output);
  execFileSync(vsce, packageArgs, { cwd: root, stdio: "inherit" });
} finally {
  await writeFile(packagePath, original);
}
