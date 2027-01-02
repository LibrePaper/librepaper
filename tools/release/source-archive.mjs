#!/usr/bin/env node

// Build a release's full source archive: the tagged git tree plus the pinned
// files the web build reads, which git does not hold. A distribution such as
// Nix can then build the release without downloading anything else.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PINNED_FILES, isMirrored } from "../assets/pins-lock.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

// The web build reads these files from web/, so the archive must carry them.
// Every other pinned file reaches browsers from the asset mirror, which the build never reads.
export const ARCHIVED_FILES = [...PINNED_FILES].filter(([, { prefix }]) => !isMirrored(prefix)).map(([name]) => name);

// The web build needs only the size and digest of these modules, so the archive
// ships those in web/wasm/digests.json instead of the compiled code.
export const MEASURED_MODULES = ["quarto", "latexml"];

function usage() {
  return "usage: node tools/release/source-archive.mjs VERSION OUTPUT_DIR\n  VERSION has no leading v, for example 0.0.108";
}

function buildArchive(version, outputDir) {
  const name = `librepaper-${version}`;
  const commitTime = execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: ROOT, encoding: "utf8" }).trim();
  const work = mkdtempSync(join(tmpdir(), "librepaper-source-"));
  try {
    // The tar goes to a file because a whole source tree is too large for an exec buffer.
    const sourceTar = join(work, "source.tar");
    execFileSync("git", ["archive", "--format=tar", `--prefix=${name}/`, `--output=${sourceTar}`, "HEAD"], { cwd: ROOT, stdio: "inherit" });
    execFileSync("tar", ["-xf", sourceTar, "-C", work], { stdio: "inherit" });

    // Each file is checked against the assets.lock in the extracted tree, not the checkout.
    const tree = join(work, name);
    for (const file of ARCHIVED_FILES) {
      execFileSync(process.execPath, [join(ROOT, "tools/assets/pins.mjs"), "fetch", file, "--root", tree], { stdio: "inherit" });
    }

    // The measured modules are fetched into a scratch tree, because pins.mjs
    // needs an assets.lock beside the files it writes. Only their digests are kept.
    const scratch = join(work, "measured");
    mkdirSync(join(scratch, "web", "wasm"), { recursive: true });
    copyFileSync(join(tree, "assets.lock"), join(scratch, "assets.lock"));
    const digests = {};
    for (const module of MEASURED_MODULES) {
      execFileSync(process.execPath, [join(ROOT, "tools/assets/pins.mjs"), "fetch", `${module}.wasm`, "--root", scratch], { stdio: "inherit" });
      const bytes = readFileSync(join(scratch, "web", "wasm", `${module}.wasm`));
      digests[module] = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    }
    mkdirSync(join(tree, "web", "wasm"), { recursive: true });
    writeFileSync(join(tree, "web", "wasm", "digests.json"), `${JSON.stringify(digests, null, 2)}\n`);

    // Sorted entries, fixed owner and mtime, and gzip without a name or timestamp keep the bytes the same on every build.
    const releaseTar = join(work, `${name}.tar`);
    execFileSync("tar", [
      "--sort=name", "--owner=0", "--group=0", "--numeric-owner", "--mode=u+rwX,go+rX,go-w",
      `--mtime=@${commitTime}`, "--format=gnu", "-cf", releaseTar, "-C", work, name,
    ], { stdio: "inherit" });

    const archive = join(outputDir, `${name}-full-source.tar.gz`);
    const out = openSync(archive, "w");
    try {
      execFileSync("gzip", ["-9", "-n", "-c", releaseTar], { stdio: ["ignore", out, "inherit"] });
    } finally {
      closeSync(out);
    }
    return archive;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main(args) {
  const [version, outputArg, ...rest] = args;
  if (!version || !outputArg || rest.length || !VERSION.test(version)) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  const outputDir = resolve(outputArg);
  mkdirSync(outputDir, { recursive: true });
  console.log(buildArchive(version, outputDir));
}

// Importing this file only defines the file lists; the archive is built when it is run.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
