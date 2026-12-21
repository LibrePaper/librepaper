// Native observer bridge for the trusted local experiment.
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";

async function checkout() {
  const { OXIDE } = process.env;
  if (!OXIDE) throw Error("Set OXIDE to the latexml-oxide checkout");
  const pin = await readFile(join(import.meta.dirname, "oxide.ref"), "utf8");
  const revision = /^commit=([0-9a-f]{40})$/m.exec(pin)?.[1];
  if (!revision) throw Error("Missing compiler pin");
  // build.sh archives only this commit. Other work in the checkout is irrelevant.
  execFileSync("git", ["-C", OXIDE, "cat-file", "-e", revision + "^{commit}"]);
  return { pin, revision };
}

async function adapterDigest() {
  const dir = join(import.meta.dirname, "latexml-provenance");
  const files = (await readdir(join(dir, "src"))).filter(f => f.endsWith(".rs")).sort();
  return createHash("sha256").update(execFileSync("sha256sum",
    ["Cargo.toml", "Cargo.lock", ...files.map(f => "src/" + f)], { cwd: dir })).digest("hex");
}

export async function verifiedBinary() {
  const { pin, revision } = await checkout();
  const dir = resolve(process.env.OXIDE_BUILD_ROOT || "/dev/shm/lp-provenance-v1", revision);
  const binary = join(dir, "text_provenance");
  if (process.env.BINARY && resolve(process.env.BINARY) !== binary) throw Error("BINARY must match " + binary);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(binary)) hash.update(chunk);
  const digest = hash.digest("hex");
  const receipt = await readFile(join(dir, "receipt"), "utf8");
  if (receipt !== pin + "adapter_sha256=" + await adapterDigest() + "\nsha256=" + digest + "\n")
    throw Error("Wrong build receipt. Run build.sh");
  return binary;
}

async function capture(dir) {
  const html = await readFile(join(dir, "output.html"), "utf8");
  const rows = JSON.parse(await readFile(join(dir, "provenance.json"), "utf8"));
  return { html, rows };
}

// Only trusted callers choose the executable or supply a project tree.
export async function convert(binary, main, texts, onDirectory) {
  const dir = await mkdtemp(join(tmpdir(), "oxide-demo-"));
  try {
    onDirectory?.(dir);
    if (!Object.hasOwn(texts, main)) throw Error("Missing entry");
    for (const [name, text] of Object.entries(texts)) {
      if (name.startsWith("-") || name.split("/").some(part => !part || part === "." || part === "..")) throw Error("Invalid path");
      const path = join(dir, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    const child = Bun.spawn([resolve(binary), main], { cwd: dir, stdout: "ignore", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), 60000);
    try {
      if (await child.exited !== 0) throw Error("Conversion failed");
    } finally { clearTimeout(timer); }
    return { ...await capture(dir), main, texts, live: true };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const origins = { Literal: "literal", MacroArgument: "argument", MacroDefinition: "definition",
  Generated: "generated", Transformed: "transformed", Unknown: "unknown" };

export function latexNodes(rows, files, texts, directory) {
  // Lines retain any CR before LF. Index only scalar boundaries in UTF-8.
  const index = new Map();
  function location(loc) {
    if (!loc || typeof loc.file !== "string") return;
    const name = loc.file.startsWith(directory + "/") ? loc.file.slice(directory.length + 1) : loc.file.replace(/^\.\//, "");
    const file = files.indexOf(name);
    if (file < 0 || ![loc.line, loc.start, loc.end].every(Number.isInteger) ||
        loc.line < 1 || loc.start < 1 || loc.end <= loc.start) return;
    if (!index.has(file)) {
      let byte = 0;
      index.set(file, texts[name].split("\n").map(text => {
        const line = { text, byte };
        byte += Buffer.byteLength(text) + 1;
        return line;
      }));
    }
    const line = index.get(file)[loc.line - 1];
    if (!line) return;
    if (!line.offsets) {
      line.offsets = [line.byte];
      for (const ch of line.text) line.offsets.push(line.offsets.at(-1) + Buffer.byteLength(ch));
    }
    if (loc.end > line.offsets.length) return;
    return { file, range: [line.offsets[loc.start - 1], line.offsets[loc.end - 1]] };
  }
  return rows.map(({ root, path, text, runs }) => ({ root, path, text,
    runs: runs.map(r => ({ output: [r.start, r.end], origin: origins[r.origin] ?? "unknown",
      source: location(r.source), invocation: r.invocation == null ? undefined : (location(r.invocation) ?? {}) })) }));
}
