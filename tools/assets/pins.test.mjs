import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { LORO_REPO, PINNED_FILES } from "./pins-lock.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const pins = join(here, "pins.mjs");
const sha = "a".repeat(64);
const commit = "12c2d7bb0ccb7b0500346fec8944c316f4f59cc4";
const rowFor = (file, { repo }) => `${file} ${repo} ${repo === LORO_REPO ? commit : "v0.1.1"} ${sha}`;
const lock = `${[...PINNED_FILES].map(([file, entry]) => rowFor(file, entry)).join("\n")}\nlatex wasm-latex v0.1.0 ${sha}\n`;

async function fixture(contents = lock) {
  const root = await mkdtemp(join(tmpdir(), "librepaper-pins-"));
  await writeFile(join(root, "assets.lock"), contents);
  return root;
}

const run = (script, args, cwd = undefined) => execFileSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("fetch rejects an unknown selector instead of succeeding without fetching", () => {
  let error;
  try {
    run(pins, ["fetch", "not-a-module"]);
  } catch (caught) {
    error = caught;
  }
  assert.match(String(error?.stderr ?? ""), /unknown file not-a-module/);
});

test("fetch parses --root before the optional module selector", async () => {
  const root = await fixture();
  try {
    let error;
    try { run(pins, ["fetch", "--root", root, "not-a-module"]); } catch (caught) { error = caught; }
    assert.match(String(error?.stderr ?? ""), /unknown file not-a-module/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pin commands reject a lock with a missing latex row before fetching", async () => {
  const root = await fixture(lock.replace(/^latex .*\n/m, ""));
  try {
    let error;
    try { run(pins, ["fetch", "markdown.wasm", "--root", root]); } catch (caught) { error = caught; }
    assert.match(String(error?.stderr ?? ""), /exactly the required pinned files .* plus one latex row/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pin update validates checksums before changing the pin", async () => {
  const root = await fixture();
  const lockPath = join(root, "assets.lock");
  const args = ["release", "--root", root, "--repo", "wasm-markdown", "--tag", "v0.2.0"];
  try {
    const beforeLock = await readFile(lockPath, "utf8");
    const badSums = join(root, "SHA256SUMS");
    await writeFile(badSums, "not-a-checksum markdown.wasm\n");
    assert.throws(() => run(pins, ["update", ...args, "--sums-file", badSums]), /invalid SHA256SUMS/);
    assert.equal(await readFile(lockPath, "utf8"), beforeLock);

    const nextSha = "c".repeat(64);
    await writeFile(badSums, `${nextSha} markdown.wasm\n`);
    run(pins, ["update", ...args, "--sums-file", badSums]);
    assert.match(await readFile(lockPath, "utf8"), new RegExp(`markdown\\.wasm wasm-markdown v0\\.2\\.0 ${nextSha}`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a lock missing a font row is rejected", async () => {
  const root = await fixture(lock.replace(/^fira-code\.woff2 .*\n/m, ""));
  try {
    assert.throws(() => run(pins, ["fetch", "markdown.wasm", "--root", root]), /exactly the required pinned files/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("release update for editor-fonts rewrites all fourteen font rows and no others", async () => {
  const root = await fixture();
  const lockPath = join(root, "assets.lock");
  try {
    const fonts = [...PINNED_FILES].filter(([, { repo }]) => repo === "editor-fonts").map(([file]) => file);
    assert.equal(fonts.length, 14);
    const sums = join(root, "SHA256SUMS");
    await writeFile(sums, fonts.map((file, i) => `${String(i).padStart(2, "0").repeat(32)}  ${file}`).join("\n") + "\n");
    run(pins, ["update", "release", "--root", root, "--repo", "editor-fonts", "--tag", "v1.0.0", "--sums-file", sums]);
    const rows = (await readFile(lockPath, "utf8")).trim().split("\n");
    fonts.forEach((file, i) => assert.ok(rows.includes(`${file} editor-fonts v1.0.0 ${String(i).padStart(2, "0").repeat(32)}`), file));
    assert.ok(rows.includes(`markdown.wasm wasm-markdown v0.1.1 ${sha}`));
    assert.throws(() => run(pins, ["update", "release", "--root", root, "--repo", "wasm-latex", "--tag", "v1.0.0", "--sums-file", sums]), /usage: pins update release/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("latex pin update rewrites the row with valid release", async () => {
  const { createHash } = await import("node:crypto");
  const tabbedLock = lock.replace(/^latex wasm-latex v0\.1\.0 ([a-f0-9]{64})$/m, "latex\twasm-latex\tv0.1.0\t$1 # keep this comment");
  const root = await fixture(tabbedLock);
  const lockPath = join(root, "assets.lock");
  const latexDir = join(root, "mirror");
  const manifest = JSON.stringify({ version: 1, files: [] });
  const manifestHash = createHash("sha256").update(manifest).digest("hex");
  const releaseDir = join(latexDir, manifestHash);

  try {
    // Create valid release structure.
    await mkdir(releaseDir, { recursive: true });
    await writeFile(join(releaseDir, "MANIFEST.json"), manifest);

    // Create release.json with source URL containing tag.
    const release = JSON.stringify({
      source: { corresponding_source: { url: "https://github.com/LibrePaper/wasm-latex/releases/download/engines-2026.09.15/source.tar.xz" } },
    });
    await writeFile(join(releaseDir, "release.json"), release);

    const beforeLock = await readFile(lockPath, "utf8");
    run(pins, ["update", "latex", "--root", root, latexDir]);

    const newLock = await readFile(lockPath, "utf8");
    assert.notEqual(newLock, beforeLock);
    assert.match(newLock, new RegExp(`latex.*wasm-latex.*engines-2026\\.09\\.15.*${manifestHash}`));
    assert.match(newLock, /# keep this comment/);
    const pinPath = join(root, "web/src/lib/latex/release-pin.js");
    const expectedPin = (bytes) => `export const LATEX_RELEASE_SHA256 = "${createHash("sha256").update(bytes).digest("hex")}";\n`;
    assert.equal(await readFile(pinPath, "utf8"), expectedPin(release));
    const revisedRelease = release + "\n";
    await writeFile(join(releaseDir, "release.json"), revisedRelease);
    run(pins, ["update", "latex", "--root", root, latexDir]);
    assert.equal(await readFile(lockPath, "utf8"), newLock);
    assert.equal(await readFile(pinPath, "utf8"), expectedPin(revisedRelease));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("latex pin update fails if manifest hash does not match dir name", async () => {
  const root = await fixture();
  const lockPath = join(root, "assets.lock");
  const latexDir = join(root, "mirror");
  const releaseId = "b".repeat(64);
  const releaseDir = join(latexDir, releaseId);

  try {
    // Create release structure with mismatched manifest hash.
    await mkdir(releaseDir, { recursive: true });
    await writeFile(join(releaseDir, "MANIFEST.json"), JSON.stringify({ bad: true }));

    const beforeLock = await readFile(lockPath, "utf8");
    assert.throws(() => run(pins, ["update", "latex", "--root", root, latexDir]), /does not match directory name/);
    assert.equal(await readFile(lockPath, "utf8"), beforeLock);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the glue file is fetched into web/glue, not web/wasm", async () => {
  const bytes = Buffer.from("{}\n");
  const glueSha = createHash("sha256").update(bytes).digest("hex");
  const root = await fixture(lock.replace(/^latexml-glue\.json .*$/m, `latexml-glue.json wasm-latex latexml-2026.12.22 ${glueSha}`));
  try {
    await mkdir(join(root, "web/glue"), { recursive: true });
    await writeFile(join(root, "web/glue/latexml-glue.json"), bytes);
    assert.match(run(pins, ["fetch", "latexml-glue.json", "--root", root]), /latexml-glue\.json\s+ok/);
    assert.equal(existsSync(join(root, "web/wasm/latexml-glue.json")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("release update for wasm-latex takes dated latexml tags and changes only the LaTeXML rows", async () => {
  const root = await fixture();
  const lockPath = join(root, "assets.lock");
  try {
    const sums = join(root, "SHA256SUMS");
    await writeFile(sums, `${"d".repeat(64)}  latexml.wasm\n${"e".repeat(64)}  latexml-glue.json\n`);
    run(pins, ["update", "release", "--root", root, "--repo", "wasm-latex", "--tag", "latexml-2026.12.22", "--sums-file", sums]);
    const rows = (await readFile(lockPath, "utf8")).trim().split("\n");
    assert.ok(rows.includes(`latexml.wasm wasm-latex latexml-2026.12.22 ${"d".repeat(64)}`));
    assert.ok(rows.includes(`latexml-glue.json wasm-latex latexml-2026.12.22 ${"e".repeat(64)}`));
    assert.ok(rows.includes(`latex wasm-latex v0.1.0 ${sha}`), "the latex row keeps its own tag and digest");
    assert.ok(rows.includes(`markdown.wasm wasm-markdown v0.1.1 ${sha}`));

    await writeFile(sums, `${"f".repeat(64)}  latexml.wasm\n${"1".repeat(64)}  latexml-glue.json\n`);
    run(pins, ["update", "release", "--root", root, "--repo", "wasm-latex", "--tag", "latexml-2026.12.22-2", "--sums-file", sums]);
    const again = (await readFile(lockPath, "utf8")).trim().split("\n");
    assert.ok(again.includes(`latexml.wasm wasm-latex latexml-2026.12.22-2 ${"f".repeat(64)}`));
    assert.ok(again.includes(`latex wasm-latex v0.1.0 ${sha}`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("wasm-latex accepts only dated latexml tags, and the other repositories only vX.Y.Z", async () => {
  const root = await fixture();
  const sums = join(root, "SHA256SUMS");
  await writeFile(sums, `${"d".repeat(64)}  latexml.wasm\n`);
  const update = (repo, tag) => run(pins, ["update", "release", "--root", root, "--repo", repo, "--tag", tag, "--sums-file", sums]);
  try {
    assert.throws(() => update("wasm-latex", "v1.0.0"), /usage: pins update release/);
    assert.throws(() => update("wasm-latex", "latexml-2026.12"), /usage: pins update release/);
    assert.throws(() => update("wasm-latex", "latexml-2026.12.22-x"), /usage: pins update release/);
    assert.throws(() => update("wasm-markdown", "latexml-2026.12.22"), /usage: pins update release/);
    assert.throws(() => update("wasm-upstream", "latexml-2026.12.22"), /usage: pins update release/);
    assert.throws(() => update("wasm-markdown", "2026.12.22"), /usage: pins update release/);
    assert.match(await readFile(join(root, "assets.lock"), "utf8"), /latexml\.wasm wasm-latex v0\.1\.1/, "rejected tags leave the lock alone");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the Rust pin table in the shell crate matches PINNED_FILES in order", async () => {
  const source = await readFile(join(here, "../../crates/librepaper-shell/src/lib.rs"), "utf8");
  const found = [...source.matchAll(/\bpin\("([^"]+)",\s*"([^"]+)"\)/g)].map(([, file, prefix]) => [file, prefix]);
  assert.ok(found.length > 0, "no pin(...) entries found in lib.rs");
  assert.deepEqual(found, [...PINNED_FILES].map(([file, { prefix }]) => [file, prefix]));
});

test("fetch accepts fork files already present under web/vendor/loro-codemirror", async () => {
  const bytes = Buffer.from("export {};\n");
  const indexSha = createHash("sha256").update(bytes).digest("hex");
  const root = await fixture(lock.replace(/^loro-codemirror\/index\.ts .*$/m, `loro-codemirror/index.ts ${LORO_REPO} ${commit} ${indexSha}`));
  try {
    await mkdir(join(root, "web/vendor/loro-codemirror"), { recursive: true });
    await writeFile(join(root, "web/vendor/loro-codemirror/index.ts"), bytes);
    assert.match(run(pins, ["fetch", "loro-codemirror/index.ts", "--root", root]), /index\.ts\s+ok/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a lock whose fork rows name two different commits is rejected", async () => {
  const root = await fixture(lock.replace(`loro-codemirror/sync.ts ${LORO_REPO} ${commit}`, `loro-codemirror/sync.ts ${LORO_REPO} ${"2".repeat(40)}`));
  try {
    assert.throws(() => run(pins, ["fetch", "markdown.wasm", "--root", root]), /every vincentarelbundock\/loro-codemirror row must name the same commit/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a fork row whose tag is not a full commit is rejected", async () => {
  const short = lock.replaceAll(commit, commit.slice(0, 12));
  const root = await fixture(short);
  try {
    assert.throws(() => run(pins, ["fetch", "markdown.wasm", "--root", root]), /full 40-character commit/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("release update rejects the fork as a --repo", async () => {
  const root = await fixture();
  const sums = join(root, "SHA256SUMS");
  await writeFile(sums, `${"c".repeat(64)}  src/index.ts\n`);
  try {
    assert.throws(() => run(pins, ["update", "release", "--root", root, "--repo", LORO_REPO, "--tag", "v1.0.0", "--sums-file", sums]), /usage: pins update release/);
    assert.match(await readFile(join(root, "assets.lock"), "utf8"), new RegExp(`loro-codemirror/index\\.ts ${LORO_REPO} ${commit}`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("update loro with a short sha is rejected and leaves the lock unchanged", async () => {
  const root = await fixture();
  const lockPath = join(root, "assets.lock");
  try {
    const before = await readFile(lockPath, "utf8");
    assert.throws(() => run(pins, ["update", "loro", commit.slice(0, 12), "--root", root]), /usage: pins update loro/);
    assert.equal(await readFile(lockPath, "utf8"), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
